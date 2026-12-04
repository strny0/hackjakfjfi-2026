# Task 2 (HAWK TEPC): validation against vendor tools and outside references

Date 2026-12-04. "(obs)" = checked directly; "(inference)" = our reading of the evidence; "(unverified)" = no check done.
Outputs live in `examples/prototype/out/` (gitignored); rerun the scripts to regenerate them.

## A. Vendor DOS tools run headless

**Emulator.** [emu2](https://github.com/dmsc/emu2) (commit 9d8698d), a console-only DOS emulator. It builds with `make`, needs no root, and runs each tool in under 1 s. Neither DOSBox nor dosemu was needed.

```sh
git clone --depth 1 https://github.com/dmsc/emu2.git && make -C emu2
cd examples/prototype
EMU2=/path/to/emu2 uv run t2_vendor_tools.py --per-minute
# what the script does, per file (cwd = a temp copy of the EXEs and data, mapped to C:):
emu2 HWK2DAT.EXE E0001011.200 > E0001011.hw2
emu2 SPECT2.EXE t 01jan00 12:01 01jan00 18:33 E0001011.200 > E0001011_t.sp2   # tabular
emu2 SPECT2.EXE l 01jan00 12:01 01jan00 18:33 E0001011.200 > E0001011_l.sp2   # 256 + 1024 counts
emu2 SPECT2.EXE l 01jan00 12:05 01jan00 12:05 E0001011.200                    # one record (start == end)
```

SPECT2 usage, from its own help screen: `spect2 <l|t> <ddmmmyy> <hh:mm> <ddmmmyy> <hh:mm> <file>`. With no arguments it prints the help.

**Results (obs)**, all in `examples/prototype/out/t2_vendor/`:

| File | HWK2DAT | SPECT2 |
|---|---|---|
| `E0001011.200` | 390 records, 01JAN00 12:01–18:31 (clock never set), no GPS fix, HV −725 V, ~60–100 cpm | 390 min accumulated; per-minute spectra for all 390 records |
| `E1906211.222` | 8 records, 21JUN19 12:23–12:31, ~470 000 cpm (calibration source), dead-time factor ~2 | 8 min; per-minute spectra |
| `D2103241.243` | refused: "This file is not version 2.0 data format" | refused: "File is not version 2 Data Format" |

**`task1` is not HWK2DAT's output for `E0001011.200` (obs).** The two outputs share the 180-line text header verbatim except for three lines. The data records have nothing in common:
- `task1` has 660 flight records on 20JAN05 with GPS. HWK2DAT gives 390 ground records on 01JAN00 with no GPS fix.
- In `task1` the `[BOD]` line reads `12:00:15 01JAN06, RunId $D1`. HWK2DAT reads `12:00:14 01JAN00, RunId $68`.
- `task1` gives the firmware as `Hawk2 2.10 15Aug04`. The binary itself contains `Hawk2 2.11 15Aug05`, a build dated seven months after the flight. `E1906211.222` has the same 2.11 string.
- `task1` gives `HvSetPoint -735`. The binary has −725.
- The record syntax differs. HWK2DAT writes a leading comma, `nG`/`nS`/`pG`, and elapsed time as `0000:00:00`. `task1` has no leading comma and writes `nGy`/`µGy`/`nSv`/`µSv` and `0:00:00`.

So `task1` was produced by another tool version, or edited by hand, and its header was taken from this binary's run (inference). The full diff is in `task1_vs_hwk2dat.diff`. **Consequence:** subtask 5 cannot be validated by comparing our decoder with `task1`. It must be validated against this HWK2DAT/SPECT2 output.

**Ground truth now available for a decoder (obs)**, for both v2 files:
- Per record: time, HV, current, temperature, GPS status, total and gamma cpm, D, gamma D, H, Q̄, dead-time factor and mPeak calibration fields (`<stem>_records.csv`).
- Per-record spectra: 256 high-gain and 1024 low-gain counts per minute (`<stem>_minute_spectra.csv`). The per-minute sums equal the accumulated spectrum exactly.
- Exact identities: `total_cpm = Σ hi = Σ lo` (every pulse is counted in both MCAs). `gamma_cpm = Σ hi[0:100]`, so the gamma cutoff is y < 10.0 keV/µm.
- The high-gain range is 0–25.6 keV/µm at 0.1 keV/µm per channel. The top channel (255) collects overflow: 350 counts against single digits in its neighbours.
- **The low-gain bin width is still open.** SPECT2 contradicts itself. The `t` table labels low-gain channels 1 keV/µm wide ("3 to 4"), while the `l` header says "Spectrum 0 to 1024 keV/um @ 1.5 keV/um". A fit D = k·Σ y·n against HWK2DAT's dose slightly favours 1.0: 0.18 % rms against 1.4 % on the calibration file.
- **The dose formula is not reproduced exactly.** The same fit gives 0.2 % rms on `E1906211` but 11 % on `E0001011`, and k differs between the two files (1.33e-2 and 1.57e-2 nGy per keV/µm). The theory value 0.204/d² gives 1.27e-2 for d = 12.7 cm. The record probably stores its own dose and calibration factor, which the decoder should read rather than recompute (unverified).
- **SP2 format:** the `l` form has a header, one `DDMMMYY HH:MM` line per accumulated record, "Accumulated N minutes", then 256 high-gain integers and 1024 low-gain integers, 8 per line. The `t` form is a two-column table of channel, keV/µm range and counts. The ODZ-UJF lab scripts parse this format.

**Not covered:** `D2103241.243` (the bonus file) is an older v1 format (`hawk004.ini`, `hawk.tab`, sync byte `ea 66`). Neither tool reads it, so no vendor ground truth exists for the bonus.

## B. GLE 69 timing against neutron monitors

Data: NMDB NEST, 1-min, efficiency-corrected, 2005-01-20 04:00–12:00 UTC. Jungfraujoch has no data for that day. The script is `examples/prototype/t2_reference_checks.py`. Outputs are `out/t2_ref/nmdb_2005-01-20_1min.txt`, `gle69_timing.csv`, `gle69_timing.png` and `offset_scan.csv`. Onset is the first of 3 points above the pre-event mean + 4σ. Peak is the maximum of a 5-point median.

| Series | Onset (UTC) | Peak (UTC) | Peak increase |
|---|---|---|---|
| Terre Adélie | 06:50 | 06:53 | +3707 % |
| South Pole | 06:49 | 06:52 | +2609 % |
| Nain (56.6 N, 61.7 W) | 06:51 | 06:55 | +272 % |
| Oulu | 06:52 | 07:00 | +269 % |
| Kiel | 06:52 | 07:05 | +102 % |
| Apatity | 06:53 | 07:03 | +191 % |
| Inuvik | 06:57 | 07:04 | +289 % |
| Thule | 06:58 | 07:28 | +117 % |
| `task1` cpm (clock as logged) | 06:46 | 07:09 | +1031 % |
| `task1` D rate | 06:49 | 07:12 | +2934 % |
| `task1` H rate | 06:41 | 07:11 | +58 440 % |

**Verdict on time zone (obs):** the "Local Time" column is UTC to within ±2 min. Correlating the log's cpm with the mean of five Northern-hemisphere monitors peaks at a shift of −1 min (r = 0.82). It gives r = −0.22 for CET (UTC+1) and −0.10 for EST (UTC−5). A CET clock would put the increase at about 05:46 UTC, before the X7.1 flare began (about 06:36 UTC, from memory, unverified).

**But the event shape does not match the real GLE (obs, interpretation is inference):**
- The log's increase is a smooth, roughly symmetric bump that is back at baseline by about 07:55. At 07:55 the aircraft is at 56.0 N, 59.0 W, about 170 km from Nain, yet Nain still reads +98 %. All monitors stay at +40–70 % until 09:00. A soft solar spectrum should give an even larger relative increase at 11 km than on the ground.
- The H rate (via Q̄) starts rising at 06:41, about 8 min before the earliest monitor onset (South Pole 06:49). Q̄ goes from 1.1 to 2.2 while cpm is still flat.
- Ground speed from the GPS track is about 870 km/h until 07:00, about 2400 km/h from 07:00 to 07:55, then a smooth 303→326 km/h for the last 5.5 h. Altitude is a straight 3 h climb and a 6 h descent, with only about 2 h at cruise. The track is stitched or interpolated, not raw GPS.

The GLE was most likely placed at the right UTC time but synthesised or heavily edited (inference). The timing match proves the clock convention, not authenticity.

## C. Expected quiet-time dose rate on the route

**Method.** PARMA/EXPACS 4.19 is free C++ source from phits.jaea.go.jp/expacs/download-eng.htm, non-commercial, with no registration; only the EXPACS-V viewer asks for an e-mail. It was built in the scratchpad and run on every GPS record of `task1`, using the E/W-corrected track and an aircraft-mass setting of g = −2 (our assumption). Outputs are in `out/t2_ref/` (`track_vs_parma.csv`, `dose_vs_parma.png`, `parma_inputs/` with the patched `main.cpp`). No committed script wraps this run yet.

| Case | Air D [µGy/h] | H*(10) [µSv/h] | Source |
|---|---|---|---|
| 55 N 30 W, 11 km, 2005-01-15 | 2.34 | 6.05 | PARMA 4.19 (obs, our run) |
| 60–69 N, 11 km (Rc ≤ 0.7 GV) | 2.41–2.53 | 6.4–6.8 | PARMA 4.19 |
| Ground, Düsseldorf or JFK | 0.031 | 0.044 | PARMA 4.19; UNSCEAR 2000 gives about 0.032 µGy/h cosmic at sea level (from memory, unverified) |
| London–New York, HAWK prototype, 2000 (solar max) | — | 33.8 µSv per flight | Taylor et al. 2002, RPD 99:435, Table 3 |
| HAWK Q̄ in flight, London–Boston | — | Q̄ = 2.2–2.7 | Taylor et al., MSSL gctpaper3 |
| GLE 69 peak, about 12 km, high N latitude | — | about 100 µSv/h | Matthiä et al. 2009 abstract (elib.dlr.de/60612); quiet-time values paywalled (unverified) |

**Our log against PARMA on the same records:**

| | Log D | PARMA D | Ratio | Log H | PARMA H*(10) | Ratio |
|---|---|---|---|---|---|---|
| Cruise, quiet time | 0.164 | 2.53 | 15× | 0.180 | 6.77 | 37× |
| Ground | 0.101 | 0.039 | 0.4× | 0.107 | 0.059 | 0.5× |
| Cruise / ground | 1.6× | 65× | | | | |

**Verdict:** the mismatch is more than one order of magnitude (15× in D, 37× in H), and no unit misreading explains it.
- **Counts.** They carry no unit and do not follow altitude either: about 95 cpm on the ground against about 102 cpm at cruise. PARMA implies about 3 cps on the ground and about 200 cps at cruise through a 12.7 cm sphere.
- **Unit factors.** nGy→µGy (×1000) would make the ground rate 100 µGy/h. A per-minute versus per-hour mix-up is ruled out because the records are about 60 s apart.
- **Ground-field signature.** Q̄ at quiet cruise is 1.1, against the 2.2–2.7 HAWK measured in flight. 99.8 % of the dose falls below the gamma cutoff.
- **Fit to the model.** The quiet-time log fits D ≈ 0.114 + 0.023·PARMA (r = 0.85): a ground background plus an altitude term scaled down about 40× (inference).
- **Real-data comparison.** The quiet-time `task1` values resemble the ground-level `E0001011.200` run: about 70 cpm and 1–1.5 nGy/min, i.e. 0.06–0.09 µGy/h (obs).

**The quiet-time part of `task1` is synthetic or rescaled, not misread (inference, strong).** The unverified parts are the Matthiä quiet-time values, the UNSCEAR figures, and the PARMA air-to-tissue conversion (a factor of about 1–1.3, not applied).
