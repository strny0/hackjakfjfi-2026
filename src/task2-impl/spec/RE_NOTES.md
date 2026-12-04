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

Here S is a short item. There are always 15 short items per minute. The last 5a of each file has no 1a record. HWK2DAT then prints a partial row and "Ready to Close Data File", which is why there are 390 rows from 391 minute headers (and 8 from 9).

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

### Low-gain bin width: 1.0 keV/µm per channel, from 0 (settled)

The high gain is 0.1 keV/µm per channel; this is oracle-confirmed because `gamma_cpm == Σ hi[0:100]`, the 10 keV/µm cut. The file stores no bin width, so the answer comes from SPECT2's label code. SPECT2 holds the high-gain spectrum as longint[256] at DS:0x1736 and the low-gain spectrum as longint[1024] at DS:0x736.

- **`t` table** (loop at 0x1931 over i = 0..1023):
  - For i ≤ 255 (0x193e) it prints hi[i] with labels `Real(i)·0.1 " to " Real(i+1)·0.1`.
  - For i ≥ 256 (0x1a73) it prints lo[i] with labels `i " to " i+1`, as plain integers.
  - So low-gain channel j covers [j, j+1) keV/µm. Low-gain channels 0–255 are not shown, because the high gain covers that range.
- **`l` header.**
  - The "Magnified" line is computed from Reals: 25.6 (`85 … 4c`) and 0.1 (`7d cd cc cc cc 4c`).
  - The line "Spectrum 0 to 1024 keV/um @ 1.5 keV/um" is a single constant string literal (image 0x1636), and its own range of 0–1024 over 1024 channels implies 1.0.
- **Independent check:** the k·Σyn dose fit favours 1.0 (0.18 % against 1.4 % rms on E1906211).

**Verdict:** 1.0 keV/µm, with lower edge = channel index. This is the vendor tool's convention. The instrument's physical calibration cannot be checked from the files.

## 4. Short items: 4-second dose samples (consistent)

Handler 0x750 BlockReads 3 bytes, passes the u2 value to the routine at 0x1480, which returns a 6-byte Real, and formats it. It labels `aa`/`9a` as `[DOS2] ` and `4a`/`3a` as `[DOSEQ2] `, then discards the result: nothing is printed. Dropping or zeroing items does not change the output.

The routine at 0x1480 works on Turbo Pascal 6-byte Reals. It takes e = v >> 11 and m = v & 0x7ff, then computes

> exp(ln 10 · (e + m/2048 − 15)) = 10^(e + m/2048 − 15)

Its constants are 2048 (`8c 00…`), 15 (`84 … 70 00`) and ln 10 (`82 ac dd 8d 5d 13`).

Interpreting the result as Gy, the 15 samples of each minute sum to HWK2DAT's D for that minute:

| File | Per-minute Σ / D | Whole-file Σ / D |
|---|---|---|
| E1906211 (calibration source) | 0.998–1.003 (8 minutes) | n/a |
| E0001011 (background, about 1 nGy/min) | median 0.957, spread 0.37–1.59 | 4.609e-6 / 4.564e-6 Gy = 1.010 |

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

- `5a` u2 after the elapsed string: 0x10fd in almost every minute, 0x0cc6 in the first minute, 0xf007 once in E0001011. It is not printed.
- `aa` versus `9a` (and `4a` versus `3a`).
- The per-minute scatter of Σ samples / D on E0001011.
- The layout of EOD `ff`.
- HWK2DAT flag `[0xd0]`, which decides header-section versus data-section printing of TEXT.

## Reproduce

```sh
# --read-write classes do not parse in the constructor; call _read()
src/task2-impl/tools/get_ksc.sh compile /tmp/ksy   # ksc 0.11 + JRE 21 into ~/.cache/hawk-ksc
uv run --with kaitaistruct==0.11 python -c "import sys; sys.path.insert(0,'/tmp/ksy'); from hawk2 import Hawk2; \
  h=Hawk2.from_file('assignments/2/E1906211.222'); h._read(); print(len(h.records))"
```
