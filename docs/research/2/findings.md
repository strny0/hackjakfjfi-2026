# Task 2 (HAWK TEPC): research findings

Citation numbers [n] refer to `papers/README.md`. "(obs)" means we checked it directly in `assignments/2/` data. "(unverified)" means no primary source confirms it.

## Data cross-checks from `examples/prototype/t2_hawk_explore.py` (obs)

- **Dose rate does not follow altitude.** Outside the GLE, the D rate is about 0.1–0.17 µGy/h both at 11 km cruise and near the ground. At 11 km the expected value is a few µSv/h. Ask the mentors whether the data is synthetic or rescaled before quoting absolute flight doses.
- **The altitude profile looks interpolated:** a straight climb lasting about 3 h and a straight descent lasting about 6 h.
- **The prototype parser mis-signs longitude.** It treats every longitude as west, but the E/W flag is stuck (see below), so the eastern start of the track is wrong.
- **Binary framing (partial).** `E0001011.200` starts with records of the form `[sync][0x68][seq u8][len u16 LE][...]`. This holds for the first 177 log/text records (12 kB). After that the framing changes, probably to spectrum records.
  - `D2103241.243` starts with `ea 66`.
  - `E1906211.222` starts with `0a 81`.
  - So the second header byte is a per-file or per-device id, not a constant.

## Core physics (all tasks)

**Formulas.**
- Lineal energy: y = ε/l̄. For a sphere, l̄ = 2d/3 [8].
- Frequency distribution: f(yᵢ) = nᵢ/(Δyᵢ·Σn). The MCA bins have different widths, so always divide by Δy [3].
- y_F = Σyn / Σn, and y_D = Σy²n / Σyn [2,3].
- Dose distribution: d(y) = y·f(y)/y_F. Plot y·d(y) against log y; equal areas then mean equal dose fractions [3,8].
- Absorbed dose, with no gas density or site size needed:
  `D[Gy] = 0.204/d² · Σ yᵢ nᵢ`, where y is in keV/µm and d is the physical cavity diameter in µm [2,3].
  We checked it: D = 4y/(πρd²) × 1.602×10⁻¹³ Gy·g/keV gives 0.204.
- Dose equivalent: H = 0.204/d² · Σ Q(yᵢ) yᵢ nᵢ, and Q̄ = H/D [2,3].
- Uncertainty: σ_D = 0.204/d² · √(Σ yᵢ² nᵢ), from Poisson statistics [2].
- Dead time: multiply by 1/(1 − 6.42×10⁻⁵·cps) [2]. Dead time is 64 µs per the data sheet [1] (the µs unit is unverified).

**Q conventions.**
- ICRP 60 Q(L) with y used in place of L: 1 below 10; 0.32y − 2.2 from 10 to 100; 300/√y above 100 [9,10].
- ICRU 40: Q(y) = 5510/y·[1 − exp(−5e-5y² − 2e-7y³)] [9].
- Kellerer–Hahn: Q = 0.3y[1 + (y/137)⁵]^−0.4 [10].
- The HAWK's own `hawk2.tab` (printed in the task1 header) is exactly ICRP 60 Q(L) evaluated at bin centres:
  - 1.016 at 10.05 keV/µm (0.1 keV/µm bins).
  - 1.400 at 11.25, 29.72 at 99.75 and 29.81 at 101.25 keV/µm (1.5 keV/µm bins).
  (obs) Use ICRP 60 as the default so our numbers match the vendor's. Offer ICRU 40 as an option; in [3] the two differ by about 3 % in H.

**Cavity diameter.** Sources give 12.5 cm [1], 4.95″ = 12.57 cm [2] and 12.70 cm [3]. Make it a configuration parameter. It changes D by about 2 %.

## Task 1: parse `task1` into `.dat`

**Method.** The file is a HawkData 2.0 text dump. It has about 180 lines of `[TEXT ]` header, which include the MCA state and the Q tables, followed by a two-line CSV header and 660 records (obs).
- Records have 41 comma-separated fields, but the header has 39 names. Map fields by index, not by header name.
- The fields we need (0-based index):
  - 0 local time, 1 date
  - 3 HV, 7 temperature
  - 9 GPS status
  - 13 latitude, 14 N/S
  - 15 longitude, 16 E/W
  - 17 altitude
  - 20 cpm
  - 24 dose and 25 its unit
  - 28 H and 29 its unit
  - 30 Q, 31 dead-time factor
- Rates: each record covers about 60 s, so take the time step from the elapsed time (field 2). Dose rate [µGy/h] = D_record / Δt.

**Pitfalls (obs):**
- Units change mid-file. H switches from `nSv` to `µSv` (for example at 7:02:28). Normalise every row using its unit field; this is the easiest way to lose points.
- 46 rows have `Only2Sat` and empty GPS fields. One `OkGPS` row is (0, 0, 0 m). Write NaN for these rows, not 0.
- The E/W flag is stuck at `W`. The absolute longitude falls from 6.18 to 0.088 and then rises to 73.6, so the flight starts east of Greenwich (51.1 N, 6.2 E, near Düsseldorf) and ends near New York (40.8 N, 73.6 W). Use the sign flip at the minimum and say so in the docs.
- The `[BOD]` line says 01JAN06, but every record says 20JAN05. The column is labelled "Local Time"; whether it equals UTC is unverified. The `example.dat` file asks for UTC.

**Judges will check:** the exact `example.dat` column format, ISO times, units, NaN handling, and a README describing the field map.

## Task 2: map and time series

**Method.** Plot the track (Cartopy, or folium for an HTML map) coloured by dose-equivalent rate. Plot D-rate and H-rate against time, with altitude and latitude on a twin axis. Mark the GLE window.

**Data (obs).**
- The spike starts at about 06:48 (rising from about 2.7 to 176 cpm). The peak is about 07:14: D ≈ 88 nGy/min (about 5.3 µGy/h) and H ≈ 1.84 µSv/min (about 110 µSv/h), at about 69 N, 42 W and 11 km.
- This is GLE69 (20 January 2005), the best-observed strong GLE [15].
- [15] gives a calculated effective dose rate of only about 10 µSv/h near the North Pole at 10.5 km. A snippet-only source reports about 0.1 mSv/h at high northern latitudes (unverified).

**Pitfall:** Q̄ in the file rises to about 21 during the spike, against about 1.1 before it (obs). This is implausibly high for solar protons and secondary neutrons. Check whether it is real or an injected fault before presenting it as physics (unverified).

## Task 3: problem sections and corrections

**Problems found (obs):**
- HV steps from −735 to −730 V between about 06:54 and 07:43. The first record is −760 V (warm-up).
- Temperature rises to 28–33 °C between about 07:03 and 07:16, then falls to 20 °C. The normal value is 22–24 °C.
- Both windows overlap the GLE spike.
- Dead-time factor outliers: 1.01736 at 07:26:20 and 1.00031 at 07:32. These are inconsistent with about 11 cps.
- GPS dropouts at the start and end, a gap of about 18 min before 10:24, and a 310 m jump in 59 s at 07:49.
- Units change mid-file (see Task 1).

**Method.**
1. Use `spectra_tem_dependence.dat` (5–35 °C) and `spectra_voltage_dependence.dat` (700–800 V) to fit a gain model y_true = g(T, HV)·y_meas. Find g by least-squares alignment of each spectrum to the reference, for example on log y or through edge positions. The temperature spectra look like a small additive shift of about 0.1–0.2 keV/µm per 10 °C (obs, unverified as a physical model).
2. Convert gain error to dose error with the organisers' rule: 1 keV/µm shift of the 129 keV/µm Cm-244 peak ≈ 15 % dose. Apply it per row as D_corr = D/(1 + 0.15·Δy_peak) (assignment rule, linearised).
3. Keep the GLE69 increase as real physics. Correct only the instrument-induced component, and show raw and corrected curves overlaid.
4. Interpolate GPS gaps along the track, and flag the interpolated rows.

**Pitfalls:**
- The vendor calibration can be off by 10–30 % [4].
- The low-gain MCA non-linearity makes a bump at about 20 keV/µm [5]. A bad merge point does the same [2].
- The top channel collects overflow [5].
- Alpha-peak values in the literature range from 81.72 (1 µm convention) to 137 or 152.5 keV/µm [3,6]. Use the assignment's 129.

**Judges will check** that we separate physics (GLE) from instrument faults, that every correction is documented and reversible, and that the plots compare raw and corrected data.

## Task 4: run HWK2DAT and SPECT2 in an emulator

**Commands.** Neither has been run yet; neither dosbox nor wine is installed on the dev machine.
- DOSBox-X [D]: `dosbox-x -silent -time-limit 120 -c "mount c /abs/dir" -c "c:" -c "hwk2dat E1906211.222>CAL.HW2" -c "spect2 t <d1> <t1> <d2> <t2> E1906211.222>CAL.SP2"`. Here `-silent` implies `-exit`.
- dosemu2 alternative [D]: `dosemu -K /abs/dir -E "hwk2dat E1906211.222>CAL.HW2"`. This needs `system -e` in autoexec.
- Keep file names 8.3. Redirect output inside DOS so the file appears in the mounted directory.

**Merging the two MCAs.** Every pulse is counted in both MCAs, so do not concatenate them. Pick a transition y* in the overlap (0–25.6 keV/µm) where the cumulative counts agree, Σ_{y≤y*} n_hi = Σ_{y≤y*} n_lo [2,3]. Ma reports a typical y* of about 21 keV/µm (channel 210) [2]. Above y*, take the low-gain bins and keep each bin's own Δy when normalising.

**Cumulative dose** is the running Σ of D per minute, with dead-time correction applied.

**Judges will check:** reproducibility (a single script), no step at the join, and that the axes say y·d(y) on log y.

## Task 5: decode the raw `E0001011.200` without vendor tools

**Method.**
- Reverse-engineer the binary using the Task 4 outputs as ground truth. The same file was decoded into `task1`, giving known per-minute cpm, D and H.
- Search for 256- and 1024-element integer arrays per record. Confirm a candidate decode by matching Σn to cpm and 0.204/d²·Σyn to D.
- No public format specification was found (unverified that none exists).

**Outputs.**
- D-rate and H-rate against time.
- The merged spectrum.
- The cumulative dose for y > 25.6 keV/µm, computed as 0.204/d²·Σ_{y>25.6} yn. This uses low-gain bins only, which avoids double counting.
- Optionally, finer user-selected bins: the mentor asked for this (`knowledge-base/tema2_summary.md`).
- Bonus: run the same pipeline on `D2103241.243` and compare.

**Pitfalls:**
- Bin centres must be (i − 0.5)·Δy. This matches `hawk2.tab` (obs).
- Noise in the first few high-gain channels: extrapolate flat in y·n(y) [3], or linearly [4]. The threshold is about 0.5 keV/µm [2].
- Pileup is negligible at flight rates [12].

**Judges will check:** agreement with vendor D and H within a few percent, unit tests against Task 4 numbers, and clear documentation of the decoding.

## Format search (2026-12-04): is the HAWK binary layout documented anywhere?

No public specification was found. Searched:
- Kaitai Struct: `kaitai-io/kaitai_struct_formats` and `kaitai-io/kaitai_struct`, issues and PRs for TEPC, HAWK, dosimeter, Far West, radiation, MCA. No hits.
- ImHex-Patterns, SandiaLabs SpecUtils (cloned and grepped), lbl-anp/becquerel, the libmagic database, PRONOM and the Archive Team wiki. No hits.
- GitHub code search for `HawkData`, `HWK2DAT`, `hawk2.tab`, `REM500` and "Far West Technology". No hits. The search was cut off by the API rate limit.

What turned up:
- **[ODZ-UJF-AV-CR/HAWK_TEPC](https://github.com/ODZ-UJF-AV-CR/HAWK_TEPC)** is the dosimetry department of the Nuclear Physics Institute, Czech Academy of Sciences, probably the mentor's lab. It has Cs-137, Cm-244 and Cf-252 calibration scripts from 2023, no license, and no issues. They parse the **text** output of `SPECT2.EXE` (`*.SP2`), not the binary.
  - The parser gives the spectrum layout:
    - a high-gain MCA of 256 channels at 0.1 keV/µm per channel;
    - a low-gain MCA of 1024 channels at 1.5 keV/µm per channel;
    - the two are joined as high channels 0–255 plus low channels from 18 onward.
  - That join near 25.5–27 keV/µm is the "two-MCA joint". It suggests what to look for in the binary spectrum records: a 256-element array followed by a 1024-element array.
  - Kákona's thesis (`ujf.cas.cz/.../kakona_thesis.pdf`) gives the datasheet as 256 / 1024 channels over 0–25.6 and 0–1024 keV/µm, which means 1.0 keV/µm per low-gain channel. That disagrees with the script's 1.5, so ask the mentor.
- **The vendor tools are in `assignments/2/`.** `HWK2DAT.EXE` (33 kB) and `SPECT2.EXE` (18 kB) are MZ DOS executables.
  - The "Runtime error" string with its digit table looks like a Turbo Pascal runtime (unverified).
  - The strings include the record tags `[BOD  ]`, `[TEXT ]` and `[ EOD ]`, the message "Version 2.0 Data File Ok", and "This file is not version 2.0 data format".
  - The vendor is Far West Technology. The Q table credits Tom Conroy and the REM500 table.
  - The converter contains the parser itself, so decompiling it (Ghidra handles 16-bit real-mode x86) is the most direct route to the layout. Running it in DOSBox gives ground truth.
  - (obs) Ask the mentor whether using the vendor EXE as a format reference is allowed for subtask 5 ("without the manufacturer's tools").
- **Binary headers.** `E0001011.200` and `E1906211.222` start with `0a 68|81 00 19 00 …` followed by the time and date as length-prefixed strings. `D2103241.243` starts directly with `ea 66` and has no time/date preamble.
