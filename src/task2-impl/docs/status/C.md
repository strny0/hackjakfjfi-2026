# Stream C status (reader and writer, evidence levels 1-3, level 6)

Branch `t2-reader`. Updated 2026-12-04.

## Done
- **Stage 1: reader + level 1** (ready for merge).
  - `hawk/_gen/hawk{1,2}.py`: ksc 0.11 `-t python --read-write` output of `spec/hawk{1,2}.ksy`.
  - `hawk/model.py`: typed immutable values (`File`, `ShortItem`, `LongRecord`, payloads `Bod`, `Text`,
    `MinuteHeader`, `Spectrum`, `Raw`), grouping by minute.
  - `hawk/reader.py`: `parse(bytes|path) -> File`, `read(...) -> ParseResult(file, problems)`,
    `detect_version`. Strict by default: rejects bad checksums, payload bytes left unparsed inside `len`,
    `len_values` != value bytes, tags outside `rec_type`, BOD count/position, EOF inside a record.
    `strict=False` keeps the file and lists the problems; such files still write back byte for byte.
  - `hawk/checks.py`: `consistency(file, data) -> Report`, 23 named checks (list in the field table).
  - `hawk/writer.py`: hand-written serialiser and `FileBuilder` (lengths, checksums, seq, `len_values`
    recomputed; 5446 B spectrum limit unless `allow_invalid=True`). Used for write-back now; level-3 tests
    follow in stage 3.
  - `tests/test_level1_consistency.py`: all checks pass on all 3 corpus files with expected counts
    (E0001011 11 894 records / 390 spectra; E1906211 442 / 8; D2103241 10 689 / 389); byte-identical
    write-back by `hawk.writer` and by Kaitai `_write`; minimal width codes; Σ short-item dose / Σ D;
    strict-mode rejections. `tests/test_level1_regen.py`: generated code equals fresh ksc output.
  - Run: `uv run --with kaitaistruct==0.11 pytest -q tests/test_level1_*.py` → 34 passed in 12 s.
    Without kaitaistruct the level-1 file is skipped.

## In progress
- Stage 2: `hawk/render.py` (HWK2DAT rows, SPECT2 spectra) and level 2 against `validation/oracle_parse.py`.

## Decisions
- **Generated code is committed** (`hawk/_gen/`). Reason: the reader then needs only the 3 kB pure-Python
  `kaitaistruct` runtime, not Java + ksc (~150 MB), on every machine and in CI. Drift from the spec is caught
  by `tests/test_level1_regen.py`, which recompiles with `tools/get_ksc.sh compile` and compares bytes;
  it is skipped when ksc/JRE are not in `~/.cache/hawk-ksc`. Regenerate with
  `tools/get_ksc.sh compile hawk/_gen` after any `.ksy` change.
- **Writer is not Kaitai `_write`**, so that `parse(write(x)) == x` compares two implementations. Kaitai's
  `_write` is still checked for byte-identical write-back of the corpus (level 1).
- **Known divergences from the vendor tools** (for D): the strict reader rejects unknown tags, non-ASCII
  text, checksum mismatches and wrong `len_values`; HWK2DAT checks none of these.

## Requests (files I do not own)
- `pyproject.toml`: add `kaitaistruct==0.11` to the dependencies (the runtime of the generated reader). Until
  then tests run with `uv run --with kaitaistruct==0.11 ...` and skip without it.

## Spec issues
- None found so far.

## Per-field table
Field paths and statuses are copied from the `-status` keys of `spec/hawk2.ksy` / `spec/hawk1.ksy`
(v2 / v1 where they differ). L1 = `tests/test_level1_consistency.py` (test name or `consistency` check
name). Level 2/3/6 references are added as those stages land.

| Field | Status v2 / v1 | Test references |
|---|---|---|
| hawk2.records / hawk1.records | oracle-confirmed / consistent | L1 `test_counts`, `test_no_unparsed_bytes`, check `tiles_file` |
| record.tag (enum rec_type) | oracle-confirmed / consistent | L1 `test_counts`, `test_unknown_tag_rejected`, check `format` |
| record.body | oracle-confirmed / consistent | L1 `test_write_back_identical`, `test_kaitai_write_back_identical` |
| record.is_short | oracle-confirmed / consistent | L1 `test_counts` (short/long split), check `tiles_file` |
| short_item.raw | consistent | L1 `test_write_back_identical`, check `short_items_per_minute` |
| short_item.decade, mantissa, log10_dose_gy | consistent | L1 `test_short_item_dose_sum` |
| long_record.run_id | consistent | L1 check `run_id_eq_bod` |
| long_record.seq_no | consistent | L1 checks `seq_plus_1`, `bod_seq_0` |
| long_record.len | oracle-confirmed / consistent | L1 checks `len_matches_payload`, `tiles_file`; `test_truncated_raises` |
| long_record.checksum | consistent | L1 check `checksum`; `test_strict_rejects_bad_checksum` |
| long_record.payload | oracle-confirmed / consistent | L1 `test_no_unparsed_bytes`, `test_extra_payload_bytes_flagged`, check `pstr_fills_payload` |
| bod.time, bod.date | oracle-confirmed / consistent | L1 `test_write_back_identical` (rendered values: level 2) |
| bod.version (v2), bod.has_version_byte (v1) | oracle-confirmed / consistent | L1 checks `bod_len`, `bod_version_2`; `test_version_detected`, `test_v1_rejected_as_v2` |
| minute_header.elapsed, time, date | oracle-confirmed / consistent | L1 check `minute_header_len_37`, `test_write_back_identical` (rendered values: level 2) |
| minute_header.unknown | unresolved | L1 `test_write_back_identical` (value carried, meaning unknown) |
| spectrum.width_map | oracle-confirmed / consistent | L1 `test_width_map_bit_order`, `test_spectrum_codes_minimal` |
| spectrum.len_values | consistent | L1 check `spectrum_len_values` |
| spectrum.channels | oracle-confirmed / consistent | L1 check `spectrum_within_tool_limit`, `test_kaitai_write_back_identical` |
| channel.value, channel.counts | oracle-confirmed / consistent | L1 checks `spectrum_hi_sum_eq_lo_sum`, `total_cpm_eq_sum_hi`, `total_cpm_eq_sum_lo`, `gamma_cpm_eq_sum_hi_0_100` |
| channel.code | oracle-confirmed / consistent | L1 `test_width_map_bit_order`, check `spectrum_code0_is_zero` |
| channel.is_high_gain | oracle-confirmed / consistent | L1 `test_channel_geometry`, check `gamma_cpm_eq_sum_hi_0_100` |
| channel.y_low_kev_um, bin_width_kev_um | consistent | L1 `test_channel_geometry` (expression only; no file field or oracle output depends on it) |
| pstr.len | consistent | L1 check `pstr_fills_payload` |
| pstr.value | oracle-confirmed / consistent | L1 `test_write_back_identical` (rendered values: level 2) |
| eod (no layout in spec; absent from corpus) | unverified (RE_NOTES §2) | none yet (stage 3: synthesised EOD through the oracle) |
| doseq_sample_a/b (4a, 3a; absent from corpus) | unverified (RE_NOTES §2) | none yet (stage 3: synthesised items) |
