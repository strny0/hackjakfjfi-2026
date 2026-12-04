# HAWK v1 format: reverse-engineering notes (stream B1)

File: `assignments/2/D2103241.243` (326 867 B). The instrument identifies itself in a TEXT record as firmware `Hawk 2.20 05Aug02` and reads `hawk004.ini` and `hawk.tab`. It ran from 24MAR21 12:43:07 for 390 minutes.
Spec: `hawk1.ksy`. It builds on the v2 notes in `RE_NOTES.md`, and the code offsets used here are the HWK2DAT image offsets defined there.

**No v1 oracle exists.** Both vendor tools reject the file. The highest status in `hawk1.ksy` is therefore **consistent**: the field holds on every record of the file, and the v2 tools decode it the same way once the file is patched into v2 form (§4). No v1 field is oracle-confirmed. The patched runs show that the v2 decoding path, applied to v1 bytes, gives the same values as this spec and as the instrument's own text. They do not show that a v1 reader would decode the bytes that way.

## 1. Summary of the format

v1 uses the v2 framing unchanged (RE_NOTES.md §1):

- **Short items** `aa`, `9a` (and, per the v2 tools, `4a`, `3a`) are 3 bytes: the tag and a u2 value.
- **Every other tag** starts a long record with the 7-byte header `[tag][run_id][seq][len u2 LE][checksum u2 LE]`. `len` counts the whole record, and `checksum` = (sum of all record bytes except the checksum) & 0xffff.

The record types and payloads are those of v2, with two exceptions: the BOD has no version byte, and the spectrum tag is `ba` instead of `1a`.

## 2. Level-1 checks on D2103241.243 (all pass)

| Check | Result |
|---|---|
| Tokenise to EOF with the v2 framing | 10 689 records; 326 867 of 326 867 B consumed, 0 left over |
| Long records with a bad checksum | 0 of 4 842 |
| `seq` +1 mod 256 over long records | one break only, at the BOD (0x68 → 0) |
| `run_id` | 0x5e from the BOD on (4 840 records); 0x66 in the 2 records before the BOD |
| Record counts | `6b` 1 946, `ea` 1 726, `5a` 390, `6a` 390, `ba` 389, `0a` 1; short `aa` 3 178, `9a` 2 669 |
| `pstr` length + 1 == payload size | all `ea`/`6a`/`6b` |
| `5a` layout: pstr(10), u2, pstr(8), pstr(7), len 37 | 390 of 390 |
| `ba`: values end exactly at the record end; `len_values` == payload − 322 | 389 of 389 |
| `ba`: Σ hi == Σ lo == `#Cnts` and Σ hi[0:100] == `#GammaCnts` from the minute's `6b` text | 389 of 389 |
| Short items per minute | 15 (389 minutes); 12 in the last, incomplete minute |
| Σ short-item dose / Σ D text, whole file | 2.960e-6 / 2.933e-6 Gy = 1.009 (E0001011: 1.009) |
| `hawk1.ksy` compiled with ksc 0.11 `-t python --read-write`: parse, then `_write` | consumes 326 867 B; byte-identical write-back |

## 3. Differences from v2

| Item | v2 (`hawk2.ksy`) | v1 (`hawk1.ksy`) | Evidence |
|---|---|---|---|
| BOD `0a` | len 25: pstr time, pstr date, u1 version = 2 | len 24: pstr time, pstr date; **no version byte** | corpus. HWK2DAT code 0x75 requires len == 0x19 and byte[24] == 2. That is the only reason both tools reject v1 (§4) |
| Spectrum tag | `1a` | **`ba`**; payload identical (320 B width map, u2 `len_values`, values) | corpus identities; patched SPECT2 (§4) |
| Records before the BOD | none | 2 `ea` TEXT records ("Opening File …", "Begin of Main Program") with run_id 0x66 and seq 0x67, 0x68 | corpus. Presumably the previous run's id and seq counter (unverified) |
| `5a` unknown u2 | 0x10fd almost always | 0x0eb2 in 361 minutes, 0xf0xx in 24, 0xfe00 in 3, 0x0040 once, 0x5b08 in the first minute | corpus only; unresolved in both versions |
| Per-minute TEXT | — | every minute repeats `ea` "--Flush Tepc Data File" and "---- Opening File …" | corpus. Instrument behaviour, not a format difference. The file ends with this `ea` record |
| Row content (`6b` text) | 39 HWK2DAT columns, incl. dead time and the mPeak/cPeak groups | 33 fields: no dead-time field, and one peak group `NoCalPeak, 0, 0,` | patched HWK2DAT rows. Instrument text, not a byte-layout difference |
| Low-gain bin width (instrument Q-table text) | "for low gain 0 to 1536 kev/um 1.5 keV/um steps" | "for low gain 0 to 1023 kev/um 1 keV/um steps" | §5 |

The v2 tools' code knows no other tag: neither the HWK2DAT dispatch (code 0xbb1–0xc16) nor SPECT2's (SPECT2 image 0x140c–0x147e) has a case for `ba`.

## 4. Oracle experiments on patched copies

The patches are built by re-tokenising the file and re-serialising each record with a fixed `len` and `checksum`. Short items are copied unchanged. The runs used `validation/oracle.py` with emu2 9d8698d and 4 workers. Outputs are kept in `~/src/t2-private/B1/oracle/` (not in the repo).

| Input | HWK2DAT | SPECT2 `l` (whole window) |
|---|---|---|
| original v1 | prints the 2 pre-BOD TEXT lines and `[BOD] 12:43:07 24MAR21, RunId $5E`, then "This file is not version 2.0 data format" | "File is not version 2 Data Format" |
| `ba` → `1a` only (BOD unchanged) | "not version 2.0" | "not version 2 Data Format" |
| BOD + version byte 2 (len 25) | `[BOD] 12:43:07 24MAR21, RunId $5E`, "Version 2.0 Data File Ok", 168 TEXT lines, then the first row and "Bad Record Type found -> BA" | "Bad Record Type found -> BA", 0 minutes |
| BOD + version byte, and `ba` → `1a` | accepted. 390 rows (389 full plus 1 partial before "Ready to Close Data File"), 78 493 B | accepted, 389 minutes |
| the same, with all short items dropped | HWK2DAT output byte-identical to the previous row | accepted, 389 minutes |

Comparisons on the fully patched copy (BOD version byte added, `ba` → `1a`):

- **SPECT2 `l` per minute** (start == end, 389 runs): hi[256] and lo[1024] equal the `hawk1.ksy` decode of that minute's `ba` record in **389 of 389** minutes.
- **SPECT2 `l` and `t` over the whole file:** the accumulated hi and lo equal the sum of the 389 decoded spectra, and "Accumulated minutes" is 389.
- **HWK2DAT rows:**
  - `", " + time + ", " + date + ", " + elapsed + ", "` from `5a`, followed by the concatenated `6b`/`6a` texts of the minute, equals the printed row for 389 of 389 full rows, and the partial last row up to the appended text below.
  - The last row has "Ready to Close Data File" appended, as in v2.
- **HWK2DAT TEXT:** the 168 `ea` records before the first `5a` equal the 168 `[TEXT ]` lines in order. `ea` records inside the data section are silent, as in v2.

These patched runs make the following *consistent* (not oracle-confirmed): the BOD time/date layout, the `5a` strings, the `6a`/`6b` strings, and the spectrum payload. The patch changes only the BOD length and version byte and the spectrum tag. Every other byte is the v1 file's own.

## 5. Low-gain bin width: 1.0 keV/µm in v1 (and 1.5 in the v2 files)

The file stores no bin width, but the instrument writes its two Q(y) tables into the header TEXT records:

- Table 1: "Table 1, for hi gain 0 to 25kev/um 0.1 keV/um steps", 256 values.
- Table 2: "Table 2, for low gain 0 to 1023 kev/um 1 keV/um steps", 1 024 values.

The tabulated values are ICRP-60 Q(L) (1 for L < 10, 0.32 L − 2.2 for 10–100, 300/√L above 100), evaluated at the bin centres (j + 0.5)·w. Maximum |table − Q| for each candidate width w:

| File (firmware) | Table 1, w = 0.1 | Table 2, w = 1.0 | Table 2, w = 1.5 | Stated width, Table 2 |
|---|---|---|---|---|
| D2103241.243 (2.20) | 0.000 | **0.005** | 10.6 | 1 keV/um |
| E0001011.200 (2.11) | 0.000 | 10.6 | **0.005** | 1.5 keV/um |
| E1906211.222 (2.11) | 0.000 | 10.6 | **0.005** | 1.5 keV/um |

The residual 0.005 is the 3-decimal rounding.

- **v1:** low-gain channel j covers [j, j+1) keV/µm. `hawk1.ksy` uses this, with status consistent (instrument text).
- **v2:** the instrument's own tables in both v2 files use 1.5 keV/µm per low-gain channel, and `hawk2.ksy` now uses 1.5 (status consistent; RE_NOTES.md §3). SPECT2's `t`-table low-gain labels, which read as 1.0, are the integer channel index, not a width, and no oracle output depends on the width.
- **Gain overlap.** Fitting y = a + w·j so that the low-gain tail matches the high-gain tail over 8–25 keV/µm (RE_NOTES.md §3) gives w ≈ 1.42 on the v2 calibration file E1906211. On this file there are only 1 345 counts above 8 keV/µm. The best-offset error is lower for 1.0 than for 1.5 (two independent runs of the fit: 0.28 against 0.37, and 0.34 against 0.44; the best w lands between 1.0 and 1.25). That leans towards 1.0 but does not decide it.
- **A QFact recomputation does not decide the width.** Σ Q·y·n / Σ y·n with either width does not reproduce the instrument's QFact, and the error spreads over 0.55–2.6 across minutes. So the instrument's H algorithm is not that simple weighted mean.

## 6. Not explained

- `5a` u2: different typical values from v2 (0x0eb2 against 0x10fd). The 0xf0xx values look like flag bits, but nothing in the file or the tools explains them.
- Whether the pre-BOD run_id 0x66 and seq 0x67/0x68 really come from the previous run. Only one v1 file exists.
- Short items: `aa` versus `9a`, as in v2, and the per-minute scatter of Σ samples / D: 0.25–1.42, median 0.72, at a median D of 1.3 nGy/min (mean 7.5, max 62).
  - The meaning of raw = 0, which occurs 526 times. As 10^−15 Gy it is negligible.
- `4a`, `3a` and `ff`: absent from the file. Their shapes are taken over from the v2 tools.
- Whether a native v1 reader (one that accepts a 24-byte BOD) exists or handled the file differently: no v1 tool is available.

## Reproduce

```sh
src/task2-impl/tools/get_ksc.sh compile /tmp/ksy   # ksc 0.11; compiles hawk1.ksy and hawk2.ksy
uv run --with kaitaistruct==0.11 python -c "import sys; sys.path.insert(0,'/tmp/ksy'); from hawk1 import Hawk1; \
  h=Hawk1.from_file('assignments/2/D2103241.243'); h._read(); print(len(h.records), h._io.pos())"
```

The oracle experiments of §4 can be rebuilt from §4's description: re-serialise each record with a fixed checksum, append byte 2 to the BOD payload, and replace tag `ba` with `1a`. The scripts are in `~/src/t2-private/B1/scripts/` (`patch.py`, `exp1.py`–`exp3.py`) and are not committed.
