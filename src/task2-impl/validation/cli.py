"""Command line for the oracle harness.

    uv run python -m validation.cli oracle <file>                  # -> out/oracle/<stem>/
    uv run python -m validation.cli golden                         # -> out/golden/, checks known hashes
    uv run python -m validation.cli coverage <files...> [-j N]     # -> out/coverage/

Each tool run is HWK2DAT plus SPECT2 ``l`` and ``t`` over the whole file. For each run the directory gets
``<run>.txt`` (stdout as the tool printed it, CP437 bytes), ``<run>.json`` (the parsed output) and an
entry in ``summary.json`` (outcome, fault, return code, accepted, errors, duration, sha256 of stdout).
``outcome`` is accept / reject / hang / abnormal (see ``oracle.outcome``); ``golden`` compares it with the
expected outcome, so a hang or an emulator fault never passes as a correct reject.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

import numpy as np

from . import oracle
from .oracle_parse import dumps, parse

OUT = oracle.ROOT / "out"

# Known reference values (checked independently, see docs/research/2/validation.md and docs/status/A.md).
KNOWN = {
    ("E0001011.200", "hwk2dat"): {"bytes": 105630,
                                  "sha256": "a0098950ddacbc397d840f898a631e9cf89c1f7e94a359e245ef52059cff48f9"},
}
EXPECT = {  # corpus file -> (expected outcome of every run, complete HWK2DAT records)
    "E0001011.200": ("accept", 390),
    "E1906211.222": ("accept", 8),
    "D2103241.243": ("reject", 0),
}


def tool_runs(path: Path | str, name: str | None = None) -> list[tuple[str, oracle.Job]]:
    return [
        ("hwk2dat", oracle.Job("hwk2dat", path, (), name)),
        ("spect2_l", oracle.Job("spect2", path, ("l", *oracle.WHOLE_WINDOW), name)),
        ("spect2_t", oracle.Job("spect2", path, ("t", *oracle.WHOLE_WINDOW), name)),
    ]


def write_runs(dest: Path, path: Path, workers: int) -> dict[str, dict]:
    dest.mkdir(parents=True, exist_ok=True)
    runs = tool_runs(path)
    summary = {}
    for (label, _), r in zip(runs, oracle.run_many([j for _, j in runs], workers=workers)):
        (dest / f"{label}.txt").write_bytes(r.stdout_raw)
        parsed = parse(r)
        (dest / f"{label}.json").write_text(dumps(parsed))
        summary[label] = {
            "tool": r.tool, "args": list(r.args), "input_name": r.input_name,
            "outcome": r.outcome, "fault": r.fault, "returncode": r.returncode,
            "timed_out": r.timed_out, "accepted": r.accepted, "errors": list(r.errors),
            "duration_s": round(r.duration, 3), "stdout_bytes": len(r.stdout_raw),
            "stdout_sha256": hashlib.sha256(r.stdout_raw).hexdigest(),
            "records": len(parsed.records) if r.tool == "hwk2dat" else None,
            "unparsed_lines": len(parsed.unparsed),
        }
    (dest / "summary.json").write_text(json.dumps(summary, indent=1))
    return summary


def cmd_oracle(a: argparse.Namespace) -> int:
    path = Path(a.file)
    dest = OUT / "oracle" / path.name.split(".")[0]
    s = write_runs(dest, path, a.jobs)
    for label, v in s.items():
        print(f"{label:9s} outcome={v['outcome']:8s} fault={v['fault']} errors={v['errors']} records={v['records']} "
              f"{v['stdout_bytes']} B {v['duration_s']} s")
    print(f"wrote {dest}")
    return 0


def golden_checks(f: str, s: dict[str, dict]) -> dict[str, bool]:
    """Named checks of one corpus file's write_runs summary against EXPECT and KNOWN."""
    want, n = EXPECT[f]
    checks = {f"{label} outcome {want}": v["outcome"] == want for label, v in s.items()}
    checks[f"{n} records"] = s["hwk2dat"]["records"] == n
    checks["no unparsed lines"] = all(v["unparsed_lines"] == 0 for v in s.values())
    for label, v in s.items():
        if (k := KNOWN.get((f, label))):
            checks[f"{label} {k['bytes']} B"] = v["stdout_bytes"] == k["bytes"]
            checks[f"{label} sha256 {k['sha256'][:8]}"] = v["stdout_sha256"] == k["sha256"]
    return checks


def cmd_golden(a: argparse.Namespace) -> int:
    ok = True
    for f in oracle.CORPUS:
        s = write_runs(OUT / "golden" / f.split(".")[0], oracle.corpus(f), a.jobs)
        checks = golden_checks(f, s)
        bad = [k + (f" (got {s[k.split()[0]]['outcome']}: {s[k.split()[0]]['fault']})" if " outcome " in k else "")
               for k, v in checks.items() if not v]
        ok &= not bad
        print(f"{f}: {'OK' if not bad else 'FAIL ' + ', '.join(bad)} ({', '.join(checks)})")
    print(f"wrote {OUT / 'golden'}")
    return 0 if ok else 1


def cmd_coverage(a: argparse.Namespace) -> int:
    if not oracle.available(coverage=True):
        print("emu2-cov not found; run tools/build_emu2.sh or set EMU2_COV_BIN", file=sys.stderr)
        return 2
    dest = OUT / "coverage"
    dest.mkdir(parents=True, exist_ok=True)
    jobs = [(Path(f).name, label, j) for f in a.files for label, j in tool_runs(Path(f))]
    merged = {t: oracle.Coverage.empty() for t in oracle.TOOLS}
    per_run = []
    results = oracle.iter_many((j for *_, j in jobs), workers=a.jobs, coverage=True)
    for (fname, label, _), r in zip(jobs, results):
        if r.outcome in ("hang", "abnormal") or r.coverage is None:   # stray code must not inflate coverage
            print(f"{fname} {label}: not merged: {r.outcome} {r.fault or 'no coverage dump'}", file=sys.stderr)
            continue
        merged[r.tool] = merged[r.tool] | r.coverage
        per_run.append({"file": fname, "run": label, "outcome": r.outcome, "fault": r.fault,
                        "accepted": r.accepted, "errors": list(r.errors),
                        "duration_s": round(r.duration, 3), **r.coverage.counts()})
    for t, c in merged.items():
        np.savez_compressed(dest / f"{t}.npz", executed=c.executed, taken=c.taken, not_taken=c.not_taken,
                            psp_seg=c.psp_seg)
    summary = {"runs": per_run, "merged": {t: {**c.counts(), "psp_seg": c.psp_seg} for t, c in merged.items()}}
    (dest / "summary.json").write_text(json.dumps(summary, indent=1))
    for t, c in summary["merged"].items():
        print(f"{t}: {c}")
    print(f"wrote {dest}")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="validation.cli", description=__doc__.split("\n\n")[0])
    ap.add_argument("-j", "--jobs", type=int, default=6, help="parallel oracle runs (default 6)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("oracle", help="run both tools on one file, write out/oracle/<stem>/")
    p.add_argument("file")
    sub.add_parser("golden", help="regenerate out/golden/ for the corpus and check known values")
    p = sub.add_parser("coverage", help="merged emu2-cov coverage of both tools over files")
    p.add_argument("files", nargs="+")
    a = ap.parse_args(argv)
    if not oracle.available():
        print("emu2 or the vendor EXEs not found; run tools/build_emu2.sh or set EMU2 / HAWK_ASSIGN",
              file=sys.stderr)
        return 2
    return {"oracle": cmd_oracle, "golden": cmd_golden, "coverage": cmd_coverage}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
