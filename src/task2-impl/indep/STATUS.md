# Stream G Status (Evidence Level 6: Independent Reader)

- **Branch**: `t2-indep`
- **Owner directory**: `src/task2-impl/indep/`
- **Independence**: Written strictly from `spec/hawk2.ksy` and `spec/RE_NOTES.md` using Python standard library only. Never read `src/task2-impl/hawk/`, `validation/`, `tests/`, or any other branch; never installed or used `kaitaistruct` or `kaitai-struct-compiler`.

## Done

- `indep/hawk2_indep.py` — Standalone plain-Python (stdlib only) HAWK TEPC v2 reader. Parses to EOF, verifies every long-record 16-bit checksum, checks BOD length (`25`) and version (`2`), enforces exact payload/spectrum consumption, and raises `Hawk2FormatError` with byte offset on malformed input.
- `indep/__init__.py` — Package exports.
- `indep/dump.py` — Canonical JSON Lines dumper emitting one sorted-key, ASCII-safe, LF-terminated JSON object per record in file order, with all spec field names, `short_item` `instances` (`decade`, `mantissa`, `log10_dose_gy`, plus `dose_gy`), and `spectrum` `width_map` (160), `len_values`, `high_gain` (256), and `low_gain` (1024) arrays.
- `indep/README.md` — Usage instructions and complete canonical JSONL format specification for level-6 comparison with Stream C.
- `indep/test_indep.py` — 32 pytest test cases covering EOF parsing, per-tag record counts, checksums, `run_id`, `seq_no`, spectrum count vs. complete minutes, physical count/dose cross-checks, v1 rejection, synthetic edge cases (all 4 short tags, all 4 spectrum width codes), 16 malformed-input error cases, and canonical JSONL dump validation.
- `indep/.gitignore` — Ignores `out/`, `__pycache__/`, `*.pyc`, `.pytest_cache/`.

## In Progress

- None (ready for merge and level-6 comparison with Stream C).

## Blockers

- None.

## Verified Numbers & How Each Was Checked

### Test Suite

Command (from `src/task2-impl/`):
```powershell
uv run --with pytest pytest indep -v
```
Result: **32 passed in 0.71s** (CPython 3.14.4, pytest 9.2.0).

### Corpus Parsing, Framing, and Record Counts

Checked by `indep/test_indep.py` (`test_corpus_parses_to_eof_and_contiguous_offsets`, `test_corpus_record_counts_per_tag`, `test_corpus_checksums_run_id_seq_and_bod`, `test_spectrum_count_equals_complete_minutes`):

| Metric | `E0001011.200` | `E1906211.222` |
|---|---|---|
| File size (bytes) | 370,173 | 24,390 |
| Bytes unparsed at EOF | 0 | 0 |
| Total records | 11,894 | 442 |
| Long records | 6,032 | 310 |
| Short items | 5,862 | 132 |
| Bad long-record checksums | 0 / 6,032 | 0 / 310 |
| `run_id` (constant across all long records) | `0x68` (104) | `0x81` (129) |
| `seq_no` breaks from `0,1,2,... mod 256` | 0 | 0 |
| BOD `len` / `version` / `time` / `date` | 25 / 2 / `12:00:14` / `01JAN00` | 25 / 2 / `12:22:46` / `21JUN19` |
| `0x0a` `bod` | 1 | 1 |
| `0xea` `text` | 1,738 | 218 |
| `0x5a` `minute_header` (all 37 B) | 391 | 9 |
| `0x6b` `row_text` | 3,121 | 65 |
| `0x6a` `gps_text` | 391 | 9 |
| `0x1a` `spectrum` | 390 | 8 |
| `0xaa` `dose_sample_a` | 2,919 | 63 |
| `0x9a` `dose_sample_b` | 2,943 | 69 |
| `0x4a` `doseq_sample_a` | 0 | 0 |
| `0x3a` `doseq_sample_b` | 0 | 0 |
| `0xff` `eod` | 0 | 0 |
| Complete minutes (15 short items + 1 `spectrum`) | 390 | 8 |
| Trailing incomplete minute (12 short items, 0 `spectrum`) | 1 | 1 |

### Spectrum & Dose Cross-Checks

Checked by `indep/test_indep.py` (`test_spectrum_and_row_text_physical_identities`) and direct Python inspection against `indep/hawk2_indep.py`:

| Check | `E0001011.200` | `E1906211.222` |
|---|---|---|
| `sum(high_gain) == sum(low_gain)` | 390 / 390 | 8 / 8 |
| `sum(high_gain) == row_text #Cnts` | 390 / 390 | 8 / 8 |
| `sum(high_gain[:100]) == row_text #GammaCnts` | 390 / 390 | 8 / 8 |
| Spectrum width code 0 count (min..max) | 484,307 (0..0) | 7,768 (0..0) |
| Spectrum width code 1 count (min..max) | 14,553 (1..253) | 454 (1..255) |
| Spectrum width code 2 count (min..max) | 340 (257..49,940) | 1,999 (256..58,213) |
| Spectrum width code 3 count (min..max) | 0 | 19 (69,679..219,067) |
| Per-minute `Σ short_item.dose_gy / row_text D` (min / median / max) | 0.3658 / 0.9575 / 1.5934 | 0.9984 / 1.0012 / 1.0028 |
| Complete-minutes `Σ short_item.dose_gy` vs. `Σ row_text D` | `4.607518e-6` / `4.564440e-6` Gy (1.0094) | `3.890260e-4` / `3.888300e-4` Gy (1.0005) |
| All-records `Σ short_item.dose_gy` (incl. trailing 12 samples) | `4.609122e-6` Gy (5,862 items) | `4.114306e-4` Gy (132 items) |
| v1 file `D2103241.243` | Rejected (`Hawk2FormatError` at offset 91: invalid BOD record length 24 != 25) | — |

### Canonical JSONL Dumps (in `indep/out/`, gitignored)

Generated from `src/task2-impl/` with:
```powershell
uv run python -m indep.dump ..\..\assignments\2\E0001011.200 -o indep\out\E0001011.jsonl
uv run python -m indep.dump ..\..\assignments\2\E1906211.222 -o indep\out\E1906211.jsonl
```

| File | Lines | Size (bytes) | SHA-256 |
|---|---|---|---|
| `indep/out/E0001011.jsonl` | 11,894 | 3,199,447 | `CED38094F5FCB09D921B3950A43E97E7E66F9B75BBB96191E794F3E1B5D951E9` |
| `indep/out/E1906211.jsonl` | 442 | 111,719 | `B63CF3F657D78B8FCD84D0D91E52996977E9FFEFD988FC8ED8DB89CA80F9C7F0` |

Total disk usage under `indep/out/`: 3,311,166 bytes (~3.16 MiB).

## Spec Ambiguities and Contradictions Observed (Not Modified by Stream G)

> **Follow-up (2026-12-04).** Items 1–6 and 9 were addressed in `hawk2.ksy` / `RE_NOTES.md` by t2-spec-fix (bda43b9); items 7 and 8 are not spec errors. The line numbers below refer to the spec before that fix. The same fix changed the low-gain bin width from 1.0 to 1.5 keV/µm (`RE_NOTES.md` §3). `hawk2_indep.py` (`LOW_GAIN_BIN_WIDTH_KEV_UM`), its tests and README follow it since t2-spec-fix2.

1. **`minute_header.unknown` values contradict `hawk2.ksy` and `RE_NOTES.md` on `E0001011.200`**:
   - `spec/hawk2.ksy` (line 163) and `spec/RE_NOTES.md` (line 146) state: `0x10fd in almost every minute; 0x0cc6 in the first, 0xf007 seen once.`
   - Actual values observed across the 391 `5a` records in `E0001011.200`: **10 distinct values** (`0x10fd` ×362, `0xf083` ×8, `0xf007` ×7, `0xf003` ×7, `0xf087` ×2, `0x0cc6` ×1 at minute 0, `0x000d` ×1 at minute 82, `0x0040` ×1 at minute 118, `0xfe00` ×1 at minute 127, `0x000e` ×1 at minute 147). So `0xf007` appears 7 times, not once, and 7 other distinct values appear in `E0001011.200`. (`E1906211.222` has only `0x0cc6` ×1 and `0x10fd` ×8.)

2. **Short-item count per minute overstatement**:
   - `spec/RE_NOTES.md` (line 52) states `There are always 15 short items per minute.`
   - Observed: Complete minutes always have 15 short items (390/390 in `E0001011.200`, 8/8 in `E1906211.222`), but the final incomplete minute of both files has **12** short items (and no `1a` spectrum).

3. **Whole-file short-item dose sum includes trailing incomplete minute**:
   - `spec/hawk2.ksy` (line 93) and `spec/RE_NOTES.md` (line 103) quote `4.609e-6 Gy` against `4.564e-6 Gy` on `E0001011.200`.
   - Observed: `4.609122e-6 Gy` includes the 12 short items from the incomplete final minute (all 5,862 items), whereas the 390 complete minutes' 5,850 short items sum to `4.607518e-6 Gy` (compared to `4.564440e-6 Gy` from the 390 complete `row_text` rows).

4. **`EOD` (`0xff`) tag layout vs. `long_record` dispatch**:
   - `spec/hawk2.ksy` routes `0xff` into `record.body` default branch `long_record`, where `long_record.payload`'s `switch-on` has no `rec_type::eod` case (so Kaitai silently yields raw `bytes` of size `len - 7`). Meanwhile `spec/RE_NOTES.md` (line 44) states the `0xff` layout is `unknown` / `unverified` and `HWK2DAT` stops immediately on `0xff`.
   - `hawk2_indep.py` raises `Hawk2FormatError` if `0xff` is encountered.

5. **BOD constraints are prose-only in `hawk2.ksy`**:
   - `spec/hawk2.ksy` (line 137) notes in `doc:` that `HWK2DAT requires len == 25 and version == 2`, and `RE_NOTES.md` (line 36) specifies `string[8]` and `string[7]`. In the formal schema, only `bod.version: valid: 2` is enforced; `len == 25` and BOD being record 0 are not encoded in `.ksy`.
   - `hawk2_indep.py` enforces `rec_len == 25`, `version == 2`, and exact payload consumption. Note that because record 0 is not constrained to be `bod` in `.ksy`, `D2103241.243` (v1, starting with `0xea`) parses its initial `text` record before failing at offset 91 on the 24-byte BOD.

6. **`pstr` doc comment inaccuracy**:
   - `spec/hawk2.ksy` (line 246) states `pstr` `fills the payload exactly`, which is only true when `pstr` is the whole payload (`text`, `row_text`, `gps_text`), not when embedded inside `bod` or `minute_header`.

7. **Unverified short-item variants (`0x4a`, `0x3a`) and `_a`/`_b` split**:
   - `0x4a` (`doseq_sample_a`) and `0x3a` (`doseq_sample_b`) are absent from both corpus files; `hawk2.ksy` attaches `log10_dose_gy` to all four short tags while noting that Sv units for `4a`/`3a` are unverified. The meaning of `aa` vs. `9a` (and `4a` vs. `3a`) remains unexplained in the spec.

8. **Strict spec invariants vs. permissive oracle behaviour**:
   - `spec/RE_NOTES.md` §5 notes that `HWK2DAT` and `SPECT2` do not validate `checksum`, `run_id`, `seq_no`, `spectrum.len_values`, or trailing bytes in `spectrum` payloads. `hawk2_indep.py` strictly validates `checksum`, `len_values == len(payload) - 322`, and exact payload consumption (all of which hold 100% on the corpus), while not rejecting synthetic files with non-contiguous `seq_no` or varying `run_id` (both marked `consistent`, not `valid`, in `.ksy`).

9. **Control characters in ASCII `pstr` records**:
   - `spec/hawk2.ksy` declares `encoding: ASCII`. Both corpus files are 100% valid 7-bit ASCII, including one `text` record at offset 339 in both files containing literal tab characters (`\t\t`, byte `0x09`).
