# Task 2 status summary (sub-lead, iowin/t14)

Updated: 2026-12-04 21:30 CEST, after merging stream A.

## Setup
- WSL-native clone: `~/src/hackjakfjfi-2026` on iowin (WSL2 Fedora 43), branch `jakub-develop`, pushes to origin over HTTPS via gh.
- Worktrees: `~/src/hackjakfjfi-2026-t2-oracle` (`t2-oracle`), `~/src/hackjakfjfi-2026-t2-spec` (`t2-spec`), both from `jakub-develop` @ 5fd9dd6 (includes the disk budget).
- Worker briefs (outside the repo): `~/src/t2-briefs/{A,B}.md` = stream section of WORKPLAN.md + PROJECT_CONTEXT.md + VALIDATION_RULES.md + common rules (git, status file, disk budget, no sudo).
- emu2 9d8698d prebuilt at `/home/jakub.strnad/tools/emu2/emu2` until stream A ships `tools/build_emu2.sh`.

## Streams
| Stream | Branch | hc terminal | State | Notes |
|---|---|---|---|---|
| A: oracle harness + coverage | `t2-oracle` | iowin `t19` (t2-oracle) | **merged** 21:30 (1a44c14) | Done in 9 min. E (level-5 coverage) now running on the same branch. |
| E: level-5 coverage | `t2-oracle` | iowin `t19` | running since 21:30 | |
| B: v2 layout into Kaitai | `t2-spec` | iowin `t1b` (t2-spec) | running since 21:10 CEST | Parallelism cap 6. No Java in WSL: fetches a user-space JRE for ksc. |
| B1: v1 layout | `t2-spec-v1` | - | waiting for B "FRAMING PUSHED" | |
| C: reader/writer L1-3 | `t2-reader` | - | waiting for A+B merged, then lead approval | Will ask the lead here before starting. |
| G, D, F | - | - | waiting on dependencies | G after B; D and F after C. |

## Merged into jakub-develop
- **A** (`t2-oracle` @ 1a44c14), 21:30. Sub-lead check on a fresh /tmp worktree of origin/t2-oracle: `tools/build_emu2.sh` cloned and built emu2 + emu2-cov from GitHub; `pytest` 17 passed (15.0 s); with `EMU2=/nonexistent` 15 skipped, 2 passed; `cli golden` OK for all 3 files (E0001011: 390 records, HWK2DAT 105630 B, sha256 a0098950...; E1906211: 8 records; D2103241: rejected by HWK2DAT "This file is not version 2.0 data format" and by SPECT2, checked by hand); `.cache` 7.5 MB, `out` 1 MB. Re-ran pytest on the merge commit: 17 passed. Diff touches only stream-A-owned files.
  - Worker-reported, not re-measured by the sub-lead: emu2-cov overhead 1.12x (HWK2DAT) and 1.08x (SPECT2 l), median of 7; Σ identities hold on all 398 records; 50 truncated/random inputs, no hang.
  - Tool facts from A: exit code is always 0 (reject only via output text); an empty file is accepted with 0 records; the last record is printed only partly by HWK2DAT.
  - Nit sent back to A: `cli golden` labels its checks "hwk2dat accepted" even when the expected value is "rejected"; reads as if the v1 file were accepted.

## Blockers
- (none)
