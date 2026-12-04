# HAWK binary format: validation project context

This document sets the scope for reverse-engineering and validating the HAWK TEPC binary data format (Task 2, subtask 5 and bonus). The validation rules we follow are in `VALIDATION_RULES.md` (evidence levels 1–6).

## Format and versions in scope
- **HawkData v2** ("Version 2.0 Data File"): `E0001011.200` (firmware `Hawk2 2.11 15Aug05`, 390 one-minute ground records, 01JAN00) and `E1906211.222` (same firmware, 8 calibration records, ~470 000 cpm, 21JUN19). The first byte is a sync byte `0a`. The second byte is a per-file id (`68`, `81`) that equals the HWK2DAT "RunId".
- **HawkData v1**: `D2103241.243` (`hawk004.ini`, `hawk.tab`, starts `ea 66`). The vendor tools refuse it, so v1 can reach evidence level 1 only.

## Reference implementations (oracles)
- `assignments/2/HWK2DAT.EXE` (33 kB, "Program HawkData Version 2.0 01Jul03") dumps every record as text.
- `assignments/2/SPECT2.EXE` (18 kB) accumulates spectra. Usage: `spect2 <l|t> <ddmmmyy> <hh:mm> <ddmmmyy> <hh:mm> <file>`. `l` gives a 256 + 1024 count list; `t` gives a table.
- Both are 16-bit MS-DOS executables, probably Turbo Pascal (unverified).

## How the oracle runs
- [emu2](https://github.com/dmsc/emu2) pinned at commit `9d8698d` is built from source with `make`. No root is needed.
- Each run copies the EXE and the input into a fresh temp dir, which is the cwd (mapped to `C:`). stdout is captured; each run takes under 1 s.
- `EMU2_DEBUG=cpu` writes an instruction trace that we use for code coverage.
- Prior harness, to be superseded: `examples/prototype/t2_vendor_tools.py`. Prior outputs: `examples/prototype/out/t2_vendor/` (gitignored).

## Current spec and reader under test
- Only the framing is known: `[sync 0a][id][seq u8][len u16 LE][payload]`. It holds for the first 177 text/log records of `E0001011.200`. After that the framing changes (spectrum records?).
- The record contents the oracle prints are known (time, HV, current, temperature, GPS, cpm, gamma cpm, D, gamma D, H, Q̄, dead-time factor, mPeak fields, 256 + 1024 channel spectra). Their byte encoding is not.
- Exact identities from oracle output: `total_cpm = Σ hi = Σ lo` and `gamma_cpm = Σ hi[0:100]`.
- Notes: `docs/research/2/findings.md` and `docs/research/2/validation.md`.

## Samples and held-out set
- Corpus: the three files above, from `assignments/2/`. Do not copy them into this tree; reference them by path.
- **No real held-out file** (team decision, 2026-12-04). Only two oracle-readable files exist, and both are used to derive the layout. Validation therefore leans on writer round-trips (level 3) and differential fuzzing (level 4). The report must say plainly that no held-out set existed.
- More files may come from the mentors (to be requested on Discord). If any arrive, keep them held out.

## Known unresolved items
- The low-gain MCA bin width: SPECT2 prints both 1.0 and 1.5 keV/µm.
- The vendor's dose formula: a recomputation from the spectra matches within 0.2 % on `E1906211` but only 11 % on `E0001011`. The record probably stores its own dose (unverified).
- The whole v1 layout.

## Legal and rule constraints (team decision, 2026-12-04)
- **Disassembly is allowed only for the record-parsing routines** of HWK2DAT/SPECT2, for interoperability (EU Software Directive 2009/24/EC Art. 6).
- **Never commit disassembly listings or decompiled code.** Keep them in a scratch directory outside the repo. Only the derived spec, tests and notes on *what* the format is go into the repo.
- **The decoder must never call or embed the vendor EXEs.** Subtask 5 says "without the manufacturer's tools". The EXEs are used only by the test suite as an oracle.
- Open question for the mentor: whether using the EXEs as a test oracle and for parse-code reading is acceptable for subtask 5.
