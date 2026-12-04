# Stream A status (oracle harness and coverage)

Branch `t2-oracle`. Updated 2026-12-04.

## Done
- `pyproject.toml` (uv, non-packaged; numpy; dev group pytest; `pythonpath = ["."]`), `uv.lock`, `.gitignore` (`.cache/`, `out/`, `.venv/`).
- `tools/build_emu2.sh` builds emu2 9d8698d into `.cache/emu2/emu2` (checked: built from `EMU2_REPO=~/tools/emu2`).
- `validation/oracle.py` is **usable**: `run`, `run_many`, `iter_many`, `hwk2dat`, `spect2_whole`, `spect2_record`, `Job`, `OracleResult`, `Coverage`.
  - Checked: HWK2DAT on `E0001011.200` → 105 630 B, sha256 `a0098950…48f9` (matches the known hash), 0.58 s.
  - Checked: both v2 files accepted by HWK2DAT and SPECT2 (whole-file window `01jan00 00:00 31dec99 23:59`); `D2103241.243` rejected by both (`not_v2`).
  - Checked: 16 identical runs with `run_many(workers=8)` in 1.44 s, all stdout identical.

## Findings about the tools
- The input name only appears in echoed lines (HWK2DAT as given, SPECT2 lower-cased); otherwise output is byte-identical (checked with `X.DAT` vs `E0001011.200`). The harness uses the input's 8.3 name, else `INPUT.DAT`; pass `name=` to fix it.
- Exit code is 0 even on reject; rejection is detected from messages (`REJECT_MARKERS` in `oracle.py`, from outputs and `strings`) plus Turbo Pascal `Runtime error N at SSSS:OOOO`.
- An empty input is *accepted* by HWK2DAT (prints header, "Ready to Close Data File", no records). Random bytes starting with `00` → `Bad Record Type found -> 00`.
- The SPECT2 window `01jan00 00:00 31dec99 23:59` covers both v2 files (sizes equal to the exact window for E0001011).

## In progress
- `validation/oracle_parse.py`, `validation/cli.py`, tests.
- Coverage patch `tools/emu2-cov.patch` / `emu2-cov`.

## Blockers
- none

## Disk
- `.cache/`: 4.2M (emu2 source + build)
