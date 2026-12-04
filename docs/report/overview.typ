#import "template.typ": *
#show: report.with(
  title: "Which task should we pick?",
  subtitle: "HackFJFI 2026 · overview of the four assignments · deadline Sat 5 Dec 23:59, finals Mon 7 Dec",
)

== The game
Prize and switching rules below are as relayed by the organisers to our team; `INFO.md` only says that each team chooses one task.

$N$ teams share 4 tasks, and $n_t$ teams pick task $t$. On each task the 4 best teams present, and one of them wins. All four prizes are equal, so a team's payoff is its chance to win its own task:
$ P("win") = P("top 4 of" n_t) dot P("win in the finals") $
For equally strong teams this is $1 slash n_t$. If every team chased the best odds, teams would move until the odds were equal everywhere, at $n_t approx N slash 4$.

*Assume every team uses AI to the maximum.* Then unfamiliar topics stop deterring anyone: an AI walks any team through a binary format, a DOS emulator or X-ray line tables. Two things follow. Teams spread out evenly, and every team gets the same ideas from the same models; our own "clever" findings (the stuck E/W flag, Ar on Ag L) came from AI and will reach others too. What separates finalists is what AI cannot produce on its own:
+ *Proof against a reference.* Numbers checked against ground truth (vendor output, a standard sample, a hidden test set), not a demo that merely runs. Expert judges will probe exactly this.
+ *Physical work.* Field tests with real people, on site, in daylight.
+ *Information from people.* Mentor answers, and the transcripts we already have.
+ *Judgement and polish* in the 5-minute final.

*No commitment.* Teams can switch freely and deliver one task by the deadline. With AI, switching is cheap everywhere except where physical work is needed: a field test can only run in daylight, and sunset on Saturday is around 16:00. We keep two tasks open and decide at a fixed point (Saturday morning).

== What we know of the split
There are $N = 24$ teams, so the even split is 6 per task. 15 teams answered an optional survey: *4, 4, 3 and 4* on Tasks 1–4. The other 9 include us (we have not picked a task), so 8 rivals are unaccounted for. Our odds if we join task $t$ are $1 slash (n_t + 1)$, where $n_t$ counts the other teams there:
#table(
  columns: (1fr, auto, auto, auto, auto),
  stroke: (x, y) => if y == 0 { (bottom: 0.6pt + ink2) } else { (bottom: 0.3pt + rule-c) },
  inset: (x: 5pt, y: 5pt),
  table.header([*Where the 8 unknown teams go*], [*T1*], [*T2*], [*T3*], [*T4*]),
  [Same mix as the survey], [14 %], [14 %], [18 %], [14 %],
  [Late teams favour easier tasks (1, 1, 3, 3)], [17 %], [17 %], [14 %], [12 %],
)
The field is close to even, so counts alone move our odds only between about 12 and 18 %. The choice therefore rests on the second factor, $P("win in the finals")$: where we can show something the other finalists cannot.

== Decision matrix
#table(
  columns: (auto, 1fr, auto, auto, auto),
  stroke: (x, y) => if y == 0 { (bottom: 0.6pt + ink2) } else { (bottom: 0.3pt + rule-c) },
  inset: (x: 5pt, y: 6pt),
  table.header([*Task*], [*What AI cannot do for a team*], [*Competition*], [*Edge*], [*Clarity*]),
  [1 XRF painting], [little: no ground truth for the layer order, so every team's AI tells a plausible story], dots(3), dots(2), dots(2),
  [2 HAWK TEPC], [prove the decoder matches the vendor tools' numbers], dots(3), dots(4), dots(3),
  [3 Synthetic CT], [almost nothing: fully automatable, output is a metrics table], dots(4), dots(1), dots(4),
  [4 Hotspots + AR], [an on-site test with a non-expert and a measured anchoring error], dots(4), dots(5), dots(5),
)
#text(8.5pt, fill: ink2)[Competition: 5 = many teams expected (bad for us). Edge and clarity: 5 = good. Competition combines the survey with our guess about where the 8 undeclared teams go; with AI, easy-to-automate tasks attract them. Edge is the part of a strong result that no team's AI can generate.]

== Current leaning (not a decision)
*Keep Task 4 and Task 2 open; decide Saturday morning.*
- Task 4 has the strongest edge AI cannot copy. The mentor's open question is whether AR works for a non-expert; answering it needs people on site and a measured error in metres, and a properly tested negative result is accepted. It will be the most crowded task, and the field test must happen in Saturday daylight.
- Task 2's edge is proof: a decoder whose numbers match the vendor tools within tolerance, plus custom lineal-energy bins that the mentor says nobody has. Any team's AI can write a decoder; few will show that it is right. We already run both vendor DOS tools headless (emu2) and have their output as a reference, plus the log parsed and the framing of the binary records.
- Task 1 lacks a reference to prove the layer order against, and Task 3 is the easiest to automate fully, so solutions will look alike.

One finding per task that window-level analysis misses. Assume AI-assisted teams find them too; they are table stakes, not an edge:
#table(
  columns: (auto, 1fr),
  stroke: (x, y) => (bottom: 0.3pt + rule-c), inset: (x: 5pt, y: 5pt),
  [1], [Ar K from air sits on Ag L (2.96 vs 2.98 keV): an Ag map built from a window is partly an air map. The painting also carries Ag and Au, likely metal leaf.],
  [2], [The E/W flag is stuck on W, so the flight really starts near Düsseldorf. Dose is 15–37× below the PARMA model at cruise and the storm ends while neutron monitors still read +98 %, so the flight log looks synthetic; `task1` is an edited file, not the vendor tool's output.],
  [3], [Every sCT is missing 38–62 axial slices. Without a coverage mask, MAE ranks cropping, not image quality.],
  [4], [The 100 µSv/h isoline does not exist, and Ir-192 and Co-57 windows light up only from Cs-137 scatter. All counts are multiples of 6, so $sqrt(N)$ understates the noise 2.4×.],
)

== Ask the organisers before committing
+ Can the survey be repeated on Saturday morning, at our decision point?

Fixed dates from `INFO.md`: submit by push to `main` by Sat 5 Dec 23:59; finalists announced Sun 6 Dec 16:00; final slides (PDF) due Sun 23:59.

Per-task questions for the mentors are in each task document. Research notes and paper lists are in `docs/research/<task>/`.
