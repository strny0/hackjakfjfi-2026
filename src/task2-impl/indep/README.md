# Independent HAWK v2 Reader (Stream G — Evidence Level 6)

Plain-Python, standard-library-only reader and canonical JSON Lines dumper for HAWK TEPC v2 binary data files, implemented directly from `spec/hawk2.ksy` and `spec/RE_NOTES.md` without using `kaitaistruct`, `kaitai-struct-compiler`, or the main reader in `hawk/`.

## Files

- `hawk2_indep.py` — Standalone v2 binary parser (`parse_bytes`, `parse_file`, `compute_long_record_checksum`, `Hawk2FormatError`). Consumes every byte to EOF, verifies all long-record 16-bit checksums, validates BOD length/version and exact payload/spectrum consumption, and raises `Hawk2FormatError` on malformed input.
- `dump.py` — Emits the canonical JSON Lines (`.jsonl`) representation, one JSON object per record in file order.
- `test_indep.py` — Pytest suite verifying corpus parsing, per-tag record counts, checksums, spectrum/minute counts, physical cross-checks, malformed-input rejection, and JSONL output.
- `STATUS.md` — Stream G status, verified numbers with reproduction commands, and spec ambiguities/contradictions observed against the corpus.

## Usage

Run from `src/task2-impl/`:

```powershell
# Dump to stdout
uv run python -m indep.dump ..\..\assignments\2\E1906211.222

# Dump to file under indep/out/ (gitignored)
uv run python -m indep.dump ..\..\assignments\2\E0001011.200 -o indep\out\E0001011.jsonl
uv run python -m indep.dump ..\..\assignments\2\E1906211.222 -o indep\out\E1906211.jsonl

# Run tests
uv run --with pytest pytest indep
```

`indep/dump.py` can also be invoked directly as a script (`uv run python indep/dump.py ...`).

## Canonical JSON Lines Format (for Level-6 Comparison with Stream C)

Stream C can produce an identical dump for line-by-line / object-by-object comparison by following this specification.

### Serialization Rules

- **Encoding**: UTF-8, ASCII-escaped (`ensure_ascii=True`).
- **Line endings**: Unix LF (`\n`), one JSON object per record in exact file order, terminated by `\n`.
- **Canonical JSON**: `json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True)` (sorted object keys, no extraneous whitespace).
- **Numbers**:
  - All unsigned integer fields (`u1`, `u2`, `u4`, counts, `offset`) are serialized as JSON integers in base 10.
  - Floating-point values are standard IEEE-754 binary64 numbers formatted by Python's `json.dumps`.

### Common Top-Level Fields (Every Record)

| Key | JSON Type | Spec Source (`hawk2.ksy`) | Notes |
|---|---|---|---|
| `offset` | integer | byte offset in file | 0-based byte offset of the record's `tag` byte |
| `tag` | integer | `record.tag` (`u1`) | Decimal byte value (e.g. `10` for `0x0a`) |
| `kind` | string | `enums.rec_type` name | Exact lower-case enum member name (`"bod"`, `"text"`, `"minute_header"`, `"row_text"`, `"gps_text"`, `"spectrum"`, `"dose_sample_a"`, `"dose_sample_b"`, `"doseq_sample_a"`, `"doseq_sample_b"`) |
| `is_short` | boolean | `record.instances.is_short` | `true` for tags `0xaa`, `0x9a`, `0x4a`, `0x3a`; `false` otherwise |

### Short-Item Records (`is_short: true`)

Applies to `dose_sample_a` (`170` / `0xaa`), `dose_sample_b` (`154` / `0x9a`), `doseq_sample_a` (`74` / `0x4a`), `doseq_sample_b` (`58` / `0x3a`).

| Key | JSON Type | Spec Source (`hawk2.ksy`) | Formula / Units |
|---|---|---|---|
| `raw` | integer | `short_item.raw` (`u2` LE) | 0..65535 |
| `decade` | integer | `short_item.instances.decade` | `raw >> 11` |
| `mantissa` | integer | `short_item.instances.mantissa` | `raw & 0x7ff` |
| `log10_dose_gy` | number | `short_item.instances.log10_dose_gy` | `decade + mantissa / 2048.0 - 15.0` (exact in IEEE-754 binary64) |
| `dose_gy` | number | `short_item.instances.log10_dose_gy.doc` | `10.0 ** log10_dose_gy` (Gy; note `4a`/`3a` units are unverified in the spec) |

Example line:
```json
{"decade":3,"dose_gy":7.258382382438645e-12,"is_short":true,"kind":"dose_sample_b","log10_dose_gy":-11.13916015625,"mantissa":1763,"offset":12244,"raw":7907,"tag":154}
```

### Long Records (`is_short: false`)

Applies to `bod` (`10` / `0x0a`), `text` (`234` / `0xea`), `minute_header` (`90` / `0x5a`), `row_text` (`107` / `0x6b`), `gps_text` (`106` / `0x6a`), `spectrum` (`26` / `0x1a`).

| Key | JSON Type | Spec Source (`hawk2.ksy`) | Notes |
|---|---|---|---|
| `run_id` | integer | `long_record.run_id` (`u1`) | Instrument run ID |
| `seq_no` | integer | `long_record.seq_no` (`u1`) | Long-record sequence number (mod 256) |
| `len` | integer | `long_record.len` (`u2` LE) | Whole record byte length including 7-byte header |
| `checksum` | integer | `long_record.checksum` (`u2` LE) | `(sum(record[:5]) + sum(record[7:])) & 0xffff` |
| `payload` | object | `long_record.payload` | Structure determined by `kind` (see below) |

### Payload Schemas

All `pstr` fields use the uniform object `{"len": <u1 int>, "value": <ASCII str>}` matching `pstr.len` and `pstr.value` in `hawk2.ksy`.

#### `bod` (`0x0a`)
- `time`: `pstr` (`"HH:MM:SS"`)
- `date`: `pstr` (`"DDMMMYY"`)
- `version`: integer (`u1`, always `2`)

Example line:
```json
{"checksum":978,"is_short":false,"kind":"bod","len":25,"offset":0,"payload":{"date":{"len":7,"value":"01JAN00"},"time":{"len":8,"value":"12:00:14"},"version":2},"run_id":104,"seq_no":0,"tag":10}
```

#### `text` (`0xea`), `row_text` (`0x6b`), `gps_text` (`0x6a`)
Payload is a single `pstr`:
- `len`: integer (`u1`)
- `value`: ASCII string

Example line:
```json
{"checksum":2047,"is_short":false,"kind":"row_text","len":39,"offset":12573,"payload":{"len":31,"value":"64, 62, 2.374, nG,  964.9, pG, "},"run_id":104,"seq_no":184,"tag":107}
```

#### `minute_header` (`0x5a`)
- `elapsed`: `pstr` (`"HHHH:MM:SS"`)
- `unknown`: integer (`u2` LE)
- `time`: `pstr` (`"HH:MM:SS"`)
- `date`: `pstr` (`"DDMMMYY"`)

Example line:
```json
{"checksum":1962,"is_short":false,"kind":"minute_header","len":37,"offset":12173,"payload":{"date":{"len":7,"value":"01JAN00"},"elapsed":{"len":10,"value":"0000:00:00"},"time":{"len":8,"value":"12:01:12"},"unknown":3270},"run_id":104,"seq_no":175,"tag":90}
```

#### `spectrum` (`0x1a`)
- `width_map`: array of 160 integers (`u2` LE, `spectrum.width_map`)
- `len_values`: integer (`u2` LE, `spectrum.len_values` = `len - 7 - 322`)
- `high_gain`: array of 256 integers — decoded `channel.instances.counts` for channel indices `0..255` (`is_high_gain == true`, `y_low_kev_um = index * 0.1`, `bin_width_kev_um = 0.1` keV/µm)
- `low_gain`: array of 1024 integers — decoded `channel.instances.counts` for channel indices `256..1279` (`is_high_gain == false`, `y_low_kev_um = (index - 256) * 1.0`, `bin_width_kev_um = 1.0` keV/µm)

### Notes on Per-Minute Values and Spec `instances`

- Per `spec/hawk2.ksy` and `spec/RE_NOTES.md` §2, per-minute summary fields (dose `D`, gamma dose, dose equivalent `H`, quality factor `Q`, counts, dead-time factor, HV, current, temperature, GPS) are stored by the instrument as ASCII text fragments inside `row_text` (`0x6b`) and `gps_text` (`0x6a`) records, and timestamps (`elapsed`, `time`, `date`) are stored as ASCII `pstr` fields in `minute_header` (`0x5a`). The spec defines no binary numeric `instances` for those fields, so they are emitted verbatim as decoded `pstr` values.
- The unit-converting `instances` defined in `hawk2.ksy` are:
  - `short_item`: `decade`, `mantissa`, `log10_dose_gy` (plus derived `dose_gy = 10.0 ** log10_dose_gy` in Gy), all emitted on every short-item record.
  - `channel`: `counts` (emitted via `high_gain[0..255]` and `low_gain[0..1023]`), `code` (deterministic function of `width_map`), and channel-index constants `is_high_gain`, `y_low_kev_um`, and `bin_width_kev_um` (constant across every spectrum record, not repeated 1280 times per record).
- For level-6 comparison between `indep/dump.py` and stream C:
  - All integer, boolean, string, and array fields — including `log10_dose_gy` (exact binary64) — should match **exact equality** (`==`) and produce **byte-identical** JSONL lines when formatted with the rules above.
  - If stream C computes `dose_gy` via `math.exp(math.log(10.0) * log10_dose_gy)` instead of `10.0 ** log10_dose_gy`, a 1-ULP difference (~`1e-16` relative) is possible on `dose_gy`; using `10.0 ** log10_dose_gy` in Python produces byte-for-byte identical output.
