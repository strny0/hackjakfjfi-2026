#import "template.typ": *
#show: report.with(
  title: "Which task should we pick?",
  subtitle: "HackFJFI 2026 · overview of the four assignments · deadline Sat 5 Dec 23:59, finals Mon 7 Dec",
)

== The game
The technical review sends *four teams per task* to the finals. If $N$ teams work on a task, a random one of them reaches the finals with probability about $min(1, 4 slash N)$. The finals are a 5-minute talk plus 5 minutes of questions, so the second lever is a result that the jury remembers.

Other teams reason the same way, so the stable choice is not simply "the least popular task". It is the task whose entry barrier we can cross and most teams cannot, so the crowd cannot follow.

== Decision matrix
#table(
  columns: (auto, 1fr, auto, auto, auto),
  stroke: (x, y) => if y == 0 { (bottom: 0.6pt + ink2) } else { (bottom: 0.3pt + rule-c) },
  inset: (x: 5pt, y: 6pt),
  table.header([*Task*], [*Entry barrier*], [*Competition*], [*Wow*], [*Clarity*]),
  [1 XRF map], [X-ray spectroscopy; open scope with no rubric], dots(2), dots(4), dots(1),
  [2 HAWK TEPC], [binary reverse engineering, DOS emulator, microdosimetry], dots(1), dots(5), dots(3),
  [3 Synthetic CT], [low: SimpleITK and scikit-image cover most of it], dots(4), dots(2), dots(4),
  [4 Hotspots + AR], [low for analysis; AR is web work many teams can do], dots(5), dots(4), dots(5),
)
#text(8.5pt, fill: ink2)[Competition: 5 = many teams expected (bad for us). Wow and clarity: 5 = good. All scores are our judgement from the assignments, mentor notes and a first pass through the data.]

== Recommendation
*Task 2 first, Task 1 as the fallback.*
- Task 2 has the highest barrier and the clearest wow: the mentor names an open HAWK decoder with custom lineal-energy bins as something nobody has. We have already parsed the log, found the GLE 69 storm, four data-quality traps and the framing of the binary records.
- Task 1 has a similar barrier and an idea that comes from the task author's own work (relief from line ratios). Its weakness is the missing rubric.
- Tasks 3 and 4 have the most explicit rubrics, which is why we expect them to be crowded. Task 4 is the most fun, but reaching its finals means beating the largest field.

One finding per task that most teams will miss:
#table(
  columns: (auto, 1fr),
  stroke: (x, y) => (bottom: 0.3pt + rule-c), inset: (x: 5pt, y: 5pt),
  [1], [Ar K from air sits on Ag L (2.96 vs 2.98 keV): an Ag map built from a window is partly an air map.],
  [2], [The E/W flag is stuck on W, so the flight really starts near Düsseldorf. Dose does not follow altitude, so the data may be synthetic.],
  [3], [Every sCT is missing 38–62 axial slices. Without a coverage mask, MAE ranks cropping, not image quality.],
  [4], [The 100 µSv/h isoline does not exist, and Ir-192 and Co-57 windows light up only from Cs-137 scatter.],
)

== Ask the organisers before committing
+ How many teams are registered, and can we see the current task split?
+ Is the final ranking per task or across all tasks?
+ Can a team change task after registration?

Per-task questions for the mentors are in each task document. Research notes and paper lists are in `docs/research/<task>/`.
