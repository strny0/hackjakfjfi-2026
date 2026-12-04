#import "template.typ": *
#show: report.with(
  title: "Task 2: HAWK TEPC flight data",
  subtitle: "Tissue-equivalent proportional counter, Düsseldorf → New York, 20 Jan 2005, during the GLE 69 solar storm",
)

== Motivation chain
#chain(
  why: [Aircrew dose from cosmic radiation must be assessed under EU rules (#link("https://eur-lex.europa.eu/eli/dir/2013/59/oj")[Directive 2013/59/Euratom], Art. 35) require it to be assessed. A TEPC is the reference instrument on board: it measures the spectrum of energy deposits (lineal energy $y$), from which both dose and radiation quality follow. Labs hold large archives of such flight data.],
  problem: [HAWK data is locked in a binary format that only 1990s DOS tools can read. Those tools split the spectrum at one fixed value (25.6 keV/µm), which the mentor calls too coarse for research. Instrument faults (high voltage, temperature) shift the gain; per the assignment, moving the 129 keV/µm calibration peak by 1 keV/µm changes dose by about 15 %.],
  ours: [An open Python decoder for the raw files, a pipeline that flags and corrects instrument faults, and user-chosen lineal-energy bins. The mentor says nobody has done this yet: "you have the chance to be the first in this area" (translated).],
)

== What the data already shows
#figure(image("figures/t2_gle.png", width: 100%),
  caption: [Parsed subtask 1 log (`task1`). The dose-equivalent rate rises about 600-fold during GLE 69, peaking at about 110 µSv/h near 69° N. In the same window the detector temperature jumps to 33 °C and the high voltage steps by 5 V. Separating the storm from instrument faults is the core of subtask 3.])

Problems that the data hides, found while parsing:
- *The E/W flag is stuck on W.* Read literally, the track starts in the Atlantic; corrected, it starts at 6.2° E near Düsseldorf.
- *The flight log looks synthetic.* Outside the storm the dose rate is about 0.1 µGy/h at 11 km and on the ground alike. The PARMA model (the code behind EXPACS) gives 2.5 µGy/h and 6.8 µSv/h at cruise, 15× and 37× more, and the count rate does not follow altitude either, so no unit misreading explains it. The storm also starts 8 min before any neutron monitor sees GLE 69 and ends by 07:55, while the Nain monitor about 170 km away still reads +98 %. The track speed reaches about 2400 km/h.
- *`task1` is not the vendor tool's output for `E0001011.200`.* We ran HWK2DAT and SPECT2 under the emu2 DOS emulator. The binary is 390 ground records dated 01JAN00 with no GPS fix, and its firmware line reads `Hawk2 2.11 15Aug05`, seven months after the flight; `task1` reads `2.10 15Aug04`. A decoder must be checked against the vendor tools' output, not against `task1`.
- *"Local Time" is UTC*, within ±2 min, by cross-correlation with neutron monitors.
- *Mean quality factor $overline(Q) approx 21$ at the peak* (1.1 before it). That is too high for solar protons and may be an injected fault.
- *Units switch mid-file* (nSv → µSv), and 46 rows have no GPS fix.

== Assessment
#verdict(competition: 3, wow: 4, clarity: 3,
  note: [AI lowers the barrier of the binary and DOS subtasks, but not the need to prove the decoder right. Judged on clarity, practicality and creativity; documentation counts more than the numbers.])

*Competition.* Medium. 4 of the 15 teams in the survey declared this task, more than we expected. With AI, reverse engineering and a DOS emulator are within reach of any team, so we do not count on the barrier thinning the field.

*Edge.* Any team's AI can write a decoder that runs. The edge is proof that it is right:
- First open HAWK decoder, validated against the vendor tools' numbers within tolerance, with the comparison shown. We already run both DOS tools headless and have their per-record values and per-minute spectra as a reference (`docs/research/2/validation.md`); exact checks include counts per minute = Σ high-gain = Σ low-gain.
- Custom lineal-energy bins and $y d(y)$ spectra per flight phase, which the mentor named as the missing capability.
- A data-quality report that catches the stuck E/W flag, the altitude mismatch and the $overline(Q)$ anomaly before anyone presents them as physics.

*Questions for the mentor.*
+ Is the flight log synthetic? Dose is 15–37× below the PARMA model at cruise, and the storm ends while neutron monitors still read +98 %.
+ Is $overline(Q) approx 21$ during the storm real or an injected fault?
+ Is any documentation of the binary record layout available? We have decoded the framing of the first 177 records.
+ The low-gain MCA bin width: SPECT2's two output formats say 1.0 and 1.5 keV/µm. Which is right?
+ The bonus file `D2103241.243` is an older v1 format that both vendor tools refuse. Is there any documentation for it?

== Key sources
- Matthiä et al. 2009, aircrew dose during GLE 69: #doi("10.1029/2009JA014125", "10.1029/2009JA014125")
- Taylor et al. 2002, portable TEPC in flight: #link("https://www.mssl.ucl.ac.uk/cosrad/Website/Publications/rpdp2002991_4435.pdf")[MSSL PDF]
- Kákona et al. 2021, AIRDOS onboard dosimeter: #doi("10.1088/1748-0221/16/03/T03006", "10.1088/1748-0221/16/03/T03006")
- Reference models for comparison: #link("https://phits.jaea.go.jp/expacs/")[EXPACS], #link("https://www.faa.gov/data_research/research/med_humanfacs/aeromedical/radiobiology/cari7")[CARI-7]
- Notes and formulas ($D = 0.204 slash d^2 sum y_i n_i$, ICRP 60 $Q(y)$): `docs/research/2/findings.md`
