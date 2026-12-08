# manage: site management

Claim: a desk user defines a site (data, zones, plan) and a crew in the field sees it.

## Run

From `task4/`:

    HOTSPOTS_LOG_TOKEN=dev HOTSPOTS_ADMIN_TOKEN=dev .venv/Scripts/python -m hotspots serve --http --no-run --port 8000

- http://localhost:8000/web/manage.html: sites, sessions (spots, readings, dig plan), sharing. Anyone can upload a site (rate-limited per address); `HOTSPOTS_ADMIN_TOKEN` lifts the rate limit.
- http://localhost:8000/web/console.html#k=dev: AR runs (path, timeline, live phones). Needs the log token.
- `admin.html` (usage stats) and `ops.html` (live dig dashboard) read the log token from localStorage `hotspots.logToken`.

## Files

| File | What |
|---|---|
| `manage.js` | entry: start-up, keyboard, sidebar, tutorial |
| `manage-app.js` | shared state (`app`), page elements, dialog, toast, prefs, site loading |
| `manage-list.js` | routing, site cards, session list, overview map, New site / delete |
| `manage-session.js` | an open session: editor, save queue, map picking and placing, readings upload |
| `manage-tabs.js` | Spots / Readings / Plan tabs and the detail form |
| `manage-layers.js` | site view, legend, layers panel, 2D / 3D switch |
| `manage-io.js` | export menu, readings import (file input and drop) |
| `manage-share.js` | share dialogs (session, site), deliverables export |
| `manage-map.js`, `manage-3d.js` | MapLibre flat map, Cesium 3D view |
| `manage-wizard.js` | the New site wizard |
| `manage-tutorial.js` | the "?" tour |
| `desk-map.js` | canvas map of ops / admin |
| `console.js`, `console-map.js` | console.html |
| `ops.js`, `admin.js` | ops.html, admin.html |
| `manage-core.js`, `manage-sites.js`, `console-core.js` | DOM-free logic (node tests) |

## Tests

From `task4/`: `node --test web/js/test/manage-core.test.mjs web/js/test/manage-sites.test.mjs web/js/test/manage-tutorial.test.mjs web/js/test/console-core.test.mjs`
