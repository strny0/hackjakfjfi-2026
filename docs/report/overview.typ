#import "template.typ": *
#show: report.with(
  title: "Which task should we pick?",
  subtitle: "HackFJFI 2026 · overview of the four assignments · deadline Sat 5 Dec 23:59, finals Mon 7 Dec",
)

== The game
Prize and switching rules below are as relayed by the organisers to our team; `INFO.md` only says that each team chooses one task.

$N$ teams share 4 tasks, and $n_t$ teams pick task $t$. On each task the 4 best teams present, and one of them wins. All four prizes are equal, so a team's payoff is its chance to win its own task:
$ P("win") = P("top 4 of" n_t) dot P("win in the finals") $
For equally strong teams this is $1 slash n_t$. If every team chased the best odds, teams would move until the odds were equal everywhere, at $n_t approx N slash 4$. The real split will not be even. Clear rubrics and flashy topics pull in more than $N slash 4$ teams, and tasks with a high entry barrier get fewer.

Two levers follow. First, pick a task where few teams can produce a strong result, because only those teams compete with us for the prize. Second, have something in the 5-minute final that the other three finalists will not have.

*No commitment.* Teams can switch tasks freely and only deliver one by the deadline. Two consequences:
- Early popularity tells us little, because anyone can still move. What does not move is the barrier: a team cannot switch into Task 1 or 2 late in the day and still deliver a strong result. Barrier tasks therefore stay underfilled, while low-barrier tasks absorb late switchers.
- We can keep options open: prototype two tasks in parallel, then pick at a fixed decision point (for example Saturday morning) based on our own progress, mentor answers and what we hear from other teams.

== What we know of the split
There are $N = 24$ teams, so the even split is 6 per task. 15 teams answered an optional survey: *4, 4, 3 and 4* on Tasks 1–4. The other 9 include us (we have not picked a task), so 8 rivals are unaccounted for. Our odds if we join task $t$ are $1 slash (n_t + 1)$, where $n_t$ counts the other teams there:
#table(
  columns: (1fr, auto, auto, auto, auto),
  stroke: (x, y) => if y == 0 { (bottom: 0.6pt + ink2) } else { (bottom: 0.3pt + rule-c) },
  inset: (x: 5pt, y: 5pt),
  table.header([*Where the 8 unknown teams go*], [*T1*], [*T2*], [*T3*], [*T4*]),
  [Same mix as the survey], [14 %], [14 %], [18 %], [14 %],
  [Late teams favour low barriers (1, 1, 3, 3)], [17 %], [17 %], [14 %], [12 %],
)
The field is already close to the even split, so the counts alone move our odds only between about 12 and 18 %. The survey also shows 4 teams each on Tasks 1 and 2, more than their barrier made us expect. Two things still separate the tasks: how many declared teams actually deliver a strong result (the barrier should thin Tasks 1 and 2 by Saturday), and how we compare to them in the finals.

== Decision matrix
#table(
  columns: (auto, 1fr, auto, auto, auto),
  stroke: (x, y) => if y == 0 { (bottom: 0.6pt + ink2) } else { (bottom: 0.3pt + rule-c) },
  inset: (x: 5pt, y: 6pt),
  table.header([*Task*], [*Entry barrier*], [*Competition*], [*Wow*], [*Clarity*]),
  [1 XRF painting], [X-ray spectroscopy; goal stated (materials, layer order) but no rubric], dots(3), dots(4), dots(2),
  [2 HAWK TEPC], [binary reverse engineering, DOS emulator, microdosimetry], dots(3), dots(5), dots(3),
  [3 Synthetic CT], [low: SimpleITK and scikit-image cover most of it], dots(3), dots(2), dots(4),
  [4 Hotspots + AR], [low for analysis; AR is web work many teams can do], dots(4), dots(4), dots(5),
)
#text(8.5pt, fill: ink2)[Competition: 5 = many teams expected (bad for us). Wow and clarity: 5 = good. Competition combines the survey with our guess about late teams; the other scores are our judgement from the assignments, mentor notes and a first pass through the data.]

== Current leaning (not a decision)
*Task 2, with Task 1 as the alternative.*
- The survey removed Task 2's head start on numbers: it has as many declared teams as Tasks 1 and 4. What remains is the highest barrier, which should cost declared teams more than it costs us, and the clearest wow: the mentor names an open HAWK decoder with custom lineal-energy bins as something nobody has. We have already parsed the log, found the GLE 69 storm, four data-quality traps and the framing of the binary records.
- Task 1 has a similar barrier, and the mentor's goal (the order of paint layers) matches the task author's own method (depth from line ratios). Its weakness is the missing rubric.
- Task 3 has the fewest declared teams, but a low barrier invites late switchers and its output (a metrics table) gives little to stand out with in the finals. Task 4 is the most fun and the most likely to draw the 8 undeclared teams.

One finding per task that most teams will miss:
#table(
  columns: (auto, 1fr),
  stroke: (x, y) => (bottom: 0.3pt + rule-c), inset: (x: 5pt, y: 5pt),
  [1], [Ar K from air sits on Ag L (2.96 vs 2.98 keV): an Ag map built from a window is partly an air map. The painting also carries Ag and Au, likely metal leaf.],
  [2], [The E/W flag is stuck on W, so the flight really starts near Düsseldorf. Dose does not follow altitude, so the data may be synthetic.],
  [3], [Every sCT is missing 38–62 axial slices. Without a coverage mask, MAE ranks cropping, not image quality.],
  [4], [The 100 µSv/h isoline does not exist, and Ir-192 and Co-57 windows light up only from Cs-137 scatter.],
)

== Ask the organisers before committing
+ Can the survey be repeated on Saturday morning, at our decision point?

Fixed dates from `INFO.md`: submit by push to `main` by Sat 5 Dec 23:59; finalists announced Sun 6 Dec 16:00; final slides (PDF) due Sun 23:59.

Per-task questions for the mentors are in each task document. Research notes and paper lists are in `docs/research/<task>/`.
