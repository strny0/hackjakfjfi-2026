"""Writer: build HAWK files from values and serialise them.

Two layers:

* **Builders** (``bod``, ``text``, ``row_text``, ``gps_text``, ``minute_header``, ``spectrum_record``,
  ``short_item``, ``eod``, ``raw_record``) make records whose ``len`` and ``checksum`` are computed; a
  ``FileBuilder`` also numbers ``seq_no`` (+1 mod 256 per long record) and uses one ``run_id``.
  ``spectrum`` picks the smallest width code per channel (the instrument's choice in the corpus)
  unless ``codes`` is given, and sets ``len_values``.
* ``write(file, fix=...)`` serialises. ``fix=False`` writes every stored value as it is (also wrong
  ``len``/``checksum``/``len_values``, for fuzzing); ``fix=True`` recomputes ``len``, ``checksum`` and
  ``len_values`` (``renumber=True`` also renumbers ``seq_no``).

Limits enforced unless ``allow_invalid=True`` (for fuzzing): a spectrum record longer than
``TOOL_SPECTRUM_LIMIT`` (5446 B, the largest both vendor tools read; spec/hawk2.ksy spectrum doc), a
pstr over 255 chars or not ASCII, a value that does not fit its width code, a non-zero count with
code 0, a v2 BOD whose len is not 25 or version not 2, BOD time/date not 8/7 chars, minute header
elapsed/time/date not 10/8/7 chars (the tools read those at fixed offsets).

The serialiser is hand-written, not Kaitai's ``_write``: the level-3 round trip
``parse(write(x)) == x`` therefore compares two implementations (generated reader, this writer).
"""

from __future__ import annotations

import struct
from collections.abc import Iterable, Sequence

from . import model as m


class WriteError(ValueError):
    pass


def _pstr(s: str, allow_invalid: bool = False) -> bytes:
    try:
        b = s.encode("ascii")
    except UnicodeEncodeError:
        if not allow_invalid:
            raise WriteError(f"pstr not ASCII: {s!r}") from None
        b = s.encode("latin-1")
    if len(b) > 255:
        raise WriteError(f"pstr of {len(b)} chars (max 255)")
    return bytes([len(b)]) + b


def spectrum_values(s: m.Spectrum, allow_invalid: bool = False) -> bytes:
    out = bytearray()
    for i, (c, n) in enumerate(zip(s.codes, s.counts)):
        if not 0 <= c <= 3:
            raise WriteError(f"channel {i}: width code {c}")
        if c == 0:
            if n and not allow_invalid:
                raise WriteError(f"channel {i}: count {n} with width code 0")
            continue
        if not 0 <= n <= m.CODE_MAX[c]:
            raise WriteError(f"channel {i}: count {n} does not fit width code {c}")
        out += n.to_bytes(m.CODE_BYTES[c], "little")
    return bytes(out)


def payload_bytes(p: m.Payload, version: int = 2, allow_invalid: bool = False, len_values: int | None = None) -> bytes:
    """Payload serialisation; for a Spectrum the stored ``len_values`` is written unless given."""
    if isinstance(p, m.Text):
        return _pstr(p.value, allow_invalid)
    if isinstance(p, m.Bod):
        b = _pstr(p.time, allow_invalid) + _pstr(p.date, allow_invalid)
        return b if p.version is None else b + bytes([p.version])
    if isinstance(p, m.MinuteHeader):
        return (_pstr(p.elapsed, allow_invalid) + struct.pack("<H", p.unknown)
                + _pstr(p.time, allow_invalid) + _pstr(p.date, allow_invalid))
    if isinstance(p, m.Spectrum):
        if len(p.codes) != m.N_CHANNELS or len(p.counts) != m.N_CHANNELS:
            raise WriteError("spectrum needs 1280 codes and counts")
        lv = p.len_values if len_values is None else len_values
        return (struct.pack("<160H", *p.width_map) + struct.pack("<H", lv & 0xFFFF)
                + spectrum_values(p, allow_invalid))
    if isinstance(p, m.Raw):
        return p.data
    raise TypeError(f"not a payload: {p!r}")


def _checksum(head5: bytes, body: bytes) -> int:
    return (sum(head5) + sum(body)) & 0xFFFF


def long_record_bytes(r: m.LongRecord, version: int = 2, *, fix: bool = True, allow_invalid: bool = False) -> bytes:
    p = r.payload
    lv = None
    if fix and isinstance(p, m.Spectrum):
        lv = p.value_bytes
    body = payload_bytes(p, version, allow_invalid, lv) + r.extra
    ln = m.HEADER_LEN + len(body) if fix else r.len
    if not 0 <= ln <= 0xFFFF:
        raise WriteError(f"record len {ln} out of u2 range")
    head5 = bytes([r.tag, r.run_id & 0xFF, r.seq_no & 0xFF]) + struct.pack("<H", ln)
    ck = _checksum(head5, body) if fix else r.checksum
    if not allow_invalid:
        _limits(r.tag, ln, p, version)
    return head5 + struct.pack("<H", ck & 0xFFFF) + body


def _limits(tag: int, ln: int, p: m.Payload, version: int) -> None:
    if isinstance(p, m.Spectrum) and ln > m.TOOL_SPECTRUM_LIMIT:
        raise WriteError(f"spectrum record of {ln} B exceeds the vendor tools' {m.TOOL_SPECTRUM_LIMIT} B "
                         "(pass allow_invalid=True to write it anyway)")
    if isinstance(p, m.Bod) and version == 2 and (ln != 25 or p.version != 2):
        raise WriteError(f"v2 BOD must have len 25 and version 2 (len {ln}, version {p.version})")
    # The tools read these pstr fields at fixed offsets as string[N] (hawk.render, case M).
    widths = {m.Bod: (("time", 8), ("date", 7)),
              m.MinuteHeader: (("elapsed", 10), ("time", 8), ("date", 7))}.get(type(p), ())
    for name, n in widths:
        if len(getattr(p, name)) != n:
            raise WriteError(f"{type(p).__name__}.{name} {getattr(p, name)!r} must have {n} chars "
                             "(the tools read it at a fixed offset; pass allow_invalid=True to write it anyway)")


def record_bytes(r: m.Record, version: int = 2, *, fix: bool = True, allow_invalid: bool = False) -> bytes:
    if r.is_short:
        if r.tag not in m.SHORT_TAGS and not allow_invalid:
            raise WriteError(f"short item with tag 0x{r.tag:02x}")
        return bytes([r.tag]) + struct.pack("<H", r.raw & 0xFFFF)
    return long_record_bytes(r, version, fix=fix, allow_invalid=allow_invalid)


def write(f: m.File | Iterable[m.Record], *, version: int | None = None, fix: bool = True,
          renumber: bool = False, allow_invalid: bool = False) -> bytes:
    """Serialise a file. See the module doc for ``fix``, ``renumber`` and ``allow_invalid``."""
    if isinstance(f, m.File):
        version = f.version if version is None else version
        records = f.records
    else:
        records = tuple(f)
        version = 2 if version is None else version
    if renumber:
        records = renumber_seq(records)
    return b"".join(record_bytes(r, version, fix=fix, allow_invalid=allow_invalid) for r in records)


def renumber_seq(records: Sequence[m.Record], start: int = 0) -> tuple[m.Record, ...]:
    out, seq = [], start
    for r in records:
        if not r.is_short:
            r = _replace(r, seq_no=seq & 0xFF)
            seq += 1
        out.append(r)
    return tuple(out)


def _replace(r: m.LongRecord, **kw) -> m.LongRecord:
    from dataclasses import replace
    return replace(r, **kw)


def finalize(r: m.LongRecord, version: int = 2, allow_invalid: bool = False) -> m.LongRecord:
    """The record with ``len``, ``checksum`` (and a spectrum's ``len_values``) recomputed."""
    p = r.payload
    if isinstance(p, m.Spectrum):
        p = m.Spectrum(p.codes, p.counts, p.value_bytes)
    r = _replace(r, payload=p)
    b = long_record_bytes(r, version, fix=True, allow_invalid=allow_invalid)
    return _replace(r, len=len(b), checksum=b[5] | b[6] << 8)


# ---- builders ----------------------------------------------------------------------------------

def min_code(n: int) -> int:
    """Smallest width code that holds count ``n`` (0 for 0)."""
    if n < 0 or n > 0xFFFFFFFF:
        raise WriteError(f"count {n} out of u4 range")
    return 0 if n == 0 else 1 if n <= 0xFF else 2 if n <= 0xFFFF else 3


def spectrum(counts: Sequence[int] | None = None, *, hi: Sequence[int] | None = None,
             lo: Sequence[int] | None = None, codes: Sequence[int] | None = None) -> m.Spectrum:
    """A spectrum payload from 1280 counts (or ``hi`` 256 + ``lo`` 1024). ``codes`` defaults to the
    smallest width per channel; give it to force wider codes (any code >= the minimum is valid)."""
    if counts is None:
        hi = list(hi) if hi is not None else [0] * m.N_HI
        lo = list(lo) if lo is not None else [0] * m.N_LO
        if len(hi) != m.N_HI or len(lo) != m.N_LO:
            raise WriteError("hi needs 256 and lo 1024 counts")
        counts = hi + lo
    counts = tuple(int(c) for c in counts)
    if len(counts) != m.N_CHANNELS:
        raise WriteError(f"{len(counts)} counts, need 1280")
    codes = tuple(min_code(n) for n in counts) if codes is None else tuple(int(c) for c in codes)
    s = m.Spectrum(codes, counts, 0)
    return m.Spectrum(codes, counts, s.value_bytes)


def short_item(raw: int, tag: int = 0xAA) -> m.ShortItem:
    if not 0 <= raw <= 0xFFFF:
        raise WriteError(f"short item value {raw} out of u2 range")
    return m.ShortItem(tag, raw)


def dose_to_raw(dose_gy: float) -> int:
    """Nearest u2 short-item code for a dose in Gy (inverse of ShortItem.dose_gy; clamps to range)."""
    import math
    if dose_gy <= 0:
        return 0
    x = (math.log10(dose_gy) + 15) * 2048
    return max(0, min(0xFFFF, round(x)))


class FileBuilder:
    """Accumulates records with one run_id and consecutive seq numbers; ``.file()`` returns the
    ``model.File``, ``.bytes()`` its serialisation."""

    def __init__(self, version: int = 2, run_id: int = 0x68, seq: int = 0, allow_invalid: bool = False):
        self.version, self.run_id, self.seq, self.allow_invalid = version, run_id, seq, allow_invalid
        self.records: list[m.Record] = []

    def long(self, tag: int, payload: m.Payload, *, extra: bytes = b"", run_id: int | None = None,
             seq_no: int | None = None) -> m.LongRecord:
        r = m.LongRecord(tag, self.run_id if run_id is None else run_id,
                         (self.seq if seq_no is None else seq_no) & 0xFF, 0, 0, payload, extra)
        r = finalize(r, self.version, self.allow_invalid)
        self.records.append(r)
        self.seq = (r.seq_no + 1) & 0xFF
        return r

    def bod(self, time: str = "12:00:00", date: str = "01JAN00", version: int | None = 2) -> m.LongRecord:
        return self.long(0x0A, m.Bod(time, date, version if self.version == 2 else None))

    def text(self, value: str) -> m.LongRecord:
        return self.long(0xEA, m.Text(value))

    def row_text(self, value: str) -> m.LongRecord:
        return self.long(0x6B, m.Text(value))

    def gps_text(self, value: str) -> m.LongRecord:
        return self.long(0x6A, m.Text(value))

    def minute_header(self, time: str, date: str, elapsed: str, unknown: int = 0x10FD) -> m.LongRecord:
        return self.long(0x5A, m.MinuteHeader(elapsed, unknown, time, date))

    def spectrum(self, counts=None, **kw) -> m.LongRecord:
        p = counts if isinstance(counts, m.Spectrum) else spectrum(counts, **kw)
        return self.long(m.spectrum_tag(self.version), p)

    def eod(self, data: bytes = b"") -> m.LongRecord:
        return self.long(0xFF, m.Raw(data))

    def raw_record(self, tag: int, data: bytes) -> m.LongRecord:
        return self.long(tag, m.Raw(data))

    def short(self, raw: int, tag: int = 0xAA) -> m.ShortItem:
        r = short_item(raw, tag)
        self.records.append(r)
        return r

    def file(self) -> m.File:
        return m.File(self.version, tuple(self.records))

    def bytes(self) -> bytes:
        return write(self.file(), fix=False, allow_invalid=self.allow_invalid)
