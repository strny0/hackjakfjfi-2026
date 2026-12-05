# AI Use Declaration

HackFJFI 2026, team Chi tau upsilon, Task 4 "Show Me the Hotspots!". This declaration follows the ČVUT rules for the
use of AI tools: which tools, what for, how they were used, how the output was checked, and who is responsible.

## 1. Tools

| Tool | Model | Used for |
|---|---|---|
| Claude Code (Anthropic), command-line coding assistant | Claude models (mainly Claude Opus 5.5) | code, code review, documentation |
| Claude as a chat assistant in the team's Discord (through Hermes Agent) | Claude Opus 5.5 | questions about the assignment, research notes, documentation, media editing |

No other AI tools were used.

## 2. What the tools were used for

The team chose the approach and the methods, split the work and made the decisions. Claude was used as an assistant
on feature branches, and the team reviewed and merged its changes.

- **Code.** Writing, refactoring and debugging code in the analysis pipeline (`task4/hotspots/`), the server, the web
  app (`task4/web/`), the tests and the deployment scripts.
- **Code review.** Reviewing changes before merge. The team fixed or declined each finding.
- **Documentation.** Drafting and editing the READMEs, `docs/task4-solution.md`, `task4/docs/` and this declaration.
- **Research.** Background on gamma spectrometry (detector resolution, Compton continuum, detection limits) and on AR
  placement with GPS, compass and camera. The team checked the sources it relied on.
- **Media.** Cutting and compressing the demo videos and screenshots in `media/` and `task4/results/tabletop.mp4`.

## 3. How the outputs were checked

- Automated tests: `python -m pytest -q` and `node --test web/js/test/*.test.mjs`. The whole pipeline was re-run after
  changes.
- Synthetic datasets with known sources, positions and activities, to check the verdicts and maps against the truth.
- The notebook `task4/notebooks/manual_levels1-3.ipynb`, written separately, recomputes Levels 1 to 3 as a cross-check
  of the pipeline.
- The team reviewed the diffs and the results (spectra, verdicts, maps).
- The team tested the app on its own phones and tablets, indoors and on site.
- Numbers in the documentation come from the generated result files, not from the model.

## 4. Responsibility

The team directed the work, decided what to accept, and did the device and field testing. The team understands the
submitted code, analysis and documentation and is responsible for them, including any errors the tools introduced.
No personal data or secrets were given to the tools on purpose.
