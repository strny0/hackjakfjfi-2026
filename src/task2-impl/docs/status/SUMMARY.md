# Task 2 status summary (sub-lead, iowin/t14)

Updated: 2026-12-04, after workers A and B started.

## Setup
- WSL-native clone: `~/src/hackjakfjfi-2026` on iowin (WSL2 Fedora 43), branch `jakub-develop`, pushes to origin over HTTPS via gh.
- Worktrees: `~/src/hackjakfjfi-2026-t2-oracle` (`t2-oracle`), `~/src/hackjakfjfi-2026-t2-spec` (`t2-spec`), both from `jakub-develop` @ 5fd9dd6 (includes the disk budget).
- Worker briefs (outside the repo): `~/src/t2-briefs/{A,B}.md` = stream section of WORKPLAN.md + PROJECT_CONTEXT.md + VALIDATION_RULES.md + common rules (git, status file, disk budget, no sudo).
- emu2 9d8698d prebuilt at `/home/jakub.strnad/tools/emu2/emu2` until stream A ships `tools/build_emu2.sh`.

## Streams
| Stream | Branch | hc terminal | State | Notes |
|---|---|---|---|---|
| A: oracle harness + coverage | `t2-oracle` | iowin `t19` (t2-oracle) | running since 21:10 CEST | Parallelism cap 8 while B runs. E follows on the same branch after sub-lead go. |
| B: v2 layout into Kaitai | `t2-spec` | iowin `t1b` (t2-spec) | running since 21:10 CEST | Parallelism cap 6. No Java in WSL: fetches a user-space JRE for ksc. |
| B1: v1 layout | `t2-spec-v1` | - | waiting for B "FRAMING PUSHED" | |
| C: reader/writer L1-3 | `t2-reader` | - | waiting for A+B merged, then lead approval | Will ask the lead here before starting. |
| E, G, D, F | - | - | waiting on dependencies | |

## Merged into jakub-develop
- (none yet)

## Blockers
- (none)
