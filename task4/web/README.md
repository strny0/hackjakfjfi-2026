# web: the Hotspots apps

Static ES modules, no build step. three.js, JSZip and Cesium come from CDNs through each page's import map.
Serve from `task4/` with `.venv/Scripts/python -m hotspots serve --http --no-run --port 8000` and open
`http://localhost:8000/web/`. WebXR needs HTTPS on a phone; see the task4 README for `serve` without `--http`.

## Modules (`js/`), lowest layer first

| Module | Proves | App |
|---|---|---|
| `core/` | calibration and localization maths reach < 2 m / < 5 deg ([README](js/core/README.md)) | `node web/js/core/experiment.mjs` |
| `i18n/` | Czech UI: the English text is the key, `i18n-cs.js` has the translations | (all pages, `?lang=cs`) |
| `ui/` | shared browser pieces: glass chrome, HUD, minimap, Cesium scene, home button | (used by the apps) |
| `share/` | a desk session reaches phones by QR / link and edits sync live ([README](js/share/README.md)) | `open.html?site=` / `?session=` |
| `ar/` | the survey layers on the ground in AR (WebXR, else camera AR) ([README](js/ar/README.md)) | `ar.html?xrsim=1` on a desktop, `ar.html` on a phone |
| `sim/` | the layers on a 3D site model, walkable ([README](js/sim/README.md)) | `sim.html?site=ntk` |
| `manage/` | desk tools: sites, sessions, console, ops ([README](js/manage/README.md)) | `manage.html`, `console.html`, `ops.html`, `admin.html` |
| shell (`js/*.js`) | the start page that picks a site and a module | `index.html` |

A module imports only the rows above it. `ar/`, `sim/` and `manage/` do not import each other. `core/` is pure (checked by
`test/core-purity.test.mjs`).

## Shell files

- `start.js`: the start page (site, session or sandbox pick, permissions, Start). AR starts through
  `ar/boot.js` (`detectAr`, `bootAr`, the WebXR session asked for inside the click) and the simulator through
  `sim/simulator.js` `start()`. `ui/exit-button.js` is the home button.
- `start-sites.js`: the start page's Sites column. `tour*.js`: the first-launch tour.
- `app-version.js`: the running build and the "new version" check. `libs.js`: CDN re-exports.
- `../sw.js`: offline cache for the app shell, results and the pinned CDN libraries.

## Tests

From `task4/`: `node --test "web/js/test/*.test.mjs"` (all modules, about 1 s). The shell's own tests are
`tour-core`, `site-picker`, `exit-button` and `i18n` (every `t()` text has a Czech entry).
