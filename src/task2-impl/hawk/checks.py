"""Evidence level 1: internal consistency of a parsed file.

``format_problems`` holds what the spec says a decoder must check; the strict reader rejects a file
that has any. ``consistency`` adds the corpus regularities the spec states with status *consistent*
(sequence counters, run ids, record lengths, minute structure) and the redundant totals between the
spectrum and the instrument's own row text. Every check has a name; ``consistency`` returns a
``Report`` with, per check, how many items were checked and the failures.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field

from . import model as m


def _record_bytes(data: bytes, r: m.Record) -> bytes:
    return data[r.offset:r.offset + r.size]


def format_problems(f: m.File, data: bytes | None = None) -> list[str]:
    """Problems a decoder must reject (spec): unknown tags, bad checksums, unparsed payload bytes,
    spectrum ``len_values`` != value bytes, BOD not where the spec puts it."""
    out: list[str] = []
    for r in f.records:
        where = f"record at {r.offset}" if r.offset is not None else "record"
        if m.kind_name(r.tag, f.version) is None:
            out.append(f"{where}: tag 0x{r.tag:02x} not in rec_type")
        if r.is_short:
            continue
        if data is not None and r.offset is not None:
            raw = _record_bytes(data, r)
            if (c := checksum_of(raw)) != r.checksum:
                out.append(f"{where}: checksum 0x{r.checksum:04x}, computed 0x{c:04x}")
        if r.extra:
            out.append(f"{where}: {len(r.extra)} payload byte(s) not parsed")
        if isinstance(r.payload, m.Spectrum) and r.payload.len_values != r.payload.value_bytes:
            out.append(f"{where}: len_values {r.payload.len_values}, value bytes {r.payload.value_bytes}")
    bods = [i for i, r in enumerate(f.records) if r.tag == 0x0A]
    if len(bods) != 1:
        out.append(f"{len(bods)} BOD records (expected 1)")
    elif f.version == 2 and bods[0] != 0:
        out.append(f"BOD is record {bods[0]}, not the first record")
    elif f.version == 1 and any(r.tag != 0xEA for r in f.records[:bods[0]]):
        out.append("v1: a record other than TEXT precedes the BOD")
    return out


def checksum_of(rec: bytes) -> int:
    return (sum(rec) - rec[5] - rec[6]) & 0xFFFF


@dataclass
class Check:
    checked: int = 0
    failures: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.failures


@dataclass
class Report:
    checks: dict[str, Check] = field(default_factory=lambda: defaultdict(Check))

    def add(self, name: str, ok: bool, msg: str = "") -> None:
        c = self.checks[name]
        c.checked += 1
        if not ok:
            c.failures.append(msg)

    @property
    def ok(self) -> bool:
        return all(c.ok for c in self.checks.values())

    def failures(self) -> dict[str, list[str]]:
        return {k: c.failures for k, c in self.checks.items() if c.failures}

    def summary(self) -> dict[str, int]:
        return {k: c.checked for k, c in self.checks.items()}


def row_fields(minute: m.Minute) -> list[str]:
    """The minute's row as the instrument wrote it: the 6b/6a texts in file order, joined and split
    on ','. (HWK2DAT prepends time, date and elapsed from the 5a record; see hawk.render.)"""
    return "".join(r.payload.value for r in minute.records
                   if not r.is_short and r.tag in (0x6B, 0x6A)).split(",")


# Field positions of the totals in the instrument's row text (after the 5a columns):
# v2 (39 HWK2DAT columns): 17 = total counts, 18 = gamma counts; v1 (33 fields): same positions.
TOTAL_CPM_FIELD = 17
GAMMA_CPM_FIELD = 18
GAMMA_CUT_CHANNEL = 100   # 10 keV/um at 0.1 keV/um per high-gain channel


def consistency(f: m.File, data: bytes | None = None) -> Report:
    """All level-1 checks. ``data`` (the file bytes) enables the checksum and write-back checks."""
    from .writer import write

    rep = Report()
    for p in format_problems(f, data):
        rep.add("format", False, p)
    rep.add("format", True)

    # Lengths and coverage: records tile the file exactly.
    if data is not None:
        rep.add("tiles_file", sum(r.size for r in f.records) == len(data),
                f"records cover {sum(r.size for r in f.records)} of {len(data)} B")
        rep.add("write_back_identical", write(f, fix=False) == data, "hawk.writer output differs")
        for r in f.long_records:
            rep.add("checksum", checksum_of(_record_bytes(data, r)) == r.checksum, f"record at {r.offset}")

    # Long-record lengths implied by the payload.
    from .writer import payload_bytes
    for r in f.long_records:
        rep.add("len_matches_payload", r.len == m.HEADER_LEN + len(payload_bytes(r.payload, f.version)) + len(r.extra),
                f"record at {r.offset}: len {r.len}")
        if isinstance(r.payload, m.Text):
            rep.add("pstr_fills_payload", not r.extra and len(r.payload.value) + 1 == r.len - 7, f"record at {r.offset}")
        if isinstance(r.payload, m.MinuteHeader):
            rep.add("minute_header_len_37", r.len == 37, f"record at {r.offset}: len {r.len}")
        if isinstance(r.payload, m.Bod):
            rep.add("bod_len", r.len == (25 if f.version == 2 else 24), f"BOD len {r.len}")
            if f.version == 2:
                rep.add("bod_version_2", r.payload.version == 2, f"version {r.payload.version}")
        if isinstance(r.payload, m.Spectrum):
            s = r.payload
            rep.add("spectrum_len_values", s.len_values == s.value_bytes == r.len - 7 - m.SPECTRUM_FIXED,
                    f"record at {r.offset}: len_values {s.len_values}, value bytes {s.value_bytes}")
            rep.add("spectrum_code0_is_zero", all(c or not n for c, n in zip(s.codes, s.counts)), f"record at {r.offset}")
            rep.add("spectrum_within_tool_limit", r.len <= m.TOOL_SPECTRUM_LIMIT, f"record at {r.offset}: len {r.len}")
            rep.add("spectrum_hi_sum_eq_lo_sum", sum(s.hi) == sum(s.lo),
                    f"record at {r.offset}: sum hi {sum(s.hi)}, sum lo {sum(s.lo)}")

    # Sequence counters and run ids (long records only; v1: restart at the BOD).
    bod_i = next((i for i, r in enumerate(f.records) if r.tag == 0x0A), None)
    bod_run = f.records[bod_i].run_id if bod_i is not None else None
    prev = None
    for i, r in enumerate(f.records):
        if r.is_short:
            continue
        if bod_i is not None and i >= bod_i:
            rep.add("run_id_eq_bod", r.run_id == bod_run, f"record at {r.offset}: run_id 0x{r.run_id:02x}")
        if prev is not None and i != bod_i:
            rep.add("seq_plus_1", r.seq_no == (prev + 1) & 0xFF, f"record at {r.offset}: seq {r.seq_no} after {prev}")
        if i == bod_i and f.version == 2:
            rep.add("bod_seq_0", r.seq_no == 0, f"BOD seq {r.seq_no}")
        prev = r.seq_no

    # Minute structure and the redundant totals of the row text.
    mins = f.minutes()
    for j, mi in enumerate(mins):
        last = j == len(mins) - 1
        n_short = sum(1 for r in mi.records if r.is_short)
        spectra = mi.of_kind("spectrum", f.version)
        rep.add("short_items_per_minute", n_short == (12 if last else 15), f"minute {j}: {n_short} short items")
        rep.add("spectrum_per_minute", len(spectra) == (0 if last else 1), f"minute {j}: {len(spectra)} spectra")
        if spectra:
            rep.add("spectrum_last_in_minute", mi.records[-1] is spectra[-1], f"minute {j}")
        fields = row_fields(mi)
        if spectra and len(fields) > GAMMA_CPM_FIELD:
            s = spectra[0].payload
            try:
                tot, gam = int(fields[TOTAL_CPM_FIELD]), int(fields[GAMMA_CPM_FIELD])
            except ValueError:
                rep.add("row_counts_parse", False, f"minute {j}: {fields[TOTAL_CPM_FIELD:GAMMA_CPM_FIELD + 1]}")
                continue
            rep.add("total_cpm_eq_sum_hi", tot == sum(s.hi), f"minute {j}: {tot} vs {sum(s.hi)}")
            rep.add("total_cpm_eq_sum_lo", tot == sum(s.lo), f"minute {j}: {tot} vs {sum(s.lo)}")
            rep.add("gamma_cpm_eq_sum_hi_0_100", gam == sum(s.hi[:GAMMA_CUT_CHANNEL]),
                    f"minute {j}: {gam} vs {sum(s.hi[:GAMMA_CUT_CHANNEL])}")
    return rep
