# Task 2 status summary (sub-lead, iowin/t14)

Updated: 2026-12-04 22:36 CEST: C stage 2 (level 2) merged; C on stage 3 (writer + level 3). D and F start after it.

## Setup
- WSL-native clone: `~/src/hackjakfjfi-2026` on iowin (WSL2 Fedora 43), branch `jakub-develop`, pushes to origin over HTTPS via gh.
- Worktrees: `~/src/hackjakfjfi-2026-t2-oracle` (`t2-oracle`), `~/src/hackjakfjfi-2026-t2-spec` (`t2-spec`), both from `jakub-develop` @ 5fd9dd6 (includes the disk budget).
- Worker briefs (outside the repo): `~/src/t2-briefs/{A,B}.md` = stream section of WORKPLAN.md + PROJECT_CONTEXT.md + VALIDATION_RULES.md + common rules (git, status file, disk budget, no sudo).
- emu2 9d8698d prebuilt at `/home/jakub.strnad/tools/emu2/emu2` until stream A ships `tools/build_emu2.sh`.

## Streams
| Stream | Branch | hc terminal | State | Notes |
|---|---|---|---|---|
| A: oracle harness + coverage | `t2-oracle` | (ended) | **merged** 21:20 (1a44c14) | |
| E: level-5 coverage | `t2-oracle` | (ended) | **merged** 21:58 (8eab23a); oracle fix **merged** 22:25 (460cbc0); golden-check fix **merged** 22:32 (a11c5ba) | Done. No open requests in `E.md`. |
| B: v2 layout into Kaitai | `t2-spec` | (ended) | **merged** 21:27 (9a36db5) | Framing corrected: 7-byte long-record header with checksum; there is no break at byte 29054. |
| B1: v1 layout (bonus) | `t2-spec-v1` | iowin `t1d` | **merged** 21:40 (9dce970); spec fix **merged** 21:56 (f1201b4); spec fix 2 **merged** 22:03 (99150a4) | 5446 B spectrum-record limit documented (from E); G's `indep/` reader moved to 1.5 keV/um. Worker ended 22:12; spec worktrees removed. |
| C: reader/writer L1-3 | `t2-reader` | iowin `t1j` (t2-reader) | stage 1 **merged** 22:22 (cc6ef9c); stage 2 **merged** 22:36 (eb49f3c); now on stage 3 (writer + level 3) | Stages: (1) reader + L1, (2) L2, (3) writer + L3, (4) L6 vs G. D and F start from the stage-3 merge. Brief `~/src/t2-briefs/C.md`. |
| G: independent reader (L6) | `t2-indep` | (ended) | **merged** 21:50 (c860002) | Level-6 comparison against C's reader is pending until C exists; G's canonical JSONL format is in `indep/README.md`. |
| D, F | - | - | waiting for C | |

## Merged into jakub-develop
- **A** (`t2-oracle` @ 1a44c14), 21:20. Sub-lead check on a fresh /tmp worktree of origin/t2-oracle: `tools/build_emu2.sh` cloned and built emu2 + emu2-cov from GitHub; `pytest` 17 passed (15.0 s); with `EMU2=/nonexistent` 15 skipped, 2 passed; `cli golden` OK for all 3 files (E0001011: 390 records, HWK2DAT 105630 B, sha256 a0098950...; E1906211: 8 records; D2103241: rejected by HWK2DAT "This file is not version 2.0 data format" and by SPECT2, checked by hand); `.cache` 7.5 MB, `out` 1 MB. Re-ran pytest on the merge commit: 17 passed. Diff touches only stream-A-owned files.
  - Worker-reported, not re-measured by the sub-lead: emu2-cov overhead 1.12x (HWK2DAT) and 1.08x (SPECT2 l), median of 7; Σ identities hold on all 398 records; 50 truncated/random inputs, no hang.
  - Tool facts from A: exit code is always 0 (reject only via output text); an empty file is accepted with 0 records; the last record is printed only partly by HWK2DAT.
  - Nit sent back to A: `cli golden` labels its checks "hwk2dat accepted" even when the expected value is "rejected"; reads as if the v1 file were accepted.

- **B** (`t2-spec` @ 9a36db5), 21:27. Sub-lead check on a fresh /tmp worktree: `tools/get_ksc.sh compile` fetched JRE 21 + ksc 0.11 and compiled `hawk2.ksy` (`-t python --read-write`). An own script (outside the repo) parsed E0001011.200 (370 173 of 370 173 B consumed, 11 894 records, 390 spectrum records `1a`) and E1906211.222 (24 390 of 24 390 B, 442 records, 8 spectra); `_write` gave byte-identical files for both. No disassembly text in RE_NOTES. pytest on the merge commit: 17 passed.
  - Worker-reported, not re-checked by the sub-lead: all 398 per-minute spectra equal SPECT2 output; 6 342 long-record checksums valid; low-gain width 1.0 keV/um (from the SPECT2 label code); D, gamma D, H, Q and the dead-time factor are stored as instrument text, so the 11 % D miss is the instrument's own calculation; the 4-s dose samples sum to D within 0.2 % (E1906211) and 1 % (E0001011 overall; per-minute scatter 0.37-1.59x unexplained).
  - B's checks ran from a scratch script that is not in the repo; level-1 tests of the spec are left to C.
  - Nit: `get_ksc.sh compile` writes to `build/ksy` by default, and `build/` is not gitignored.

- **B1** (`t2-spec-v1` @ 9dce970), 21:40. Sub-lead check on a fresh /tmp worktree: ksc 0.11 (`--read-write`) compiled `hawk1.ksy`; D2103241.243 parsed with 326 867 of 326 867 B consumed, 10 689 records (389 spectrum records, tag `ba`), and `_write` gave a byte-identical file. Diff touches only B1's three files; no disassembly in RE_NOTES_v1. pytest on the merge commit: 17 passed.
  - Worker-reported: no v1 oracle exists (both tools reject v1), so the top status in `hawk1.ksy` is *consistent*: 30 fields consistent, 1 unresolved. On a copy patched into v2 form, SPECT2 per-minute output equals the hawk1 decode in 389/389 minutes and HWK2DAT rows match in 389/389 full rows.
  - **Finding against B's v2 spec:** both v2 files carry instrument text saying 1.5 keV/um steps, and their Q tables match ICRP-60 only for 1.5 (within 0.005); `hawk2.ksy` uses 1.0 from SPECT2's labels. The B1 worker is resolving this on `t2-spec-fix` before C starts.

- **G** (`t2-indep` @ c860002), 21:50. Sub-lead check on a fresh /tmp worktree: imports are standard library only; diff touches only `indep/`. `pytest indep`: 32 passed. Against the Kaitai-generated `hawk2.ksy` parser, record count and full tag sequence are identical (E0001011: 11 894 records; E1906211: 442). Rejects with a precise `Hawk2FormatError`: the file cut at 20 000 B and at 24 389 B, one flipped byte (checksum mismatch at the right offset), and the v1 file. Full suite on the merge commit: 17 passed.
  - Note: the main `pytest` config collects only `tests/`; run `uv run --with pytest pytest indep` for G's tests. C or D should wire them in.
  - G found that `hawk2.ksy`'s `minute_header.unknown` description is wrong on E0001011 (10 distinct values, not "0x10fd almost always"); passed to the `t2-spec-fix` task.
  - Worker-reported: per-minute short-item dose sum / printed D on E0001011 spans 0.37-1.59 (median 0.96), on E1906211 0.998-1.003.

- **Spec fix** (`t2-spec-fix` @ f1201b4), 21:56. Sub-lead check on a fresh /tmp worktree: `tools/get_ksc.sh compile` now builds `hawk1.py` and `hawk2.py`, and `build/` stays out of `git status`. Both v2 files and the v1 file parse fully and write back byte-identical; the v1 file is rejected by `hawk2`. pytest on the merge commit: 17 passed.
  - **Low-gain width in v2 is now 1.5 keV/um, status consistent** (no vendor output depends on it, so no oracle can confirm it). SPECT2's "1.0" labels are the channel index, not a width. Evidence for 1.5: the instrument's own Q table in both v2 files (matches ICRP-60 only for 1.5), SPECT2's "@ 1.5" header text, and the public ODZ-UJF HAWK_TEPC calibration scripts (cited in `docs/research/2/findings.md`). A gain-overlap fit on E1906211 leans slightly to 1.0 but has only 1 345 counts, so it does not decide. v1 stays at 1.0 (its own Q table). The B row above and `B.md` still say 1.0: superseded.
  - Stream G's spec findings are folded in (minute_header.unknown histogram, short items per minute, dose sum over complete minutes, BOD length check, text/EOD docs).
- **E** (`t2-oracle` @ 8eab23a), 21:58. Sub-lead check on a fresh /tmp worktree: pytest 43 passed; `cli golden` OK for all 3 files; `validation.coverage baseline -j 6` (34 s) and `grow -j 6` (75 s) reproduced the reported numbers exactly; `out/` + `.cache/` 3.3 MB. No disassembly in the diff (address ranges, instruction counts, branch meanings only).
  - **Level 5:** HWK2DAT 985/1078 instructions (91.4 %) from the corpus, 1078/1078 (100 %) with generated inputs, all 43 branches taken both ways. SPECT2 1210/1489 (81.3 %) from the corpus, 1477/1489 (99.2 %) with generated inputs, 55/56 branches both ways.
  - The uncovered SPECT2 branch (0x155a) is unreachable: SPECT2 stops with its usage text before it whenever the argument count is wrong.
  - Not explained by the spec: a spectrum record longer than 5446 B. HWK2DAT reads 5446 B and reports "Bad Record Type found"; SPECT2 silently drops that minute. The format allows up to 5449 B. Follow-up on `t2-spec-fix2`.
  - Oracle problems: a record of length 0 hangs both tools; some text-record lengths hang SPECT2 or both; some random mutations make SPECT2 halt in emu2, and the harness counts that as accept. These runs are excluded from the coverage numbers. Follow-up on `t2-oracle-fix`.

- **Spec fix 2** (`t2-spec-fix2` @ 99150a4), 22:03. Sub-lead check on a fresh /tmp worktree: both specs compile; all three files parse fully and write back byte-identical; pytest 40 passed, 3 skipped (no emu2-cov in that worktree); `pytest indep` 32 passed; diff touches only `spec/` and `indep/`, no new imports in `indep/`. The spec documents but does not reject spectrum records over 5446 B (largest in the corpus: 912 B).

- **C stage 1** (`t2-reader` @ cc6ef9c), 22:22. Sub-lead check on a fresh /tmp worktree: diff touches only `hawk/`, `tests/test_level1*` and `docs/status/C.md`. Level-1 tests 37 passed, including the regen test (ksc output byte-identical to the committed `hawk/_gen/`). Full suite 77 passed, 3 skipped (emu2-cov not in a fresh worktree); 80 passed on the merge commit. `hawk.parse` gives 11 894 / 442 / 10 689 records for E0001011 / E1906211 / D2103241 (same as G and B1) and raises `HawkFormatError` on a flipped byte and on a one-byte truncation.
  - Generated Python is committed (`hawk/_gen/`), so tests need no Java; the per-field table is in `docs/status/C.md`.
  - Follow-up commit 7b21d6e: `kaitaistruct==0.11` added to `pyproject.toml` (C's request), and `pytest` now also collects `indep/` (112 passed).
  - Not yet covered: the end-of-data and dose-equivalent records appear in no corpus file; C adds synthesised files in stage 3.

- **E oracle fix** (`t2-oracle-fix` @ 460cbc0), 22:25. Sub-lead check on a fresh /tmp worktree merged with `jakub-develop`: the diff touches only `validation/oracle.py`, `validation/coverage.py`, their tests, `docs/coverage.md` and `E.md`. pytest 128 passed (with emu2-cov); `cli golden` OK on all 3 files; no emu2 process left; /tmp 4 % used.
  - Every oracle run now has `outcome` = accept / reject / hang / abnormal, plus `fault`. emu2 "HALT instruction!", emu2 errors (such as an unimplemented opcode), signals and a non-zero exit without a reject message are abnormal. A run past its timeout or past 64 MiB of output is a hang, and the whole emu2 process group is killed (also on Ctrl-C).
  - Coverage numbers are unchanged after the reclassification (HWK2DAT 1078/1078, SPECT2 1477/1489). The rerun has 10 abnormal runs.
  - `cli golden` checking only `accepted` was fixed in the next merge (below).

- **E golden-check fix** (`t2-oracle-fix` @ a11c5ba), 22:32. Sub-lead check on a fresh /tmp worktree merged with `jakub-develop`: the diff touches only `validation/cli.py`, `tests/test_cli.py` and `E.md`. pytest 143 passed; `cli golden` OK, with the v1 file giving `reject` on all three runs (HWK2DAT, SPECT2 l, SPECT2 t); each `summary.json` entry has `outcome` and `fault`; no emu2 left over.
  - `cli golden` now fails if any run that should reject is a hang, abnormal or accept (and the reverse for files that should be accepted). `cli coverage` leaves hang and abnormal runs out of the coverage maps. Default `-j` is now 6.

- **C stage 2, level 2** (`t2-reader` @ eb49f3c), 22:36. Sub-lead check on a fresh /tmp worktree merged with `jakub-develop`: diff touches only `hawk/`, `tests/test_level2_golden.py` and `C.md`. `test_level2_golden.py` 13 passed (19 s); full suite 156 passed; no emu2 left over.
  - `hawk/render.py` computes the HWK2DAT text and SPECT2 output (formats l and t, any date window) from the parsed records; the normalisation rules are in its module docstring.
  - On E0001011 and E1906211 the computed HWK2DAT text is **byte-identical** to the tool's stdout, and every field `oracle_parse` extracts from SPECT2 matches: whole file in both formats, every minute alone (391 + 9 windows), and 8 edge windows (empty, reversed, before the first minute). Every oracle run must end with `outcome == "accept"`.
  - v1: no level-2 claim; both tools reject D2103241 as "not version 2" (tested).
  - Tool behaviour seen on small synthesised files (now in `C.md`): HWK2DAT ends a row at the next 5a, not at the 1a; an EOD record makes both tools print `[ EOD ]` and stop; SPECT2 skips minutes before the window and stops at the first one past its end; SPECT2 adds only the first 1a after each in-window 5a; "Power On" is printed once per BOD.
  - Spec gap: the tools read the BOD strings at fixed widths 8/7 and the 5a strings at 10/8/7; with shorter strings HWK2DAT prints stale memory. The spec does not state these widths. The writer refuses other widths unless `allow_invalid` is set. To fold into the spec.
  - Request (was E's file): `oracle_parse.parse_spect2` puts SPECT2's `[ EOD ]` line in `unparsed`; it should get an `eod` field like the HWK2DAT parser. Given to stream D, which needs it.

## Coordination
- The Windows checkout `C:\Users\jakub.strnad\source\personal\hackjakfjfi-2026` belongs to the iowin-stepan session (t16, branch `stepan-gsplat`). The sub-lead works only in the WSL clone and in the separate G clone; t16 was told so at 21:24.

## Blockers
- (none)
