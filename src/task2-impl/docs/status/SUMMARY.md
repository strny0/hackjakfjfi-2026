# Task 2 status summary (sub-lead, iowin/t14)

Updated: 2026-12-04 21:52 CEST, after merging G; E running; B1 worker on spec fixes; C awaits the lead's go.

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
| B1: v1 layout (bonus) | `t2-spec-v1` | iowin `t1d` | **merged** 21:40 (9dce970); now on `t2-spec-fix` | Fixing `hawk2.ksy`: low-gain bin width, `minute_header.unknown` description (from G), `get_ksc.sh` compiles hawk1, gitignore `build/`. |
| C: reader/writer L1-3 | `t2-reader` | - | **A and B merged: waiting for the lead's go** | Lead: say GO C on t14's screen or edit this line. |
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

## Coordination
- The Windows checkout `C:\Users\jakub.strnad\source\personal\hackjakfjfi-2026` belongs to the iowin-stepan session (t16, branch `stepan-gsplat`). The sub-lead works only in the WSL clone and in the separate G clone; t16 was told so at 21:24.

## Blockers
- (none)
