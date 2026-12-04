# HAWK v2 format: reverse-engineering notes (stream B)

Corpus: `assignments/2/E0001011.200` (370 173 B) and `E1906211.222` (24 390 B). `D2103241.243` is v1 and both vendor tools reject it; it is out of scope here.
Oracle: HWK2DAT.EXE and SPECT2.EXE under emu2, via `examples/prototype/t2_vendor_tools.py`.
Code references are HWK2DAT.EXE image offsets (file offset − 0x3a0). Only the record-reading routines were disassembled (EU Software Directive Art. 6), and the listings are kept outside the repo.

Status words follow `hawk2.ksy`: **oracle-confirmed** means an oracle output depends on the field and matches it. **consistent** means the field holds on every corpus record or follows from the parsing code, but no oracle output depends on it. **unresolved** means the field is still open.

## 1. Framing (oracle-confirmed)

The file is a flat stream of records with no file header and no padding. HWK2DAT's main loop (code 0xa4f) works like this:

1. Read 1 tag byte. EOF at any point ends the loop silently.
2. If the tag is `aa`, `9a`, `4a` or `3a`, the record is a **short item** of exactly 3 bytes: the tag and a u2 LE value.
3. Otherwise it is a **long record**. Read `[run_id u1][seq u1][len u2 LE]`, seek back, and dispatch to the handler. The handler BlockReads `len` bytes, and `len` counts the whole record.
4. An unknown tag prints `Bad Record Type found -> <hex>` and stops.

The long-record header is `[tag][run_id][seq][len u2][checksum u2]`, 7 bytes.

| Check | E0001011 | E1906211 |
|---|---|---|
| Bytes left over after tokenising to EOF | 0 | 0 |
| Long records with a bad checksum | 0 of 6 032 | 0 of 310 |
| Long records whose `seq` breaks the +1 mod 256 run | 0 | 0 |
| `run_id` equal to the BOD run id | all | all |

- `checksum` = (sum of all record bytes except the two checksum bytes) & 0xffff.
- `seq` counts long records only.

**Correction to WORKPLAN.** The header is 7 bytes, not 5, and the checksum sits at bytes 5–6. The "break at byte 29054 / 12244" was an artefact of walking with a 5-byte header and never treating `aa`/`9a` as 3-byte items. There is no break, no zero padding and no sector alignment. The "16 810 B 9a record" was a misframing.

## 2. Record types

| Tag | Name | Count (E0001011 / E1906211) | Layout | Status | Evidence |
|---|---|---|---|---|---|
| `0a` | BOD | 1 / 1 | header, pstr time (`string[8]`), pstr date (`string[7]`), u1 version = 2; len must be 25 | oracle-confirmed | `[BOD]` line; code compares len with 0x19 and version with 2, else prints "This file is not version 2.0 data format" |
| `ea` | TEXT | 1 738 / 218 | pstr filling the payload | oracle-confirmed | Printed as `[TEXT ] …` in the header section. Silent inside the data section: mutating 6b→ea removes that fragment from the row |
| `5a` | minute header | 391 / 9 | pstr elapsed `HHHH:MM:SS`, **u2 unknown**, pstr `HH:MM:SS`, pstr `DDMMMYY`; len 37 | oracle-confirmed (u2 unresolved) | Row columns 1–3; handler at 0x444 |
| `6b` | row text | 3 121 / 65 | pstr | oracle-confirmed | Copied verbatim into the CSV row: HV, current, temperature, error codes, counts, D, gamma D, H, Q, dead time, mPeak, cPeak |
| `6a` | GPS text | 391 / 9 | pstr | oracle-confirmed | Copied verbatim; same handler as 6b (0x69f); 6b↔6a swap gives no diff |
| `1a` | spectrum | 390 / 8 | see §3 | oracle-confirmed | Equals SPECT2 per-minute spectra |
| `aa`, `9a` | 4-s dose sample | 2 919 + 2 943 / 63 + 69 | u2 log-coded, see §4 | consistent | Handler 0x750 and decoder 0x1480; sums to D |
| `4a`, `3a` | 4-s dose-equivalent sample (by label) | 0 / 0 | assumed same as aa/9a | unverified | Handler 0x750 labels it "[DOSEQ2]" |
| `ff` | EOD | 0 / 0 | unknown | unverified | Code prints `[ EOD ]` and stops |

**Typical order within one minute** (first minutes of E0001011):

```
5a, ea, S S S S, 6b, ea, S S S S, 6a, S S S S, ea, ea, 6b, S S S, ea, 6b, ea, 6b ×5, 1a
```

Here S is a short item. Every complete minute has 15 short items (390 of 390 and 8 of 8); the incomplete last minute of each file has 12. The last 5a of each file has no 1a record. HWK2DAT then prints a partial row and "Ready to Close Data File", which is why there are 390 rows from 391 minute headers (and 8 from 9).

### Does the record store D directly? Yes (oracle-confirmed)

D, gamma D, H, Q̄, counts and the dead-time factor are ASCII text written by the instrument into 6b records. HWK2DAT only concatenates them; mutating the text changes the row verbatim. The decoder must read D, not recompute it. The 11 % miss of k·Σyn on E0001011 is a property of the instrument's own algorithm or calibration, not of the file format.

## 3. Spectrum record `1a` (oracle-confirmed)

Payload layout:

| Bytes | Content |
|---|---|
| 320 | width map: 160 u2 LE words. Channel `8j+k` has code `(word[j] >> (14−2k)) & 3` |
| 2 | u2 `len_values` = payload length − 322 |
| `len_values` | channel values in channel order. Code 0 means count 0 and no bytes; 1 means u1, 2 means u2 LE, 3 means u4 LE |

- Channels 0–255 are high gain and channels 256–1279 are low gain.
- Decoded with `hawk2.ksy`, all 398 records equal SPECT2's per-minute `l` output (256 + 1024 counts) exactly.
- Each record's last value ends exactly at the record end.
- Values seen per code: code 1 holds 1–255, code 2 holds 256–58 213, and code 3 holds 69 679–219 067 (E1906211 only).
- **Length limit of the tools (from stream E, `docs/coverage.md`).** A record's `len` is 7 + 320 + 2 + value bytes, i.e. 329 to 5449 (all 1280 channels code 3). Both tools handle at most 5446 B, and they differ above it:
  - HWK2DAT decodes the first 5446 bytes and frames the rest as the next record, which gives "Bad Record Type found".
  - SPECT2 skips the whole record. That minute is not accumulated, and framing continues correctly.
  - Only two shapes exceed 5446: all 1280 channels at code 3 (5449 B), or 1279 at code 3 plus one at code 2 (5447 B). 5448 cannot occur. If each channel uses the smallest code that fits its value, as in the corpus (code 3 only for 69 679 and above), both need at least 1279 channels with more than 65 535 counts in one minute. The format itself does not forbid code 3 for small values.
  - The corpus maximum is 912 B (E1906211; 622 B in E0001011, 450 B in the v1 file).
  - `hawk2.ksy` documents the limit and does not reject longer records: nothing shows that the instrument cannot write them. A writer should stay at or below 5446 B.

### Bin widths: high gain 0.1 keV/µm (oracle-confirmed), low gain 1.5 keV/µm (consistent)

The file stores no bin width, and **no oracle output depends on the low-gain width.** HWK2DAT prints D, H and Q̄ as instrument text (§2) and no spectra. SPECT2 prints counts, together with labels computed from the channel index alone. So no oracle run can confirm or refute the width, and the evidence comes from the instrument and the data. This section replaces stream B's earlier verdict of 1.0.

**High gain: 0.1 keV/µm per channel (oracle-confirmed).** `gamma_cpm == Σ hi[0:100]`, the 10 keV/µm cut. The instrument's Table 1 text ("for hi gain 0 to 25kev/um 0.1 keV/um steps") agrees.

**Low gain: 1.5 keV/µm per channel from 0 (consistent).**

- **Instrument Q table.** Both files carry the header TEXT "Table 2, for low gain 0 to 1536 kev/um 1.5 keV/um steps" followed by 1 024 values. Those values equal ICRP-60 Q(L) at the bin centres (j + 0.5)·1.5 within 0.005, which is the 3-decimal rounding. With width 1.0 the miss is up to 10.6. Table 1 fits (j + 0.5)·0.1 with error 0.000. The fit table, which includes the v1 file (whose own text says 1 keV/µm), is in `RE_NOTES_v1.md` §5.
- **Gain overlap (data-internal).** Both gains count the same events (Σ hi == Σ lo). E1906211 is the calibration-source file, with 1.45 M counts above 8 keV/µm.
  - Fitting y = a + w·j so that the low-gain tail above y matches the high-gain tail over 8–25 keV/µm gives w ≈ 1.4 (1.36–1.42 depending on grid and method). The offset a is degenerate with w: 1.4–2.5 near the optimum.
  - With w = 1.0, the best offset still leaves a worst relative tail error of about 0.8; for w = 1.4–1.5 it is 0.28–0.37. The fit is a heuristic (max relative error of survival counts), so it supports 1.4–1.5 against 1.0 but does not pin the width.
  - The background file E0001011 has too few tail counts (2.6 k) to decide.
  - Below about 5 keV/µm the low gain has a pedestal (channels 0–1 nearly empty, rising to a peak at channel 3), so the fit does not use that range.
- **External sources** (`docs/research/2/findings.md`), neither one an oracle:
  - The ODZ-UJF HAWK_TEPC calibration scripts (2023) parse SPECT2 text output. They treat the low gain as 1.5 keV/µm per channel and join the high-gain channels 0–255 to the low-gain channels from 18 onward. 18 × 1.5 = 27 keV/µm, just above the high-gain end at 25.6, which agrees with the overlap fit.
  - The datasheet quoted in Kákona's thesis gives 0–1024 keV/µm over 1024 channels, i.e. 1.0. That is the configuration the v1 file states for itself ("1 keV/um steps"). So the width appears to be an instrument setting that each file records in its Q-table text, not a fixed property of the format.
- **SPECT2 `l` header.** The low-gain header "Spectrum 0 to 1024 keV/um @ 1.5 keV/um" is one constant string literal (image 0x1636). Its "@ 1.5" agrees with the instrument. Its "0 to 1024" contradicts 1024 × 1.5 = 1536, so the literal is not self-consistent. The "Magnified" (high-gain) header is computed from Reals 25.6 and 0.1.
- **What SPECT2's `t` table prints.** The loop at 0x1931 runs over i = 0..1023, under the column header "Chn# keV/um Counts | Chn# keV/um Counts".
  - For i ≤ 255 (0x193e), the left column prints i, then `i " to " i+1` as integer Writes (width 4), then lo[i]. The right column prints i, then `Real(i)·0.1 " to " Real(i+1)·0.1` (`:6:3`), then hi[i].
  - For i ≥ 256 (0x1a73), it prints i, then `i " to " i+1` as integer Writes, then lo[i].
  - So the low-gain "keV/um" label is **the channel index itself**. There is no width factor (no Real multiply, no 1.0 constant), and every lo[0..1023] is printed. The earlier statement that low-gain channels 0–255 "are not shown" was wrong: they are the left column of the first 256 lines.
  - The labels read as keV/µm only under a 1.0 width. SPECT2 has no low-gain calibration, so this is a display convention.
  - A decoder that reproduces SPECT2's text must print the index. A decoder that reports physical keV/µm should use 1.5.
- **Stream B's k·Σyn dose fit** (D = k·Σ y·n, one k per file, splicing hi below 25.6 keV/µm with lo above) gives 0.30 % rms for 1.0 against 1.4 % for 1.5 on E1906211 (8 minutes; B reported 0.18 %). It is not decisive:
  - The source spectrum hardly changes between the 8 minutes, so any width that keeps Σ y·n proportional to D fits.
  - The width moves the splice: lo channels 26+ with w = 1.0, 18+ with w = 1.5, which is 4 140 against 62 365 counts above the splice. So the fit tests the splice as much as the width.
  - On E0001011 the same fit misses by 13–15 % for either width.

**Verdict.** `hawk2.ksy` uses `y_low = (j)·1.5` and a width of 1.5 for low-gain channel j, with status **consistent**: instrument text plus ICRP-60 fit plus gain overlap, and no oracle. The offset (1.4–2.5 in the overlap fit, degenerate with w) is not settled. The spec keeps 0, as the instrument's Q table implies.

## 4. Short items: 4-second dose samples (consistent)

Handler 0x750 BlockReads 3 bytes, passes the u2 value to the routine at 0x1480, which returns a 6-byte Real, and formats it. It labels `aa`/`9a` as `[DOS2] ` and `4a`/`3a` as `[DOSEQ2] `, then discards the result: nothing is printed. Dropping or zeroing items does not change the output.

The routine at 0x1480 works on Turbo Pascal 6-byte Reals. It takes e = v >> 11 and m = v & 0x7ff, then computes

> exp(ln 10 · (e + m/2048 − 15)) = 10^(e + m/2048 − 15)

Its constants are 2048 (`8c 00…`), 15 (`84 … 70 00`) and ln 10 (`82 ac dd 8d 5d 13`).

Interpreting the result as Gy, the 15 samples of each minute sum to HWK2DAT's D for that minute:

| File | Per-minute Σ / D | Whole-file Σ / D |
|---|---|---|
| E1906211 (calibration source) | 0.998–1.003 (8 minutes) | n/a |
| E0001011 (background, about 1 nGy/min) | median 0.957, spread 0.37–1.59 | 390 complete minutes: 4.608e-6 / 4.564e-6 Gy = 1.009 (all 5 862 items, incl. the last minute's 12 with no D: 4.609e-6) |

At the low rate the per-minute spread is not explained. Re-aligning the windows by 1–15 items makes it worse. The meaning of `aa` versus `9a` is unknown: both are dose, and their split per minute is not the gamma fraction.

## 5. Experiments run (all on E1906211 unless noted, file rebuilt with correct checksums)

| Mutation | HWK2DAT output |
|---|---|
| bad checksum on a data record | no diff |
| run_id → 0x82 on a data record | no diff |
| seq + 7 | no diff |
| drop all short items | no diff |
| zero all short items | no diff |
| 6b tag → 6a | no diff |
| 6b tag → ea | fragment missing from the row |
| tag → 6f, 7b, 62, 6c, 2a, or 4a on a long record | "Bad Record Type" / stop after the CSV header |
| BOD len ≠ 25 or version ≠ 2 | "This file is not version 2.0 data format" |
| `hawk2.ksy` → Python `--read-write`, parse, then write back | byte-identical for both files |

**Validity checks the oracle applies.** These are all of the checks found:

- the tag must be known;
- the BOD length must be 25 and its version byte must be 2;
- EOF ends the loop.

HWK2DAT does **not** check the checksum, `run_id`, `seq`, or the spectrum's `len_values`.

**SPECT2 mutations.** Each was run with `l 21jun19 12:20 21jun19 12:40` on the first `1a` record of E1906211.

| Mutation | SPECT2 output |
|---|---|
| bad checksum | no diff |
| run_id → 0x99 | no diff |
| `len_values` + 1 | no diff |
| `len_values` = 0 | no diff |
| extra trailing byte in the payload (record len + 1) | no diff |
| drop all short items | no diff |
| last value byte removed (record len − 1) | 1 line differs: the last channel's value changes |

So SPECT2 also frames by `len`, decodes values from the width map alone, and ignores `len_values` and any trailing bytes. Its tag and BOD-version checks print strings parallel to HWK2DAT's: "Bad Record Type found ->" and "File is not version 2 Data Format".

## 6. Not yet explained

- `5a` u2 after the elapsed string, not printed. E0001011 has 10 distinct values over 391 minutes: 0x10fd ×362, 0xf083 ×8, 0xf007 ×7, 0xf003 ×7, 0xf087 ×2, and once each 0x0cc6 (minute 0), 0x000d (82), 0x0040 (118), 0xfe00 (127), 0x000e (147). E1906211 has 0x0cc6 (minute 0) and 0x10fd ×8. (Corrected after stream G; the earlier text said "0xf007 once".)
- `aa` versus `9a` (and `4a` versus `3a`).
- The per-minute scatter of Σ samples / D on E0001011.
- The layout of EOD `ff`. `hawk2.ksy` parses it as a long record with a raw payload, which is unverified; HWK2DAT stops at it.
- HWK2DAT flag `[0xd0]`, which decides header-section versus data-section printing of TEXT.

## Reproduce

```sh
# --read-write classes do not parse in the constructor; call _read()
src/task2-impl/tools/get_ksc.sh compile /tmp/ksy   # ksc 0.11 + JRE 21 into ~/.cache/hawk-ksc
uv run --with kaitaistruct==0.11 python -c "import sys; sys.path.insert(0,'/tmp/ksy'); from hawk2 import Hawk2; \
  h=Hawk2.from_file('assignments/2/E1906211.222'); h._read(); print(len(h.records))"
```
