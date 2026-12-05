# AI Use Declaration

> **DRAFT, team to edit.** Every teammate adds the tools they used and confirms the items marked **[TEAM]**. The
> structure follows the ČVUT rules for the use of AI tools: tool and version, purpose, how it was used, how the output
> was checked, and responsibility.

HackFJFI 2026, team Chi tau upsilon, Task 4 "Show Me the Hotspots!".

## 1. Tools

| Tool | Version or model | Used by | Used for |
|---|---|---|---|
| Claude Code (Anthropic), command-line coding agent | Claude Opus 5.5 as the main model; sub-agents on Claude Opus, Sonnet and Haiku models, orchestrated by the oh-my-claudecode plugin **[TEAM: confirm models]** | **[TEAM: who]** | code, code review, documentation drafts, data and method analysis |
| Google Antigravity CLI with a Gemini model | **[TEAM: confirm model, or delete this row]** | **[TEAM: who]** | a parallel worker on its own git worktree for pipeline physics variants |
| Other tools (ChatGPT, Copilot, DeepL, image generators, ...) | **[TEAM: add or state "none"]** | | |

## 2. What the tools were used for

The team set the goals, split the work, chose the methods and made the decisions. Claude Code worked in the repository
on feature branches: it wrote code, ran the tests and the pipeline, and proposed changes that the team reviewed.

- **Code.** Most of the analysis pipeline (`task4/hotspots/`), the server, the web app (`task4/web/`: simulator, WebXR
  and camera AR, GPS and compass fusion, calibration, guidance, site management, sharing, Czech and English UI), the
  tests (`task4/tests/`, `task4/web/js/test/`), the deployment files (`task4/deploy/`) and the tools.
- **Code review.** Separate agent instances reviewed changes and rated findings by severity. The team fixed or declined
  each finding.
- **Documentation.** Drafts of the READMEs, `docs/task4-solution.md`, `task4/docs/`, the licence and credits files and
  this declaration.
- **Analysis and research.** Literature and method notes on spectrometry (detector resolution, Compton continuum,
  detection limits) and on AR placement with GPS, compass and camera. Checks of the pipeline results against synthetic
  datasets with known answers. **[TEAM: confirm that a human checked every cited source.]**
- **Pipeline variants (Antigravity/Gemini).** Variants of the physics (leak stripping between nuclides, FWHM
  calibration, burial depth, robustness sweeps on synthetic data) on a separate worktree. Only what the team chose was
  merged. **[TEAM: confirm what was merged.]**

## 3. How the outputs were checked

- The automated tests: `python -m pytest -q` and `node --test web/js/test/*.test.mjs`. The whole pipeline was re-run
  after each change.
- Synthetic datasets with known sources, positions and activities, used to check verdicts and maps against the truth.
- The independent notebook in `task4/notebooks/manual_levels1-3.ipynb` recomputes Levels 1 to 3 as a sanity check of the pipeline.
- The team reviewed the diffs and the results (spectra, verdicts, maps). **[TEAM: confirm whether InterSpec was used as a cross-check.]**
- The team tested the app on their own phones and tablets (Android WebXR, iPhone and iPad), indoors and on site.
- Numbers in the documentation come from the generated results files and the code, not from the model's memory.

## 4. Responsibility

The AI tools were assistants. The team directed the work, decided which AI-generated changes to accept, and did the
device and field testing. The team understands the submitted code, analysis and documentation, and is responsible for
them, including any errors the tools introduced that the team did not catch. No personal data or secrets were given to
the tools on purpose. **[TEAM: confirm]**
