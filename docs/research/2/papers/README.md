# Task 2 (Aviation Microdosimetry): annotated bibliography

Every entry below was opened and read, at least in the parts cited. PDFs are stored next to this file and are gitignored (`docs/research/**/papers/*.pdf`). Run `ls` here to see them.

The status line for each entry is one of these:
- **PDF saved**: open access; the file is in this folder.
- **web page only**: the page was read, but the PDF was blocked.
- **paywalled**: not available to us.

Anything marked "(unverified)" was not confirmed in a primary source.

## A. HAWK instrument: hardware, MCAs, calibration

**1. Far West Technology Inc., "HAWK" TEPC Environmental Monitor Model FW-AD1, Data Sheet (2010).**
- URL: https://www.fwt.com/detector/fw-ad1ds.htm
- Status: web page only (official vendor page).

Takeaways:
- Detector: sealed spherical TEPC, 12.5 cm diameter, A-150 wall 0.21 cm (144 mg/cm²), propane at 7 torr, 2 µm simulated site.
- MCA: 2 channels. One has 1024 channels covering 0–1024 keV/µm; the other has 256 channels covering 0–25.6 keV/µm. The page shows units as "keV/mm"; this is almost certainly a µ→m encoding error.
- MCA dead time is shown as "64 mSec". This is probably 64 µs, for the same encoding reason (unverified). It matches the 6.42×10⁻⁵ coefficient in Ma 2021.
- Software runs on ROM-DOS and stores data on compact flash. An optional GPS records GMT, latitude, longitude and altitude. LET spectra are recorded every minute.

Use for our task: the authoritative hardware constants for Tasks 4 and 5 (channel counts, ranges, cavity diameter, dead time).

**2. Ma, H. (2021). *Application of Tissue Equivalent Proportional Counter (TEPC) in Intercalibration with NaI(Tl) Spectrometer.* MSc thesis, Carleton University, Ottawa.**
- File: `ma2021_hawk-tepc-calibration-thesis.pdf`
- Status: PDF saved.

Takeaways (best open HAWK reference):
- Sec. 2.1: HAWK 2/3, operated at −671 V. The cavity is 4.95″ diameter, with an A-150 wall of 0.21 cm and propane at 7 Torr (2 µm site). A full spectrum is stored every minute.
- MCA layout: "high LET" has 1024 channels at 1.5 keV/µm each, up to 1535.25 keV/µm. "Low LET" covers up to 25.6 keV/µm at 0.1 keV/µm per channel. The manufacturer calibration uncertainty is about 5 %.
- Eq. 21: `D[Gy] = (0.204/d²)·Σ yᵢ n(yᵢ)`, with d the cavity diameter in µm (1.27×10⁵ µm). Eq. 22: `H = (0.204/d²)·Σ q(yᵢ) yᵢ n(yᵢ)`, with q = ICRP 60 Q(L). Eqs. 27–28 give the Poisson errors.
- Eq. 31: dead-time factor `1/(1 − 6.42×10⁻⁵·n)`, with n in counts per second. This is the HAWK manual formula. The maximum rate is 1000 cps.
- Spectrum merge (Sec. 3.2.1): choose a transition channel where the cumulative counts from 0 up to that channel are equal in both MCAs. The typical choice is channel 210 ≈ 21.05 keV/µm (FWT 2010). A poor choice produces split or double peaks.
- Calibration uses the proton and electron edges, with a Fermi fit `i·d(i) = A/(1+exp(B(i−C)))`. The markers are i_flex = C, i_δδ = C + ln(2+√3)/B and i_TC = C + 2/B; in the thesis, Eq. 35 prints i_TC as "B + C", but C + 2/B reproduces its Table 1 (90.4 + 2/0.116 = 107.6). The threshold is 0.5 keV/µm, and Sec. 3.3 covers extrapolation below it.

Use for our task: the core recipe for Tasks 4 and 5 (merge, D and H sums, dead time, edge calibration).

**3. Green, Lewis, Bennett, Pierre, Cousins (1999). "Commercial Aircrew Radiation Dosimetry using a Tissue Equivalent Proportional Counter." *20th Annual Conference of the Canadian Nuclear Society*, Montreal, 30 May–2 June 1999.**
- File: `green1999_aircrew-tepc-dosimetry.pdf`
- Status: PDF saved.

Takeaways:
- Instrument: an FWT TEPC with a 12.70 cm sphere and a 2.13 mm A-150 wall, filled with 7 torr propane (2 µm site). It has two 256-channel gain sections: high gain at 0.1 keV/µm per bin (0–25 keV/µm) and low gain at 5 keV/µm per bin (up to 1275 keV/µm).
- Merge rule (quoted): "the integral count up to a given value of y is equal in both the high-gain and low-gain segments."
- Noise handling: the first 4 high-gain channels are noise, so y·n(y) there is set equal to the maximum value, usually channel 5. This extrapolates the spectrum to zero.
- Equations: f(y), y_F, d(y) = y f(y)/y_F, y_D and Q̄ = ∫q(y)d(y)dy, plus `D = 0.204/d²·Σ yᵢnᵢ`. Using ICRP 60 Q(L) instead of ICRU 40 q(y) lowers H by about 3 %.
- Calibration: built-in Cm-244 source. The calculated value is ε = 183 keV, giving y = 137 keV/µm. The measured peak is about 152.5 keV/µm (channel 30, low gain). It is checked before and after each measurement.

Use for our task: an independent confirmation of the merge rule and the dose formula. It also shows that the alpha-peak value depends on the instrument (the assignment says 129).

**4. Taylor, Bentley, Conroy, Hunter, Jones, Pond, Thomas (2002). "The evaluation and use of a portable TEPC system for measuring in-flight exposure to cosmic radiation." *Radiat. Prot. Dosim.* 99(1–4):435–438.**
- URL: https://www.mssl.ucl.ac.uk/cosrad/Website/Publications/rpdp2002991_4435.pdf
- File: `taylor2002_portable-tepc-inflight.pdf`
- Status: PDF saved.

Takeaways:
- Prototype HAWK with two MCA cards: about 2–1000 keV/µm (1024 channels) and about 0.4–17 keV/µm (256 channels). Data are stored every minute.
- Dose below 0.4 keV/µm is estimated by linear extrapolation. Q(L) follows ICRP 60.
- The vendor software was found to read about 1.17× too high, and the proton edge sat at 150 instead of 136 keV/µm (a further ×1.12). The CERF calibration factor was 1.30, with about 10 % systematic uncertainty.
- Thermal neutrons are about 50 % attenuated by the steel shell. CARI-6 under-predicts by about 22 %.

Use for our task: the vendor's absolute calibration can be off by 10–30 %, which is a strong argument for alpha or edge-based recalibration (Task 3).

**5. Taylor, Bentley, Hunter, Iles, Jones, Pond, Thomas (c. 2003; year inferred from its reference list, unverified). "The measurement and interpretation of microdosimetric spectra recorded on commercial flights from London." MSSL/NPL.**
- File: `taylor2003_commercial-flights-microdosimetric-spectra.pdf`
- Status: PDF saved.

Takeaways:
- Commercial HAWKs (#006–#011) show a peak artifact at about 20 keV/µm. It comes from MCA non-linearity in the low-gain-range segment and can be corrected by adjusting Q over that region.
- Below 10 keV/µm the commercial units record about 30 % less H than the prototype, because of a higher LLD and worse signal-to-noise. Q̄ is 2.70 (commercial) vs 2.23 (prototype).
- Spectral regions:
  - below 10 keV/µm: electrons/muons
  - 10–150 keV/µm: protons
  - 150–400 keV/µm: alphas
  - above 400 keV/µm: heavy recoils
  - Overflow above 1000 keV/µm goes to a single top channel.

Use for our task: in Task 3, flag the bump near 20 keV/µm and the top overflow channel as known artifacts.

**6. Fehrman, J.M. (2023). *Characterization of mixed linear energy transfer environments utilizing tissue-equivalent proportional counters.* MS thesis, Colorado State University.**
- File: `fehrman2023_mixed-let-tepc-thesis.pdf`
- Status: PDF saved.

Takeaways:
- Instrument: FWT LET-1/2 TEPC with a gravity-activated Cm-244 source (5.8 MeV, <0.3 µCi). Calibration uses LETα = 81.72 keV/µm, with the site defined as 1 µm (cites the FWT data sheet).
- The manufacturer attributed an artifact peak at channel 43 to the electronics.
- The thesis recommends recalibrating every 8 h.

Use for our task: shows the alpha calibration value depends on the site convention; follow the assignment's 129 keV/µm.

**7. Taylor, G.C. (2003). "Astrophysics and air travel." *Physics World*, April 2003, Physics in Action.**
- File: `taylor2003_physicsworld-tepc-aircrew.pdf`
- Status: PDF saved (the issue PDF also contains unrelated articles).

Takeaways:
- An accessible HAWK description: a cavity of about 12.5 cm with a 0.2 cm conducting TE-plastic wall and propane at about 0.01 atm.
- Explains why TEPCs are the reference instrument for aircrew dose.

Use for our task: background and figures for the documentation.

## B. Microdosimetry fundamentals and Q

**8. Dicello, J.F., Cucinotta, F.A. "Interpreting microdosimetric spectra." NASA JSC, posted 12-10-2012.**
- File: `dicello2012_interpreting-microdosimetric-spectra.pdf`
- Status: PDF saved.

Takeaways:
- y = ε/l̄. For a sphere, l̄ = 2d/3; by Cauchy, l̄ = 4V/S.
- For a sphere, z = (4/(πρd²))·y.
- Log-binned representation: dy = 2.303·y·d(log₁₀y). On a y·d(y) vs log y plot, equal areas mean equal dose fractions.

Use for our task: correct normalisation of the plotted spectra (Tasks 4 and 5).

**9. Papadopoulos, Kyriakou, Matsuya, Incerti, Daglis, Emfietzoglou (2022). "Microdosimetry Study of Proton Quality Factor Using Analytic Model Calculations." *Appl. Sci.* 12(18):8950.**
- DOI: 10.3390/app12188950
- Status: web page only (the PDF download was blocked).

Takeaways:
- ICRU 40 Q(y) for a 1 µm tissue sphere: `Q(y) = (5510/y)·[1 − exp(−5×10⁻⁵y² − 2×10⁻⁷y³)]` (Eq. 29).
- Q̄ = ∫Q(y)d(y)dy, with d(y) = (y/y_F)f(y).
- Also gives the ICRP 60 Q(L) piecewise function.

Use for our task: the exact constants for the Q(y) option in Task 5.

**10. Pierobon, Lunati, Wagner, Durante, Schuy (2025). "Hybrid Active-Passive Galactic Cosmic Ray Simulator: experimental implementation and microdosimetric characterization." arXiv:2509.13158 (v4, Feb 2026).**
- File: `pierobon2025_gcr-simulator-qy-ql.pdf`
- Status: PDF saved.

Takeaways:
- Kellerer–Hahn revision: `Q_y(y) = 0.3·y·[1+(y/137)^5]^(−0.4)` (Eq. 1a).
- ICRP 60 Q(L): 1 for L < 10 keV/µm; 0.32L − 2.2 for 10–100 keV/µm; 300/√L above 100 keV/µm.
- Q_y formally applies to d(y). Q_L needs LET, so using y in its place is an approximation.
- Instrument: FWT LET-1/2 TEPC (2 µm site) at three amplifier gains, with the spectra joined.

Use for our task: lets us offer two or three Q conventions and state which one the HAWK uses.

**11. Shinn, J.L., Wilson, J.W. "Chapter 10: TEPC Response Functions." NASA Langley (c. 2000; latest reference is 1999).**
- File: `shinn2003_tepc-response-functions.pdf`
- Status: PDF saved.

Takeaways:
- Lineal energy is related to LET only loosely. Using Q(y) = Q(LET) (as in Badhwar 1994) is an approximation.
- Gives the derived quality factor from the y-spectrum and the mean chord length.

Use for our task: a sentence to justify "y as LET surrogate" as a limitation in the documentation.

**12. Pierobon, Missiaggia, Cordoni, La Tessa (2025). "A novel methodology to estimate pileup effects and induced error in microdosimetric spectra." arXiv:2504.03899.**
- File: `pierobon2025_pileup-microdosimetry.pdf`
- Status: PDF saved.

Takeaways:
- Keeping the y_F error below 5 % needs pileup below 18±2 %. In their setup that corresponds to about 1.01×10⁴ pps.

Use for our task: at flight rates (≤ about 20 cps in task1) pileup is negligible, and only the dead-time factor matters.

## C. In-flight TEPC measurements, aircrew codes and GLE 69

**13. Bentley, Iles, Jones, Hunter, Taylor, Thomas (c. 2001). "Monitoring cosmic radiation on aircraft." MSSL.**
- File: `bentley2001_monitoring-cosmic-radiation-aircraft.pdf`
- Status: PDF saved.

Takeaways:
- HAWK spectra are recorded per minute on flash card. GPS, altitude and flight data are merged afterwards.
- It shows the Bastille Day 2000 SPE and the Forbush decrease in flight data.

Use for our task: a precedent for Task 2 (time series with position) and for separating real solar events from instrument faults.

**14. Iles, Jones, Bentley, Hunter, Taylor, Thomas, Harra, Coates (c. 2001). "The effect of solar particle events at aircraft altitudes." ESA Space Weather Workshop (ESTEC).**
- File: `iles2001_solar-particle-events-aircraft.pdf`
- Status: PDF saved.

Takeaways:
- More than 200 Virgin Atlantic flights from January 2000, using an FWT TEPC with one-minute records.
- Compares flight doses during and after the 14 July 2000 X-class flare and SPE.

Use for our task: an example of how to present an SPE-affected flight.

**15. Beck, Bottollier-Depois, Bütikofer, Flückiger, Fuller, Klein, Latocha, Mares, Matthiä, Rühm (2021). *EURADOS Report 2021-03: Comparison of Codes Assessing Radiation Exposure at Aviation Altitudes in Case of Solar Particle Events.***
- DOI: 10.12768/zmq7-bv59
- ISBN: 978-3-943701-27-2
- File: `beck2021_eurados-2021-03-spe-codes.pdf`
- Status: PDF saved.

Takeaways:
- GLE69 (20 January 2005) is "the best-observed strong GLE in history". Polar neutron monitor increases were about 3000 % at McMurdo, 4500 % at Terre Adélie and more than 5000 % at the South Pole. There was extreme N–S anisotropy in the first ~30 min; increases stayed above 10 % for about 7 h.
- At 250 g/cm² (about 10.5 km), the calculated effective dose rate near 70°S 135°E was about 5000 µSv/h for some minutes, versus about 10 µSv/h near the North Pole.
- Code-to-code spread for GLE69 is up to 50 % (versus about 30 % for GLE42). Codes can differ by up to 10× on a single flight.
- Appendices 3 and 4 hold GLE69 flight data and literature.

Use for our task: a citable framing that the task1 spike is GLE69, is real, and is large.

**16. Bottollier-Depois, Beck, Latocha, Mares, Matthiä, Rühm, Wissmann (2012). *EURADOS Report 2012-03: Comparison of Codes Assessing Radiation Exposure of Aircraft Crew due to Galactic Cosmic Radiation.***
- ISBN: 978-3-943701-02-9
- File: `eurados2012_report-2012-03-gcr-codes.pdf`
- Status: PDF saved.

Takeaways:
- For GCR, codes agree with each other within about 20 % of the median.
- Comparisons of measured and calculated doses also agree within about 20 %.

Use for our task: tolerance for comparing our H*(10) with CARI-7 or EXPACS (optional).

**17. Moraal, Caballero-Lopez, McCracken (2015). "The cosmic-ray ground-level enhancements of 29 September 1989 and 20 January 2005." *Proc. 34th ICRC*, PoS(ICRC2015)046.**
- arXiv: 1610.04635
- File: `moraal2015_gle-1989-2005.pdf`
- Status: PDF saved.

Takeaways:
- GLE69 is the largest "prompt" (impulsive) GLE. GLE42 is the largest gradual GLE.
- Over the first 12 h after onset, GLE42's fluence was 1.53× that of GLE69.

Use for our task: one line of physical context for the very fast rise in task1.

**18. Kákona et al. (2021). "AIRDOS — open-source PIN diode airborne dosimeter." *JINST* 16 T03006.**
- DOI: 10.1088/1748-0221/16/03/T03006
- File: `kakona2021_airdos-pin-dosimeter.pdf`
- Status: PDF saved.

Takeaways:
- A NPI CAS / CTU FJFI group flew a HAWK FW-AD1 alongside AIRDOS and compared it with CARI-7.
- PRG–AGP: HAWK 9.4 µSv vs CARI-7 8.7 µSv (+8 %). AGP–PRG: 8.1 vs 7.6 µSv (+6.6 %).
- Overall HAWK uncertainty is about 10 %.

Use for our task: likely the organisers' group. Comparing with CARI-7 is a sound validation step.

**19. Gersey, Wilkins, Atwell, Tobiska, Mertens (2012). "Tissue Equivalent Proportional Counter Microdosimetry Measurements Aboard High-Altitude and Commercial Aircraft." AIAA 2012-3636.**
- DOI: 10.2514/6.2012-3636
- File: `gersey2012_tepc-high-altitude-aircraft.pdf`
- Status: PDF saved (author upload on ResearchGate).

Takeaways (abstract and methods only read):
- A "Hawk style" TEPC (5″ sphere, 1.9 mm A-150 wall, 2 µm site) flew on ER-2, KC-135 and commercial aircraft.
- Measured y range: 0.4–1024 keV/µm. f(y) vs y were converted to D and H.

Use for our task: a secondary example of HAWK flight analysis.

## D. Tools and documentation

**DOSBox-X: command-line options.** Source: the man page `contrib/linux/dosbox-x.1` and `src/gui/sdlmain.cpp` / `src/shell/shell.cpp` in github.com/joncampbell123/dosbox-x, read via Context7.
- `-c "cmd"` adds a command to AUTOEXEC. You can give up to about 10 of them, and they run after the `[autoexec]` section of the config.
- `-exit` appends `exit` to AUTOEXEC.
- `-silent` uses dummy audio and video and implies `-exit`, so it is suitable for headless runs.
- `-time-limit` sets a kill timer.

Use for our task: Task 4 batch wrapper.

**dosemu2.** Source: README and `man/dosemu.bin.1.in` in github.com/dosemu2/dosemu2, read via Context7.
- `dosemu -K <unix_dir> -E "<dos_cmd>"` runs the command and exits.
- `-E` requires `system -e` in autoexec.bat.

Use for our task: a Linux-native alternative to DOSBox for Task 4.

**FAA CARI-7 / CARI-7A.** URL: https://www.faa.gov/data_research/research/med_humanfacs/aeromedical/radiobiology/cari7 (page opened).
- Computes effective dose from GCR along waypoint or geodesic routes, from 1958 onward.
- Runs from the command prompt and can be scripted through initialisation files.
- CARI-7A adds SPE models and custom spectra.

Use for our task: an optional comparison curve for Task 2 or 3.

**EXPACS (JAEA, PARMA model).** URL: https://phits.jaea.go.jp/expacs/
- The page was reached, but its text was unreadable (character-encoding problem), so no details are verified.
- The assignment names EXPACS as optional integration.

## E. Leads seen only in search snippets (NOT opened; do not cite without checking)

- Matthiä et al. (2009), *JGR* 114, doi 10.1029/2009JA014125. The snippet gives GLE69 dose rates of about 0.1 mSv/h at high northern latitudes at about 12 km.
- FAA report DOT/FAA/AM-05/14 (Copeland et al.). The snippet gives GLE69 peak rates of 140, 55 and 21 µSv/h at 60, 40 and 30 kft. The download returned HTML, so it was deleted.
- Beck et al. (2005), *Adv. Space Res.* 36:1627, doi 10.1016/j.asr.2005.05.035, "TEPC reference measurements at aircraft altitudes during a solar storm". Paywalled.
- DTIC ADA548784 (HAWK-type TEPC report). The snippet gives the Cm-244 peak at 155 keV/µm. The download was HTML.
