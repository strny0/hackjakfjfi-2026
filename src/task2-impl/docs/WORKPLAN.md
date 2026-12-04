# Task 2 implementation: work plan

The rules are in `VALIDATION_RULES.md` and the scope in `PROJECT_CONTEXT.md`. This file assigns the work streams.

## Orchestration
- **Lead (framework, terminal `t11`)** reviews, verifies claims and gives go/no-go. It cannot receive `hc send` from iowin (ssh to framework.lan fails), so it pulls status itself with `hc read` / `hc wait`.
- **Sub-lead (`iowin/t14`, claude-iowin)** runs the workers as hc terminals on iowin, at most 4 at a time. It manages the worktrees, merges finished streams into `jakub-develop` and pushes to `origin`. It never pushes to `main` or `upstream`.
- **Status.** Each worker keeps `src/task2-impl/docs/status/<stream>.md` up to date in its own branch: done, in progress, blockers, and numbers with how they were checked. The sub-lead summarises all streams in `docs/status/SUMMARY.md` on `jakub-develop` after each merge.
- **Git.**
  - Use a WSL-native clone (`~/src/hackjakfjfi-2026`), not `/mnt/c`, because 9p is slow. Create one worktree per stream from `jakub-develop`.
  - Commits carry no attribution lines.
  - Never commit disassembly listings, decompiled code, the vendor EXEs or traces.

## Streams

| Stream | Branch | Starts | Owns |
|---|---|---|---|
| A: oracle harness and coverage | `t2-oracle` | now | `pyproject.toml`, `uv.lock`, `.gitignore`, `README.md`, `tools/build_emu2.sh`, `tools/emu2-cov.patch`, `validation/`, `tests/test_oracle*.py`, `tests/conftest.py` |
| B: v2 layout into Kaitai | `t2-spec` | now | `spec/hawk2.ksy`, `spec/RE_NOTES.md`, `tools/get_ksc.sh` |
| B1: v1 layout (bonus) | `t2-spec-v1` | when B publishes the framing | `spec/hawk1.ksy`, `spec/RE_NOTES_v1.md` |
| C: reader and writer, levels 1–3 | `t2-reader` | when A and B are merged | `hawk/`, `tests/test_level1..3*.py` |
| E: level 5 coverage | `t2-oracle` follow-up | after A | `validation/coverage*.py`, `docs/coverage.md` |
| G: independent reader (level 6) | `t2-indep` | after B | `indep/`. Use a different model (the `agy` template). It sees only `spec/`, never `hawk/`. |
| D: level 4 differential fuzzing | `t2-fuzz` | after C | `validation/fuzz*.py`, `docs/fuzz.md` |
| F: fuzzing the reader itself | `t2-reader` follow-up | after C | `tests/test_props*.py`, `fuzz/` |
| Report | lead | at the end | `docs/VALIDATION_REPORT.md` |

### A: oracle harness and coverage
- **`tools/build_emu2.sh`** builds emu2 at the pinned commit `9d8698d` into `.cache/emu2/emu2`, and applies `tools/emu2-cov.patch` to a second binary, `emu2-cov`. A draft of the script is already in the tree. `.cache/` and `out/` are gitignored.
- **Coverage patch.** The stock `EMU2_DEBUG=cpu` trace costs 276 s and 14 GB per run, which is unusable. Write a small patch (GPL, own file) that marks each executed linear address in a 1 MiB bitmap, plus taken and not-taken bitmaps for conditional jumps, and dumps them at exit to the path in `EMU2_COV`. Target: below 3× the plain run time.
- **`validation/oracle.py`**: `run(tool, input_path, args=(), *, coverage=False, timeout=20) -> OracleResult`, plus `run_many(..., workers=N)`.
  - `OracleResult` has stdout (CP437 decoded, CRLF normalised), stderr, returncode, timed_out, duration, accepted, and coverage.
  - Each run uses a fresh temp dir holding the EXE and an 8.3 copy of the input, with stdin from `/dev/null`.
  - The emu2 path comes from the env var `EMU2`. Do the tools care about the input file's name?
  - `accepted` comes from the known reject strings (`This file is not version 2.0 data format`, `File is not version 2 Data Format`, and any others found with `strings`).
  - Helpers: SPECT2 over the whole file (`l` and `t`), and per record (start == end).
- **`validation/oracle_parse.py`** parses HWK2DAT and SPECT2 output into structured data, keeping both the raw strings and the parsed values with units. Unknown lines go to an `unparsed` list. The docstring defines the normalisation that level 2 uses.
- **`validation/cli.py`**:
  - `oracle <file>` writes JSON to `out/oracle/<stem>/`.
  - `golden` regenerates `out/golden/` for the 3 corpus files and checks it against the known hash: `E0001011.200` → HWK2DAT stdout is 105 630 B, sha256 `a0098950…48f9`.
  - `coverage <files...>`.
- **Tests** skip cleanly without emu2. They check:
  - determinism;
  - that both v2 files are accepted and v1 is rejected;
  - 390 and 8 records;
  - `total_cpm == Σhi == Σlo` and `gamma_cpm == Σhi[0:100]` for every per-minute record;
  - that truncated and random input does not hang;
  - that coverage is non-empty.

### B: v2 layout into Kaitai
Work it out from three sources:
- the oracle's per-record values, compared with the bytes;
- controlled mutations run through the oracle;
- reading **only the record-parsing routines** of the EXEs (EU Software Directive Art. 6; listings stay outside the repo).

What is known so far:
- The framing is `[sync][id][seq u8][len u16 LE][payload]`, where `len` counts the whole record including the 5-byte header.
- It walks cleanly for 178 records, up to byte 29054 of `E0001011.200` (zeros follow), and for 177 records, up to byte 12244 of `E1906211.222`.
- Sync bytes seen: `0a` (1×), `5a` (1×), `9a` (1×, a 16 810 B record in `E0001011`), and `ea` (most, 10–40 B).

What happens after the break is unknown. Candidates are spectrum blocks and sector alignment.

Deliverables:
- **`spec/hawk2.ksy`** covers every byte of both v2 files. Every field carries `-status` (unverified | consistent | oracle-confirmed | unresolved) and `-evidence`. `instances` convert values to physical units. Look for Turbo Pascal 6-byte `Real`.
- Push an early version once the framing and the record-type table are stable, so C and G can start.
- **`spec/RE_NOTES.md`** holds the per-field evidence table, the oracle's validity checks, the experiments run, and any bytes not yet explained.
- **`tools/get_ksc.sh`** fetches kaitai-struct-compiler 0.11. Compile with `-t python --read-write`.
- Settle, if the evidence allows:
  - the low-gain bin width (1.0 or 1.5 keV/µm);
  - whether records store D directly or the tool computes it (`E0001011` misses by 11 %).

## Compute
- iowin has a Ryzen 7800X3D (16 threads); WSL gets 30 GB of RAM, and its /tmp is a 16 GB tmpfs.
- The oracle runs 1.76 times per second alone and 17.9 per second at N=16. Use N=14, which leaves headroom for the agents.
- Level 4 target: 20 000 inputs, about 20 minutes, or 2 hours, whichever is reached first.

## Disk budget (the user asked to keep disk usage low)
- **Per-run scratch goes in RAM**, under `/tmp` (16 GB tmpfs) or `/dev/shm`: `tempfile.TemporaryDirectory(dir=os.environ.get("HAWK_TMP", "/tmp"))`. Delete it as soon as the run's result is parsed. One oracle run needs under 1 MB.
- **Never write a full emu2 `EMU2_DEBUG=cpu` trace to disk.** It is 14 GB per run. Coverage comes only from the `emu2-cov` bitmaps, about 3 MiB per run, merged in memory. Keep only the merged result.
- **Fuzzing stores recipes, not files.** A mutated input is regenerated from (seed file, RNG seed, mutation list). Keep files on disk only for disagreements, after minimising them. Keep the per-input results as one compact JSONL or Parquet file.
- **Hard cap: `out/` and `.cache/` together stay under 5 GB.** Check with `du -sh` after each long run, and report the size in the status file.
- When tmpfs is more than 80 % full, workers lower their parallelism instead of spilling to disk.
