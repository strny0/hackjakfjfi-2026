# Task 2 status summary (sub-lead, iowin/t14)

Updated: 2026-12-04 21:32 CEST, after merging A and B; B1 and E running; G waiting for Gemini quota.

## Setup
- WSL-native clone: `~/src/hackjakfjfi-2026` on iowin (WSL2 Fedora 43), branch `jakub-develop`, pushes to origin over HTTPS via gh.
- Worktrees: `~/src/hackjakfjfi-2026-t2-oracle` (`t2-oracle`), `~/src/hackjakfjfi-2026-t2-spec` (`t2-spec`), both from `jakub-develop` @ 5fd9dd6 (includes the disk budget).
- Worker briefs (outside the repo): `~/src/t2-briefs/{A,B}.md` = stream section of WORKPLAN.md + PROJECT_CONTEXT.md + VALIDATION_RULES.md + common rules (git, status file, disk budget, no sudo).
- emu2 9d8698d prebuilt at `/home/jakub.strnad/tools/emu2/emu2` until stream A ships `tools/build_emu2.sh`.

## Streams
| Stream | Branch | hc terminal | State | Notes |
|---|---|---|---|---|
| A: oracle harness + coverage | `t2-oracle` | (ended) | **merged** 21:20 (1a44c14) | |
| E: level-5 coverage | `t2-oracle` | iowin `t1c` (t2-cov) | running since 21:22 | Fresh session; brief `~/src/t2-briefs/E.md`. |
| B: v2 layout into Kaitai | `t2-spec` | (ended) | **merged** 21:27 (9a36db5) | Framing corrected: 7-byte long-record header with checksum; there is no break at byte 29054. |
| B1: v1 layout (bonus) | `t2-spec-v1` | iowin `t1d` (t2-spec-v1) | running since 21:27 | Worktree `~/src/hackjakfjfi-2026-t2-spec-v1`. No direct oracle for v1. |
| C: reader/writer L1-3 | `t2-reader` | - | **A and B merged: waiting for the lead's go** | Lead: say GO C on t14's screen or edit this line. |
| G: independent reader (L6) | `t2-indep` | iowin, agy Gemini 4 Neon | starts after the quota resets (~21:37) | Windows clone `C:\Users\jakub.strnad\source\personal\hackjakfjfi-2026-t2-indep`, sparse checkout hiding `hawk/`, `validation/`, `tests/`, status files and research notes. agy prompts for every command even in auto mode; the user approved `--dangerously-skip-permissions`. Gemini 5-h quota was 98 % used at 21:29. Status file `indep/STATUS.md`. |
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

## Coordination
- The Windows checkout `C:\Users\jakub.strnad\source\personal\hackjakfjfi-2026` belongs to the iowin-stepan session (t16, branch `stepan-gsplat`). The sub-lead works only in the WSL clone and in the separate G clone; t16 was told so at 21:24.

## Blockers
- (none)
