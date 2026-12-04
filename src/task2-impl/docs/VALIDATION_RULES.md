# Validation rules for the reverse-engineered HAWK format

Adopted by the team on 2026-12-04. The project-specific values are in `PROJECT_CONTEXT.md`.

## Principles
1. Correctness cannot be proven without the vendor spec. Build independent lines of evidence, and report which ones each claim rests on.
2. The original program is the oracle. Agreement with it outranks internal plausibility.
3. Every spec statement is a hypothesis until a test covers it. Each field has a status: `unverified`, `consistent`, `oracle-confirmed` or `unresolved`.
4. Keep a held-out sample set for final validation only. For this project there is none; see `PROJECT_CONTEXT.md`.

## Deliverables
- **A. Oracle harness.** Feeds one input file to each reference program under emu2, captures the output and exit state, and runs unattended and repeatably.
- **B. Executable spec.** A declarative, machine-readable format description (Kaitai Struct `.ksy`) from which the reader is generated.
- **C. Reader and writer.** The writer can produce every record type and field the spec defines, including edge values.
- **D. Test suite** covering evidence levels 1–5.
- **E. Validation report.** A per-field status table, the coverage achieved, open discrepancies, and the evidence still missing.

## Evidence levels
Implement them in order and report results per level.
1. **Internal consistency.** Checksums, lengths, sequence counters and redundant totals agree on every file, and no bytes are left unparsed.
2. **Golden output.** Reader output equals oracle output for the same input, after a documented normalisation.
3. **Writer round-trip.** The oracle accepts synthesised files and returns the values written, and `parse(write(x)) == x`.
4. **Differential fuzzing.** Structure-aware mutation that re-fixes checksums and lengths. Compare the accept/reject decisions and the outputs of reader and oracle, and triage and minimise every disagreement.
5. **Code-level agreement.** Measure which oracle code the corpus executes, and add inputs until every reachable branch of the parse routines is exercised and explained by the spec, or list the branches left unexplained.
6. **Independent re-implementation (optional).** A second reader written from the spec alone agrees with the first on the corpus.

## The reader itself
Coverage-guided and property-based fuzzing must show:
- no crashes and no hangs;
- bounded memory;
- clean errors on malformed input.

## Acceptance criteria
- Levels 1–3 pass on 100 % of the corpus.
- Level 4 runs for at least 20 000 inputs or 2 hours, with zero untriaged disagreements.
- Level 5 reports coverage of the oracle's parse routines, and lists every uncovered or unexplained branch.
- Every field in the spec has a status and at least one test reference.
- Unresolved items are stated plainly. Nothing is called confirmed on level-1 evidence alone.

## Reporting
- Keep apart what was observed, what was inferred, and what was not tested.
- Report every disagreement with the oracle, even when the reader seems right. State whether the goal is to match the oracle's behaviour or the physical meaning.
