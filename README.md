# Chi tau upsilon: HackFJFI 2026

**[TEAM: confirm]** team name (taken from the copyright line of `LICENSE`).

Repository of our work at HackFJFI 2026 (4 to 7 December 2026, Vector Space NTK).

## The submission: Task 4, "Show Me the Hotspots!"

Gamma-spectrometric survey analysis (Levels 0 to 3) and an AR viewer for the results (Levels 4 and 5).
Everything needed to install, run and judge it is in **[task4/](task4/)**. Start with
**[task4/README.md](task4/README.md)**: install, one-command run, hidden-dataset instructions, viewer and AR usage, methods per level.

- Live viewer: https://kam-bagr.jastr.dev/web/
- **Deliverables (Levels 0 to 4) for the provided dataset:** [`deliverables/`](deliverables/),
  written by the analysis notebook [`task4-manual-levels1-3/task4_analysis.ipynb`](task4-manual-levels1-3/task4_analysis.ipynb)
  (install and run: [its README](task4-manual-levels1-3/README.md)), plus the tabletop recording `tabletop.mp4`
- `task4/results/` is the data the AR viewer loads, written by the pipeline (`python -m hotspots run`) in its own formats
- On-site video link (Level 5): `task4/demo/README.md`
- Use of AI tools: [AI_USE.md](AI_USE.md)

## Other folders (exploratory or not part of the Task 4 submission)

| Folder | Content |
|---|---|
| `assignments/` | the task briefs; `assignments/4/` also holds the Task 4 dataset used by the pipeline |
| `docs/` | notes, research and the written reports (`docs/report/`, Typst sources and PDFs) |
| `knowledge-base/` | research briefs and mentor-interview summaries used to choose and scope the tasks |
| `src/task2-impl/` | exploratory code for Task 2, not part of the Task 4 submission |
| `task4-manual-levels1-3/` | analysis notebook that writes the Level 0 to 3 deliverables to `deliverables/` and is a sanity check of the pipeline's algorithms (not used by the app) |
| `examples/` | small prototype scripts from the early exploration |

## Licences

- Code: MIT ([LICENSE](LICENSE)).
- Documentation and results: CC BY-SA 4.0 ([LICENSE-docs-results.md](LICENSE-docs-results.md)), because they derive from the CC BY-SA 4.0 dataset.
- Third-party software and data: [task4/CREDITS.md](task4/CREDITS.md).
