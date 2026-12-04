"""Level 5: coverage of the oracle's parse routines (VALIDATION_RULES.md, docs/coverage.md).

Runs inputs through ``emu2-cov``, merges the executed / taken / not-taken maps in memory as image offsets
(see ``coverage_map``), and reports per parse routine the instructions covered and each conditional branch
as ``both`` / ``taken`` (only) / ``not_taken`` (only) / ``never``, with the first input that hit each side.

Inputs are **recipes**, never files: a seed (corpus file name, or none) and a list of mutation ops,
regenerated on demand (WORKPLAN "Disk budget"). Ops (all JSON-serialisable lists):

- ``["trunc", n]``                keep the first n bytes
- ``["set", off, "hex"]``         overwrite bytes at off
- ``["splice", off, n, "hex"]``   replace n bytes at off by the given bytes
- ``["spectrum", off, code, v, n]``  replace the long record at off by a 1a record whose first n channels
                                  (default all 1280) have width code ``code`` and value ``v``, the rest
                                  code 0 (len and checksum recomputed)
- ``["flip", rng_seed, count]``   xor ``count`` random bytes (Python ``random.Random(rng_seed)``) with 1..255

Usage::

    uv run python -m validation.coverage baseline [-j 6]   # corpus only
    uv run python -m validation.coverage grow [-j 6]       # corpus + generated inputs
    # -> out/coverage/level5_<set>.json and .md
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import sys
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from . import oracle
from .coverage_map import MAP, WHY, R
from .oracle_parse import parse_spect2

IMAGE = 0x10000          # the parse routines of both tools lie in the first 64 KiB of the image
SHORT_TAGS = (0xAA, 0x9A, 0x4A, 0x3A)
OUT = oracle.ROOT / "out" / "coverage"


# ---------------------------------------------------------------- recipes

@dataclass(frozen=True)
class Recipe:
    seed: str | None                      # corpus file name, or None for an empty file
    ops: tuple[tuple, ...] = ()

    def to_json(self) -> dict:
        return {"seed": self.seed, "ops": [list(o) for o in self.ops]}


def _checksum(rec: bytes | bytearray) -> int:
    return (sum(rec) - sum(rec[5:7])) & 0xFFFF


def build_spectrum(header: bytes, code: int, value: int, n: int = 1280) -> bytes:
    """A 1a record whose first ``n`` channels have width ``code`` (0..3) holding ``value`` and the rest
    code 0; header = the first 3 bytes (tag, run_id, seq)."""
    codes = [code] * n + [0] * (1280 - n)
    width = b"".join(sum(c << (14 - 2 * k) for k, c in enumerate(codes[8 * j:8 * j + 8])).to_bytes(2, "little")
                     for j in range(160))
    size = (0, 1, 2, 4)[code]
    values = (value & ((1 << (8 * size)) - 1)).to_bytes(size, "little") * n if size else b""
    payload = width + len(values).to_bytes(2, "little") + values
    rec = bytearray(header[:3] + (7 + len(payload)).to_bytes(2, "little") + b"\0\0" + payload)
    rec[5:7] = _checksum(rec).to_bytes(2, "little")
    return bytes(rec)


def materialise(r: Recipe) -> bytes:
    data = bytearray(oracle.corpus(r.seed).read_bytes() if r.seed else b"")
    for op in r.ops:
        k = op[0]
        if k == "trunc":
            del data[op[1]:]
        elif k == "set":
            b = bytes.fromhex(op[2])
            data[op[1]:op[1] + len(b)] = b
        elif k == "splice":
            data[op[1]:op[1] + op[2]] = bytes.fromhex(op[3])
        elif k == "spectrum":
            off = op[1]
            n = int.from_bytes(data[off + 3:off + 5], "little")
            data[off:off + n] = build_spectrum(bytes(data[off:off + 3]), *op[2:])
        elif k == "flip":
            rng = random.Random(op[1])
            for _ in range(op[2]):
                if data:
                    data[rng.randrange(len(data))] ^= rng.randrange(1, 256)
        else:
            raise ValueError(f"unknown op {op!r}")
    return bytes(data)


def walk(data: bytes) -> Iterator[tuple[int, int, int]]:
    """(offset, tag, length) of each record, framed the way both tools' record loops frame it."""
    off = 0
    while off < len(data):
        tag = data[off]
        n = 3 if tag in SHORT_TAGS else (int.from_bytes(data[off + 3:off + 5], "little") if off + 5 <= len(data) else 0)
        if n <= 0:
            return
        yield off, tag, n
        off += n


@dataclass(frozen=True)
class Case:
    id: str
    tool: str
    recipe: Recipe | None                 # None: no input file argument at all
    args: tuple[str, ...] = ()

    def job(self) -> oracle.Job:
        data = materialise(self.recipe) if self.recipe else None
        return oracle.Job(self.tool, data, self.args, "INPUT.DAT" if self.recipe else None)

    def to_json(self) -> dict:
        return {"id": self.id, "tool": self.tool, "args": list(self.args),
                "recipe": self.recipe.to_json() if self.recipe else None}


# ---------------------------------------------------------------- input sets

def whole(fmt: str) -> tuple[str, ...]:
    return (fmt, *oracle.WHOLE_WINDOW)


def record_minutes(seed: str) -> list[str]:
    """Minute lines ("01JAN00 12:01") SPECT2 lists for the whole file (one plain run)."""
    return parse_spect2(oracle.spect2_whole(oracle.corpus(seed), "l")).minutes


def baseline_cases(per_record: bool = True) -> list[Case]:
    cases = []
    for f in oracle.CORPUS:
        rc = Recipe(f)
        cases += [Case(f"{f}:hwk2dat", "hwk2dat", rc),
                  Case(f"{f}:spect2 l", "spect2", rc, whole("l")),
                  Case(f"{f}:spect2 t", "spect2", rc, whole("t"))]
    if per_record:
        for f in oracle.CORPUS[:2]:
            for m in record_minutes(f):
                d, t = m.lower().split()
                for fmt in "lt":
                    cases.append(Case(f"{f}:spect2 {fmt} {m}", "spect2", Recipe(f), (fmt, d, t, d, t)))
    return cases


def grow_cases(seed: str = "E1906211.222", flips: int = 64) -> list[Case]:
    """Generated inputs aimed at the branches the corpus leaves uncovered (docs/coverage.md)."""
    data = oracle.corpus(seed).read_bytes()
    recs = list(walk(data))
    first = {}
    for off, tag, n in recs:
        first.setdefault(tag, (off, n))
    bod, bodn = first[0x0A]
    m5a = [o for o, t, _ in recs if t == 0x5A]
    sp1a = first[0x1A][0]
    out: list[Case] = []

    def both(cid: str, r: Recipe, spect_args: tuple[str, ...] = whole("l")) -> None:
        out.append(Case(f"{cid}:hwk2dat", "hwk2dat", r))
        out.append(Case(f"{cid}:spect2", "spect2", r, spect_args))

    both("empty file", Recipe(None))
    # EOF inside the record header: cut a long record after its tag / run_id / seq / len lo / len hi,
    # and a short item after its tag.
    lo_off = first[0xEA][0]
    for k, what in enumerate(("tag", "run_id", "seq", "len lo", "len hi"), 1):
        both(f"cut after {what} of record at {lo_off}", Recipe(seed, (("trunc", lo_off + k),)))
    sh = first[0xAA][0]
    both(f"cut after tag of short item at {sh}", Recipe(seed, (("trunc", sh + 1),)))
    both(f"cut inside payload of record at {lo_off}", Recipe(seed, (("trunc", lo_off + 9),)))
    # tags absent from the corpus
    for t in ("4a", "3a"):
        both(f"short item at {sh} tagged {t}", Recipe(seed, (("set", sh, t),)))
    both(f"record at {m5a[1]} tagged ff (EOD)", Recipe(seed, (("set", m5a[1], "ff"),)))
    both(f"record at {m5a[1]} tagged 7b (unknown)", Recipe(seed, (("set", m5a[1], "7b"),)))
    # BOD checks
    both("BOD version 3", Recipe(seed, (("set", bod + 24, "03"),)))
    for n in (0, 1, 3, 5, 7, 24, 26):
        both(f"BOD len {n}", Recipe(seed, (("set", bod + 3, n.to_bytes(2, "little").hex()),)))
    # empty strings
    for t in (0xEA, 0x6A, 0x6B):
        o = first[t][0]
        both(f"empty pstr in {t:02x} at {o}", Recipe(seed, (("set", o + 7, "00"),)))
    # spectra: every channel at width code c (code 3: len 5449 > the 5446-byte buffer), and code 3 in
    # the first 8 channels only (high gain, record fits)
    for c, v in ((0, 0), (1, 7), (2, 300), (3, 70000)):
        both(f"1a at {sp1a} all channels code {c}", Recipe(seed, (("spectrum", sp1a, c, v),)))
    both(f"1a at {sp1a} channels 0-7 code 3", Recipe(seed, (("spectrum", sp1a, 3, 70000, 8),)))
    # month names in the minute header date (offset of the date pstr: 7 + 1 + 10 + 2 + 1 + 8 + 1 + 2)
    first5 = m5a[0]
    for mon in ("FEB", "MAR", "APR", "MAY", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC", "XYZ"):
        out.append(Case(f"5a at {first5} month {mon}:spect2", "spect2",
                        Recipe(seed, (("set", first5 + 32, mon.encode().hex()),)), whole("l")))
    # command line and file system
    for tool, args in (("hwk2dat", ()), ("hwk2dat", ("NOFILE.DAT",)),
                       ("spect2", ()), ("spect2", (*whole("l"), "NOFILE.DAT"))):
        out.append(Case(f"no input, args {list(args)}:{tool}", tool, None, args))
    for i in range(flips):
        both(f"flip seed {i}", Recipe(seed, (("flip", i, 4),)))
    return out


# ---------------------------------------------------------------- measuring

def _image_maps(cov: oracle.Coverage) -> np.ndarray:
    """(3, IMAGE) bool: executed, taken, not taken, indexed by image offset."""
    base = (cov.psp_seg + 0x10) * 16
    return np.stack([np.unpackbits(m)[base:base + IMAGE].astype(bool)
                     for m in (cov.executed, cov.taken, cov.not_taken)])


def check_exes() -> None:
    for tool, m in MAP.items():
        h = hashlib.sha256(oracle.corpus(m["exe"]).read_bytes()).hexdigest()
        if h != m["sha256"]:
            raise RuntimeError(f"{m['exe']} sha256 {h} does not match coverage_map ({m['sha256']})")


HALT = "HALT instruction!"   # emu2's message when the guest executes HLT: the oracle ran into stray code


@dataclass
class Measurement:
    """Merged maps per tool. A run is merged only if it ended normally (see ``abnormal``); abnormal runs
    are kept in ``runs`` with the reason, so wild jumps after memory corruption cannot inflate coverage."""
    maps: dict[str, np.ndarray] = field(default_factory=lambda: {t: np.zeros((3, IMAGE), bool) for t in MAP})
    first: dict[str, dict[tuple[int, int], str]] = field(default_factory=lambda: {t: {} for t in MAP})
    runs: list[dict] = field(default_factory=list)

    def abnormal(self, tool: str, r: oracle.OracleResult, m: np.ndarray | None) -> str | None:
        if r.timed_out:
            return "timed out"
        if m is None:
            return "no coverage dump"
        if HALT in r.stdout:
            return "halted in stray code"
        merged = self.maps[tool][0] | m[0]
        over = [x.name for x in MAP[tool]["routines"] if merged[x.entry:x.end].sum() > x.instructions]
        return f"executed more addresses than instructions in {', '.join(over)}" if over else None

    def add(self, case: Case, r: oracle.OracleResult) -> None:
        t = case.tool
        m = _image_maps(r.coverage) if r.coverage is not None else None
        run = {"id": case.id, "accepted": r.accepted, "errors": list(r.errors)}
        if (why := self.abnormal(t, r, m)):
            run["abnormal"] = why
            self.runs.append(run)
            return
        new = m & ~self.maps[t]
        firsts = self.first[t]
        for side in (1, 2):                      # record the first case that hit each branch side
            for a in np.flatnonzero(new[side]):
                firsts.setdefault((int(a), side), case.id)
        run["new_branch_sides"] = int(new[1].sum() + new[2].sum())
        self.maps[t] |= m
        self.runs.append(run)


def measure(cases: Iterable[Case], workers: int = 6, timeout: float = 20) -> Measurement:
    """Run all cases with coverage (at most ``workers`` oracle processes) and merge in case order."""
    check_exes()
    cases = list(cases)
    meas = Measurement()
    results = oracle.iter_many((c.job() for c in cases), workers=workers, coverage=True, timeout=timeout)
    for c, r in zip(cases, results):
        meas.add(c, r)
    return meas


# ---------------------------------------------------------------- reporting

STATES = ("both", "taken", "not_taken", "never")


def branch_state(taken: bool, not_taken: bool) -> str:
    return STATES[0] if taken and not_taken else "taken" if taken else "not_taken" if not_taken else "never"


def routine_report(tool: str, r: R, maps: np.ndarray, first: dict) -> dict:
    ex = maps[0][r.entry:r.end]
    branches = []
    for a, (when, why, ref) in sorted(r.branches.items()):
        st = branch_state(bool(maps[1][a]), bool(maps[2][a]))
        branches.append({"addr": f"0x{a:04x}", "taken_when": when, "state": st, "why": why, "ref": ref,
                         "first_taken": first.get((a, 1)), "first_not_taken": first.get((a, 2))})
    counts = {s: sum(b["state"] == s for b in branches) for s in STATES}
    covered = int(ex.sum())
    return {"name": r.name, "role": r.role, "range": f"0x{r.entry:04x}-0x{r.end:04x}",
            "instructions": r.instructions, "covered": covered,
            "instr_pct": round(100 * covered / r.instructions, 1), "branches": counts, "branch_list": branches}


def is_open(b: dict) -> bool:
    """A branch the level-5 criterion asks us to list: not exercised both ways (whatever the explanation),
    or exercised but not explained by the spec (``gap``)."""
    return b["state"] != "both" or b["why"] == "gap"


def report(meas: Measurement, label: str) -> dict:
    tools = {}
    for t, m in MAP.items():
        rs = [routine_report(t, r, meas.maps[t], meas.first[t]) for r in m["routines"]]
        tot_i = sum(r["instructions"] for r in rs)
        cov_i = sum(r["covered"] for r in rs)
        bc = {s: sum(r["branches"][s] for r in rs) for s in STATES}
        tools[t] = {"exe": m["exe"], "sha256": m["sha256"], "instructions": tot_i, "covered": cov_i,
                    "instr_pct": round(100 * cov_i / tot_i, 1), "branches": bc,
                    "branch_sides_pct": round(100 * (2 * bc["both"] + bc["taken"] + bc["not_taken"])
                                              / (2 * sum(bc.values())), 1),
                    "routines": rs}
    runs = meas.runs
    return {"set": label, "runs": len(runs), "accepted": sum(r["accepted"] for r in runs),
            "abnormal": [r for r in runs if "abnormal" in r], "tools": tools}


def markdown(rep: dict) -> str:
    L = [f"# Level 5 coverage: `{rep['set']}`", "",
         f"{rep['runs']} oracle runs, {rep['accepted']} accepted; {len(rep['abnormal'])} abnormal runs "
         "not merged (listed at the end).", ""]
    for t, d in rep["tools"].items():
        b = d["branches"]
        L += [f"## {d['exe']}", "",
              f"Instructions {d['covered']}/{d['instructions']} ({d['instr_pct']} %); branches: "
              f"{b['both']} both, {b['taken']} taken-only, {b['not_taken']} not-taken-only, {b['never']} never "
              f"({d['branch_sides_pct']} % of branch sides).", "",
              "| Routine | Role | Image range | Instructions | Both | Taken only | Not-taken only | Never |",
              "|---|---|---|---|---|---|---|---|"]
        for r in d["routines"]:
            c = r["branches"]
            L.append(f"| {r['name']} | {r['role']} | {r['range']} | {r['covered']}/{r['instructions']} "
                     f"({r['instr_pct']} %) | {c['both']} | {c['taken']} | {c['not_taken']} | {c['never']} |")
        L += ["", "| Branch | Routine | Taken when | State | Why | Reference |", "|---|---|---|---|---|---|"]
        for r in d["routines"]:
            for x in r["branch_list"]:
                if is_open(x):
                    L.append(f"| {x['addr']} | {r['name']} | {x['taken_when']} | {x['state']} | {x['why']} | {x['ref']} |")
        L.append("")
    if rep["abnormal"]:
        L += ["## Abnormal runs (not merged)", "", "| Input | Reason | Errors |", "|---|---|---|"]
        L += [f"| {r['id']} | {r['abnormal']} | {', '.join(r['errors'])} |" for r in rep["abnormal"]]
        L.append("")
    return "\n".join(L)


def write(rep: dict, cases: list[Case], runs: list[dict], dest: Path = OUT) -> Path:
    dest.mkdir(parents=True, exist_ok=True)
    stem = dest / f"level5_{rep['set']}"
    (stem.with_suffix(".json")).write_text(json.dumps({**rep, "cases": [c.to_json() for c in cases], "run_log": runs}, indent=1))
    (stem.with_suffix(".md")).write_text(markdown(rep))
    return stem


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="validation.coverage", description=__doc__.split("\n\n")[0])
    ap.add_argument("set", choices=("baseline", "grow"))
    ap.add_argument("-j", "--jobs", type=int, default=6, help="parallel oracle runs (default 6)")
    ap.add_argument("--no-per-record", action="store_true", help="skip SPECT2 per-record runs")
    a = ap.parse_args(argv)
    if not oracle.available(coverage=True):
        print("emu2-cov or the vendor EXEs not found; run tools/build_emu2.sh", file=sys.stderr)
        return 2
    cases = baseline_cases(per_record=not a.no_per_record)
    if a.set == "grow":
        cases += grow_cases()
    meas = measure(cases, workers=a.jobs)
    rep = report(meas, a.set)
    stem = write(rep, cases, meas.runs)
    for t, d in rep["tools"].items():
        print(f"{d['exe']}: instructions {d['covered']}/{d['instructions']} ({d['instr_pct']} %), "
              f"branches {d['branches']}")
    print(f"wrote {stem}.json, {stem}.md")
    return 0


if __name__ == "__main__":
    sys.exit(main())
