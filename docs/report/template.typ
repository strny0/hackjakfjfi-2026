// Shared styling for the task-selection report.
#let ink = rgb("#191919")
#let ink2 = rgb("#666666")
#let rule-c = rgb("#e7e7e7")
#let accent = rgb("#257de0")

#let report(title: "", subtitle: "", body) = {
  set document(title: title)
  set page(paper: "a4", margin: (x: 2cm, y: 1.8cm), numbering: "1",
    footer: context align(right, text(8pt, fill: ink2)[HackFJFI 2026 · task selection · #counter(page).display()]))
  set text(size: 10pt, fill: ink, lang: "en")
  set par(justify: true, leading: 0.6em)
  set heading(numbering: none)
  show heading.where(level: 2): it => block(above: 1.1em, below: 0.5em, text(12pt, fill: accent, it.body))
  show link: it => text(fill: accent, it)
  show figure.caption: it => text(8.5pt, fill: ink2, it)
  block(below: 0.2em, text(18pt, weight: "bold", title))
  block(below: 1em, text(10.5pt, fill: ink2, subtitle))
  body
}

// 1-5 dots; `high` says whether a high score is good for us.
#let dots(n) = text(fill: accent, "●" * n) + text(fill: rule-c, "●" * (5 - n))

#let verdict(competition: 0, wow: 0, clarity: 0, note: none) = block(
  width: 100%, inset: 8pt, radius: 3pt, stroke: 0.5pt + rule-c, below: 1em,
  grid(columns: (auto, auto, 1fr), column-gutter: 10pt, row-gutter: 5pt,
    [Expected competition], dots(competition), text(fill: ink2)[5 = many teams; we want low],
    [Edge AI can't copy], dots(wow), text(fill: ink2)[5 = proof or work no team can generate],
    [Requirement clarity], dots(clarity), text(fill: ink2)[5 = rubric is explicit],
    ..if note != none { (grid.cell(colspan: 3, text(fill: ink2, note)),) },
  ),
)

#let chain(why: [], problem: [], ours: []) = grid(
  columns: (auto, 1fr), column-gutter: 10pt, row-gutter: 7pt,
  text(weight: "bold")[Why], why,
  text(weight: "bold")[Problem], problem,
  text(weight: "bold")[Our answer], ours,
)

#let doi(id, label) = link("https://doi.org/" + id, label)
