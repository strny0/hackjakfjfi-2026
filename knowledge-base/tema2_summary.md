# Téma 2 – TEPC data processing: mentor interview summary

**Source:** `tema2_ces_upraveno.txt` (cleaned transcript, Czech)
**Speakers:** Stepan Pressl, Assigner (hackathon mentor, radiation physicist)
**Length:** ~12.5 min

---

## 1. The problem

- The standard detector is a **TEPC** (tissue-equivalent proportional counter): a gas-filled chamber whose cathode is the outer shell and whose anode is a thin wire in the middle. A high voltage and the wire geometry create avalanche ionization, which amplifies the signal from just a few electrons. *(06:19–07:04)*
- The original detectors had a **built-in transuranium alpha source**. You could switch it on during a measurement to check and recalibrate the detector. *(02:10–02:49)*
- Transuranium sources are now **banned internationally**. The last of those detectors are going out of service, but **a lot of data** from them already exists. *(02:50–03:27)*
- The only way to read the data is a **closed program from the 1990s**. It was written to output a few simple quantities, and the vendor kept parts of the processing secret. *(02:50–03:27)*
- The lab has **partly reverse-engineered** it. That's enough for their current work, but the data could give a lot more. *(03:28–03:55)*

## 2. The goal

- Build an **open tool that gets more out of the existing raw data** than the vendor's program does. *(04:01–04:45)*
- The value is **scientific, not financial**. A few specialist teams care about this. *(03:28–03:55)*
- Nobody has done it yet because it's a small community. *"You have the chance to be the first in this area."* *(04:21–04:35)*
- The mentor agreed with this summary: *"run analytics on the data and pull out more than the old program gives."* *(04:35–04:45)*

### The specific gap he named

- The vendor's software splits radiation into **two groups at one fixed threshold of 25 keV/µm**: low-ionizing below it, densely ionizing above it. *(05:27–05:56)*
- That split is **too coarse**. The lineal-energy spectrum is known to have much finer structure, and researchers want to **choose their own, finer bins**. *(05:27–05:56)*

## 3. What the tool has to output *(04:52–05:25)*

| Quantity | Notes |
|---|---|
| Lineal energy *y* | Energy deposited in the detector volume. Describes ionization density, and so radiation quality |
| Absorbed dose *D* | Standard radiation-protection quantity |
| Dose equivalent *H* | Standard radiation-protection quantity |
| Rates of *D* and *H* | How they change over time |
| Breakdown by radiation quality | Finer than the fixed 25 keV/µm split |

**How the data is made:** the raw signal is an electrical pulse (a voltage). It is converted to these quantities using the detector geometry and the gas pressure. *(07:04–07:28)*
**Tissue equivalence:** the gas-to-tissue conversion relies on the **Fano theorem**. The same principle could simulate other materials, such as a microprocessor, if you used a suitable wall and fill gas. *(00:19–01:50)*

## 4. Real-world use case (for the pitch)

- **Aircrew dosimetry.** In Europe, pilots and cabin crew get cosmic-radiation dose at altitude. They aren't classed as radiation workers, but after a high-dose event they are advised to avoid flying for a while. *(07:57–08:59)*
- These events (e.g. solar storms) **can't be predicted**, so the only option is a precise onboard detector that shows who actually got how much. *(07:57–08:59)*
- The dose is tracked for the **crew, not the aircraft**. *(09:06)*
- **Context:** radiation isn't spread evenly. Earth's and the Sun's magnetic fields interact, there are local anomalies such as the South Atlantic Anomaly, and levels change with altitude and over time. *(09:17–10:06)*
- **Satellites and LEO:** measuring there is possible in principle, but there's no strong practical driver. Satellites are cheap to replace, and their wear-out is already estimated. *(11:10–11:38)*

---

## 5. Proposed implementation

> This section is our own suggestion, not something from the interview. It follows standard TEPC microdosimetry methods.

1. **Data ingestion.** First get sample raw files, the file format and the old software's outputs for the same measurements. Those outputs are the ground truth.
2. **Parser and reverse engineering.** Decode the format into pulse-height spectra or event lists with time stamps. This is where AI helps most. Build on the lab's existing reverse-engineering notes.
3. **Calibration.** Convert channel to lineal energy *y* (keV/µm). Use the alpha-source peak when it was on, and otherwise a feature of the spectrum itself such as the proton edge. Apply the Fano/tissue-equivalence correction using gas pressure and geometry.
4. **Physics core.**
   - Distributions *f(y)* and *d(y)*
   - *D* = Σ energy deposited / mass of the simulated tissue
   - *H* = ∫ *Q(y)·d(y)* d*y*, with a standard *Q(y)* relation such as ICRU 40 or ICRP 60
   - Rates over time
5. **Validation.** Reproduce the vendor's numbers to within tolerance. Without that, nobody will trust the new outputs.
6. **What's new:**
   - Bins and thresholds the user can set
   - Spectrum decomposition (photon, electron, proton and heavy-ion parts)
   - Automatic detection of high-dose events in the time series
   - Dashboard: spectrum, dose-rate timeline, and a comparison with the old 25 keV/µm split
7. **Stretch goal.** Simulate silicon instead of tissue by changing the wall or gas, as the mentor mentioned at 01:28. This links to electronics and space.

## 6. Open questions for the mentor or organizers

- [ ] Sample datasets: which detector and software they come from
- [ ] The old software's outputs for the same files
- [ ] File format documentation and the lab's reverse-engineering notes so far
- [ ] Detector geometry, gas type and pressure
- [ ] Which finer *y*-bins they actually care about
- [ ] What counts as "done" for the jury

## 7. Places in the transcript to check against the recording

| Time | Marked text | Likely meaning |
|---|---|---|
| 00:19 | [?kritickou?] úroveň | critical level (the original said "vědecký") |
| 07:19 | [?toho ptání?] | unclear |
| 09:41 | [?dokázat?] v oscilacích | "projevovat" |
| 11:10 | [?dostřihovat?] z toho signálu | signal dropouts |
