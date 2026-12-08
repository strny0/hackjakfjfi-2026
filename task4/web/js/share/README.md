# share: desk session to phones

Proves: a dig session planned at the desk reaches the phones by QR code or link, and the plan edits sync live
in both directions.

- The desk (Site management) shows the session's QR code (`share-qr.js`). The link opens `open.html`, the
  chooser.
- A phone follows the plan (`session.js` `watchSession`: server-sent events, else a 10 s poll). It sends a
  heartbeat every 5 s and its actions (arrived, done, skip, readings). Offline, they wait in a queue.
- A manager link (`?session=ID&edit=KEY`) adds a toolbar in the field views that PATCHes the plan from the
  current pose (`manager-bar.js`).

## Run it (from `task4/`)

`.venv/Scripts/python -m hotspots serve --http --no-run --port 8000`, then:

- `http://localhost:8000/web/manage.html`: create a session for a site and open its QR code or links.
- `http://localhost:8000/web/open.html?site=<id>` or `?session=<id>`: the page a QR code opens, with a preview
  and the choices (this device in AR, Tabletop, Site management with `?key=`, Cancel).
- `http://localhost:8000/web/?session=<id>&mode=sim`: a session in the simulator; open the same link on a second
  device to watch edits arrive.

## Files

- `open.js` (the page) and `open-core.js` (pure): what a link carries and where each choice goes.
- `session.js`: hotspot state machine, heartbeat snapshot, offline queue, `watchSession`.
- `session-edit.js`: manager side (spots, measurements, links, the session API calls).
- `session-ui.js`: the session chip and sheet on the phone. `manager-bar.js`: live plan plus the manager toolbar.
- `identity.js`: anonymous uid and this browser's edit keys. `share-qr.js`: QR download, share and email.
- `recorder.js`: field log recorder, uploads and the live link to the console. `analytics.js`: usage events.

## Tests

`node --test web/js/test/session.test.mjs web/js/test/open-core.test.mjs web/js/test/share-qr.test.mjs
web/js/test/livelink.test.mjs` (from `task4/`). The server side is in `tests/` (pytest).
