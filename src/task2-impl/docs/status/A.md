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

- `validation/oracle_parse.py`: HWK2DAT (BOD, TEXT, EOD, records with raw + parsed values, the cut last record as `partial`) and SPECT2 (`l` lists, `t` table, minutes, events). Its docstring defines the level-2 normalisation. 0 unparsed lines on all corpus outputs (checked by `cli golden`).
- `validation/cli.py`: `oracle <file>`, `golden`, `coverage <files...>`. `golden` passes: E0001011 390 records + known size/hash, E1906211 8 records, D2103241 rejected by both tools.
- Tests `tests/test_oracle.py`, `tests/test_oracle_parse.py`, `tests/conftest.py`: 15 passed, 2 skipped (coverage, no emu2-cov yet) in 15 s. With `EMU2=/nonexistent`: 2 passed (parser-only), 15 skipped.
  - Checked by test: `total_cpm == Σhi == Σlo` and `gamma_cpm == Σhi[0:100]` on all 390 + 8 records (one SPECT2 `l` run per record minute, start == end, 1 accumulated minute each).
  - Checked by test: 25 truncated/random inputs × 2 tools, none hangs (timeout 15 s).
- HWK2DAT prints the last record only partly ("Ready to Close Data File" after field 20), and SPECT2 lists that minute but does not accumulate it (E0001011: 391 minute lines, 390 accumulated; E1906211: 9 vs 8).

- `tools/emu2-cov.patch` (new `src/cov.c`/`cov.h`, GPL-2.0 like emu2, ~10 hook lines in cpu.c/dos.c/main.c): 1 MiB byte maps of executed instruction starts and taken / not-taken conditional jumps (Jcc, LOOP/LOOPE/LOOPNE, JCXZ), keyed by linear address CS*16+IP (the jump's own address); dumped at exit to `$EMU2_COV` with a 16-byte header (`EMU2COV1`, PSP segment of the program). `build_emu2.sh` builds it as `.cache/emu2/emu2-cov` (git worktree of the same clone, stamp = commit + patch hash).
  - Overhead, measured with `oracle.run` on E0001011.200, median of 7 sequential runs each: HWK2DAT plain 0.569 s, cov 0.635 s (**1.12×**); SPECT2 `l` plain 0.422 s, cov 0.456 s (**1.08×**). Target was < 3×.
  - Output with coverage is byte-identical to plain (checked, and by `test_coverage_same_output_as_plain`).
  - `cli coverage` on the 3 corpus files (all 3 tool runs each), merged: HWK2DAT 2696 executed addresses, 149 taken, 164 not-taken jumps; SPECT2 3949 / 209 / 196. PSP segment 0x87 (EXE image base = PSP + 0x10). These include emu2's own BIOS stubs and the Turbo Pascal runtime; mapping to the parse routines is stream E's job.
- `README.md`: setup and harness usage.
- Tests now: 17 passed in 15 s (coverage tests included).

## Next
- Stream E (level-5 coverage) waits for the sub-lead's go.

## Blockers
- none

## Disk
- `.cache/`: 7.6 MB (emu2 sources + both binaries); `out/`: 1.2 MB (golden, oracle/E1906211, coverage). Checked with `du -sh` after `cli golden` and `cli coverage`.
