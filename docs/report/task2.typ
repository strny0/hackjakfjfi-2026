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
- *Outside the storm the dose rate does not follow altitude.* It is about 0.1 µGy/h at 11 km and on the ground alike; at cruise we would expect a few µGy/h. The data may be synthetic or rescaled.
- *Mean quality factor $overline(Q) approx 21$ at the peak* (1.1 before it). That is too high for solar protons and may be an injected fault.
- *Units switch mid-file* (nSv → µSv), and 46 rows have no GPS fix.

== Assessment
#verdict(competition: 3, wow: 4, clarity: 3,
  note: [AI lowers the barrier of the binary and DOS subtasks, but not the need to prove the decoder right. Judged on clarity, practicality and creativity; documentation counts more than the numbers.])

*Competition.* Medium. 4 of the 15 teams in the survey declared this task, more than we expected. With AI, reverse engineering and a DOS emulator are within reach of any team, so we do not count on the barrier thinning the field.

*Edge.* Any team's AI can write a decoder that runs. The edge is proof that it is right:
- First open HAWK decoder, validated against the vendor tools' numbers within tolerance, with the comparison shown.
- Custom lineal-energy bins and $y d(y)$ spectra per flight phase, which the mentor named as the missing capability.
- A data-quality report that catches the stuck E/W flag, the altitude mismatch and the $overline(Q)$ anomaly before anyone presents them as physics.

*Questions for the mentor.*
+ Is the data synthetic or rescaled? Dose does not follow altitude.
+ Is "Local Time" UTC?
+ Is $overline(Q) approx 21$ during the storm real or an injected fault?
+ Is any documentation of the binary record layout available? We have decoded the framing of the first 177 records.
+ If the DOS tools cannot be run, can subtask 4 be scored from our own decoder instead?
+ Should the bonus file `D2103241.243` share the decoder, or is it a different format?

== Key sources
- Matthiä et al. 2009, aircrew dose during GLE 69: #doi("10.1029/2009JA014125", "10.1029/2009JA014125")
- Taylor et al. 2002, portable TEPC in flight: #link("https://www.mssl.ucl.ac.uk/cosrad/Website/Publications/rpdp2002991_4435.pdf")[MSSL PDF]
- Kákona et al. 2021, AIRDOS onboard dosimeter: #doi("10.1088/1748-0221/16/03/T03006", "10.1088/1748-0221/16/03/T03006")
- Reference models for comparison: #link("https://phits.jaea.go.jp/expacs/")[EXPACS], #link("https://www.faa.gov/data_research/research/med_humanfacs/aeromedical/radiobiology/cari7")[CARI-7]
- Notes and formulas ($D = 0.204 slash d^2 sum y_i n_i$, ICRP 60 $Q(y)$): `docs/research/2/findings.md`
