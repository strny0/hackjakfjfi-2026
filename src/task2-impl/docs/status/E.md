# Stream E status (level 5: coverage of the oracle's parse routines)

Branch `t2-oracle`. Updated 2026-12-04.

## Done
- **Golden labels fix** (`cli golden`): each accept check is now labelled with its expected outcome (commit
  1f8dcc1). `cli golden` reports OK for all 3 corpus files.
- **Parse routines located**:
  - HWK2DAT: 10 routines, 1078 instructions, 43 conditional branches.
  - SPECT2: 11 routines, 1489 instructions, 56 conditional branches.
  - `validation/coverage_map.py` holds only the image-offset ranges, instruction counts, branch addresses,
    the meaning of each condition and its explanation (`spec` / `gap` / `tool` / `infeasible`).
  - Listings and notes are in `~/src/t2-private/E/`, not in the repo.
- **`validation/coverage.py`**:
  - takes inputs as recipes;
  - runs them through emu2-cov with at most 6 workers;
  - merges the maps in memory as image offsets;
  - reports per routine instructions covered / total and each branch as both / taken / not_taken / never,
    with the first input reaching each side;
  - excludes abnormal runs (timeout, `HALT instruction!`, stray mid-instruction execution) from the merge
    and lists them.
  - Output: `out/coverage/level5_{baseline,grow}.{json,md}`.
- **Baseline** (809 runs: HWK2DAT ×3; SPECT2 `l` / `t` whole window ×3; SPECT2 `l` / `t` per record minute,
  391 + 9 minutes), 34 s:
  - HWK2DAT: 985/1078 instructions (91.4 %); branches 23 both / 11 taken / 8 not-taken / 1 never.
  - SPECT2: 1210/1489 instructions (81.3 %); branches 29 / 20 / 6 / 1.
- **Grow** (baseline + 199 generated cases = 1008 runs), 76 s:
  - HWK2DAT: 1078/1078 instructions (100 %); 43/43 branches both ways.
  - SPECT2: 1477/1489 instructions (99.2 %); 55/56 branches both ways.
  - Remaining SPECT2 branch: `0x155a`, infeasible. `main` checks the argument count before `open_file`.
    Checked with 0, 4 and 7 arguments.
  - Open spec gaps: `0x07e4` / `0x0f90`, a `1a` record over 5446 B. The two tools handle it differently.
- **`docs/coverage.md`**: method, routine table, numbers and how they were produced, every open branch,
  oracle robustness findings.
- **Tests** `tests/test_coverage.py`: 26 tests (map consistency, classification, merging and first hits,
  abnormal-run exclusion, recipe determinism, spectrum builder against an independent decoder, one small
  oracle run).
  - Whole suite: 43 passed in 23 s.
  - With `EMU2=/nonexistent EMU2_COV_BIN=/nonexistent`: 27 passed, 16 skipped.
  - With `HAWK_ASSIGN=/nonexistent` as well: coverage tests 20 passed, 5 skipped.

## How the numbers were checked
- Instruction counts: recursive descent from each entry, in private tooling. Every executed address in the
  merged normal runs is one of those instructions, and no routine contains an indirect jump/call. Checked
  by diffing the merged map against the private disassembly.
- The covered counts after exclusion never exceed the instruction counts (the report would show > 100 %).
- `0x0db7` (SPECT2 BOD len re-check) was first thought infeasible. Measured reachable with BOD len 1 and 3,
  not with 0, 5, 7, 24, 26. Reclassified as `spec`.
- `0x0f90`: SPECT2 accumulates 7 instead of 8 minutes for E1906211 when one `1a` record is 5449 B, with no
  error. HWK2DAT gives `Bad Record Type found` on the same input.
- Hangs: checked with a 90 s timeout. Lengths were set directly on the `ea` record at offset 3697 of
  E1906211.

## Findings for other streams
- **B (spec)**: `hawk2.ksy` should state that a `1a` record longer than 5446 B is not readable by the oracle
  (widest possible is 5449 B).
- **C / D**:
  - A record len 0 hangs both tools.
  - An `ea` len of 1000 / 2896 hangs SPECT2, and 48906 hangs both.
  - Some random flips make SPECT2 run into stray code (`HALT instruction!`).
  - The two tools disagree on 5447–5449 B spectra.

## Requests (files I do not own)
- **`validation/oracle.py` (stream A)**: add emu2's `HALT instruction!` to `REJECT_MARKERS`, or treat it as an
  error. Today such a run counts as `accepted=True` with no error code (flip seeds 8, 12, 19 on E1906211,
  SPECT2).

## Disk
- `du -sh`: `out/` 1.9 MB, `.cache/` 7.6 MB. /tmp tmpfs 3 % used.

## Blockers
- None.
