# HAWK TEPC binary format (Task 2): spec, reader and validation

Scope and rules: `docs/PROJECT_CONTEXT.md`, `docs/VALIDATION_RULES.md`, `docs/WORKPLAN.md`.

## Setup
```sh
uv sync
tools/build_emu2.sh          # emu2 9d8698d -> .cache/emu2/emu2, patched -> .cache/emu2/emu2-cov
uv run pytest -q             # oracle tests skip cleanly without emu2
```
Environment: `EMU2` / `EMU2_COV_BIN` override the emulator paths, `HAWK_ASSIGN` the folder with the
vendor EXEs and corpus (default `../../assignments/2`), `HAWK_TMP` the per-run scratch dir (default `/tmp`).

## Oracle harness (`validation/`)
The vendor DOS tools are used only by the test suite, as an oracle; the decoder never calls them.
```python
from validation import oracle, oracle_parse
r = oracle.run("hwk2dat", oracle.corpus("E0001011.200"))          # OracleResult
h = oracle_parse.parse_hwk2dat(r)                                 # records, texts, ...
rs = oracle.run_many([oracle.Job("hwk2dat", b"...", name="X.200")], workers=8)
oracle.spect2_whole(path, "l"); oracle.spect2_record(path, "01JAN00", "12:05")
oracle.run("hwk2dat", path, coverage=True).coverage               # bit-packed address maps
```
```sh
uv run python -m validation.cli oracle <file>      # -> out/oracle/<stem>/
uv run python -m validation.cli golden             # -> out/golden/, checks the known hash
uv run python -m validation.cli coverage <files>   # -> out/coverage/ (merged maps + summary.json)
```

`tools/emu2-cov.patch` (GPL-2.0, as emu2) adds `src/cov.c`: with `EMU2_COV=<file>` emu2 marks every
executed instruction address and the taken / not-taken side of every conditional jump in 1 MiB byte
maps and writes them at exit (format in `validation/oracle.py`). Overhead about 1.1x; never use
`EMU2_DEBUG=cpu` (14 GB per run).
