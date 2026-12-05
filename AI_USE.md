# Declaration of the use of AI tools

HackFJFI 2026, team Chi tau upsilon **[TEAM: confirm team name]**. Draft, written in the structure of the ČVUT rules
for the use of AI: tool and version, purpose, how it was used, how the output was checked, responsibility.

**[TEAM: confirm]** This declaration is complete only if every teammate has added the tools they used themselves. Known
gaps are marked below. The Task 4 submission (`task4/`) is covered in detail; other folders (`docs/`, `knowledge-base/`, `src/`,
`examples/`) contain exploratory material, **[TEAM: confirm]** which AI tools were used for it.

## 1. Tools

| Tool | Version / model | Used by | Used for |
|---|---|---|---|
| Claude Code (Anthropic), main coding agent | session model Claude Opus 5.5 **[TEAM: confirm exact model names and versions]**; sub-agents on Sonnet, Opus and Haiku tiers, orchestrated by the oh-my-claudecode plugin | **[TEAM: confirm who]** | code generation, research, code review, test writing, documentation drafts (details below) |
| Google Antigravity CLI with a Gemini model | **[TEAM: confirm model and version]** | **[TEAM: confirm who]** | parallel worker on a separate git worktree for pipeline physics variants (details below) |
| ChatGPT (OpenAI) | **[TEAM: confirm whether it was used at all, by whom, and for what]** | **[TEAM: confirm]** | **[TEAM: confirm]** |
| Other tools (Copilot, DeepL, Grammarly, image generators, ...) | **[TEAM: confirm]** | **[TEAM: confirm]** | **[TEAM: confirm]** |

## 2. What the tools were used for, and how

### Claude Code (Anthropic)

The human team set the goals, the task split and all decisions, and gave the agent the task brief and the repository. The agent worked in the
repository on a feature branch, ran commands and tests itself, and the team reviewed the resulting changes.

- **Code generation.** The analysis pipeline (`task4/hotspots/`: reading the data, isolines, peak fitting and nuclide tests, net
  count-rate maps, hotspot detection, export for the viewer), the web AR application (`task4/web/`: simulator, WebXR and camera AR,
  GPS and compass fusion, calibration with landmarks, guidance, overlays), the server (`hotspots/server.py`), the synthetic-dataset
  generator and the deployment files (`task4/deploy/`).
- **Research.** Literature and method research for the calibration of AR placement against GPS and compass, and for the spectrometry
  and physics (detector resolution, Compton continuum stripping, detection limits). The notes are in `docs/research/` and `task4/docs/`.
  **[TEAM: confirm]** that all cited sources were checked by a human.
- **Code review.** Review passes by separate agent instances over the changes, with severity-rated findings that were then fixed or declined.
- **Test writing.** The pytest suite (`task4/tests/`) and the Node tests of the viewer logic (`task4/web/js/test/`).
- **Documentation drafting.** Drafts of the READMEs, `task4/docs/`, the design spec, the field-test checklist, this declaration and
  the licence and credits files.

### Google Antigravity CLI with Gemini

Used as a parallel worker on its own git worktree for **variants of the pipeline physics**: leak stripping of Compton
continuum between nuclides (L2), calibration of the detector FWHM, estimation of the burial depth of sources, and robustness sweeps
over synthetic datasets with known answers. Its results were compared with the main branch; only the changes that the team decided to keep were merged
(summaries such as `task4/docs/status/variants-run.md`). **[TEAM: confirm]** what exactly was merged and what was dropped.

## 3. How the outputs were checked

- The automated tests (`python -m pytest -q`, `node --test`) and a re-run of the whole pipeline after changes.
- Synthetic datasets with known sources, positions and activities (the "variants" in `task4/docs/`) to check verdicts and maps against ground truth.
- Human review of the diffs and of the analysis results (spectra, verdicts, maps) by team members, with InterSpec as a cross-check **[TEAM: confirm]**.
- Testing of the AR application on real phones and tablets by the team, and the planned on-site field test (`task4/docs/field-test.md`).
- Numbers and claims in the documentation were taken from the generated results files and the code, not from the AI's memory. **[TEAM: confirm]**

## 4. Responsibility

AI tools were assistants. The team decided the direction, the methods, which AI-generated changes to accept, and carried out the field and
device testing. The team understands the submitted code, the analysis and the documentation, and is responsible for their content, including any
errors that AI tools introduced and the team did not catch. No personal data or secrets were given to the tools on purpose **[TEAM: confirm]**.
