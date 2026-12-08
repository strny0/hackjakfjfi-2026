# Surveyor to excavator handover (dig sessions)

The survey team picks and orders the hotspots to dig, then hands the plan to the excavator crew with a
QR code. The crew's phones report progress, and a desk view shows everything live.

```
manage.html ──POST /api/sessions──► server (task4/sessions/*.json) ◄──heartbeat── phone /web/?session=ID
                                           │
                                           └──SSE /api/sessions/ID/events──► ops.html?session=ID
```

## Flow

1. **Plan** (laptop): open `https://<host>/web/manage.html`.
   - Pick the hotspots by clicking them in the list or on the map, then order them with the arrows.
     The default is every hotspot, highest dose first.
   - Add a note per hotspot (depth, access, PPE), choose the site the crew digs on, and press
     **Create session**.
   - The page shows a large QR code for `https://<host>/web/?session=<id>`. Change the address field
     when the phones use a LAN or public address instead of the one in your browser.
2. **Crew** (phone): scan the QR code. The start screen shows a "Dig session" card and selects the
   session's site. Start AR as usual and calibrate.
   - Only the session's hotspots are shown, in dig order. "Next hotspot" follows that order.
   - A glass chip shows the title and progress. Tap it to open the sheet; hold it to mark the current
     hotspot done.
   - The sheet's **Session** section shows:
     - the current hotspot and its note;
     - **Done**, **Digging** and **Skip** buttons;
     - **Log reading**, which takes a dose rate in µSv/h plus an optional note and records the phone
       position;
     - the ordered list (tap an item to make it current, or tap a done or skipped item to reopen it);
     - the sync state.
   - Walking inside the pit radius of the current hotspot marks it *arrived*.
   - Done and Skip advance to the next open hotspot.
   - Name the phone with `&device=Crew%20A` (stored on the phone).
   - The state is kept in localStorage, so a reload continues where the crew left off.
3. **Ops** (projector or supervisor): open `https://<host>/web/ops.html?session=<id>`, or use the
   "Open live ops view" link on the plan page.
   - One card per phone:
     - calibration accuracy (green ≤ 0.5 m, orange ≤ 2 m, red above);
     - last seen (orange after 20 s);
     - current hotspot, progress, per-hotspot state and the latest readings.
   - An activity feed.
   - A north-up map with hotspots coloured by state, phones with accuracy circles and heading wedges,
     and readings. Phones on a relocated site (for example `room`) are mapped back into the survey-data
     frame, so everything appears on one map.

Without `?session=` the AR app behaves exactly as before.

## Network and offline behaviour

- **Heartbeat:** every phone POSTs its full status every 5 s and right after each action.
- **Events:** done, skip, reading and the others carry a client id, so the server ignores repeats.
- **Offline:** events are queued in localStorage, then sent on the next heartbeat or when the browser
  reports `online`. The sheet shows `offline, N queued`.
- **App offline:** the service worker keeps the app, the pinned three.js/JSZip and `/results/` from the
  last visit (network first, cached copy after 4 s without an answer). Open AR once with signal before
  going to the site. The Cesium desk map, Google tiles and the session API still need the network.
- **Ops view:** updates over Server-Sent Events. If the stream breaks, the pill shows RECONNECTING
  and the view polls every 3 s until the stream comes back. Caddy streams `text/event-stream`
  unbuffered, so the deployed Caddyfile needs no change.

## Access

- **Session id:** a random 22-character capability. Anyone with the link can read the session and
  post status.
- **Creating and listing sessions** (`POST` and `GET /api/sessions`) need `X-Log-Token` when the server
  has `HOTSPOTS_LOG_TOKEN` set. This is the same token as log uploads.
  - The plan page asks for it on a 401.
  - Opening a page once with `?logtoken=<token>` also stores it.
  - Never paste the token into notes or chat.
- **Ops view:** `ops.html?session=<id>` works without the token. The session list in ops.html needs it.

## API

| Method and path | What it does |
|---|---|
| `POST /api/sessions` | Creates a session from `{site, title, created_by, hotspots: [ids], notes: {id: text}, landmarks: [{lat, lon, label}]}` and returns `{id, url, edit_key, operator_key}`. Open to anyone, rate-limited per address; the creating device (its `hs_uid`) becomes the owner. |
| `GET /api/sessions` | Lists all sessions with the latest status of each device. Needs the log token. |
| `GET /api/sessions/all` | Summaries of every session (no keys, owners or contents). Admin only (log token). |
| `GET /api/my/sessions` | Summaries of the sessions this device created (`X-Hotspots-User`). |
| `GET /api/sessions/{id}` | Returns the session, its devices and the last 500 events. Device positions and headings only for a manager (`X-Edit-Key`, the owner or the admin). |
| `GET /api/sessions/{id}/operator` | Managers only: `{operator_key, url}`, the crew's link that may report progress. |
| `POST /api/sessions/{id}/status` | The phone heartbeat. Body: `{device, site, calib, position, data_pos, heading, data_heading, current, hotspots: {id: state}, readings, events}`. Returns `{rev, accepted}`. Needs `X-Operator-Key` (the `op` of the crew's QR), the edit key, the owner or the admin; 403 otherwise. |
| `GET /api/sessions/{id}/events` | SSE: a `session` event carrying the full JSON on every change (positions only with `?key=<edit key>`, the owner or the admin), plus a ping every 15 s. The stream closes after 5 min and EventSource reconnects. |
| `GET /api/sessions/{id}/qr.svg` | Returns the QR code for `<origin>/web/?session=<id>&role=operator` (plus `&op=<operator key>` when a manager asks, and `&results=/results/sites/<site>/` when the session is on an uploaded site). Override the address with `?origin=https://host:port`: this server's own host or a private/LAN IP only. |

Hotspot states are `pending`, `arrived`, `digging`, `done` and `skipped`.

**Limits:**

- request bodies: 64 KiB for create, 128 KiB for status;
- 200 hotspots;
- 20 devices per session (429 above that; a device silent for 10 min gives up its slot);
- 500 sessions on the server (507 above that);
- 20 open event streams per session (429 above that);
- 300 readings per device;
- 500 events per session.

**Storage:** one JSON file per session in `task4/sessions/` (gitignored). Set it with
`serve --sessions DIR`; the default is next to the logs directory. On the VM it is
`/srv/hotspots/sessions` (`deploy/hotspots.service`, created by `deploy/deploy.sh`).

## Try it locally

```sh
cd task4
.venv/Scripts/python -m hotspots serve --http --port 8770 --config config.yaml
# laptop: http://localhost:8770/web/manage.html, create a session
# phone stand-in: http://localhost:8770/web/?session=<id>&xrsim=1&site=room&device=Crew%20A
# desk: http://localhost:8770/web/ops.html?session=<id>
```

## Known gaps

- The link is also the write key: whoever has `ops.html?session=<id>` can post status as a device.
  Share the ops link only with the crew; a separate read-only view id is future work.
- If the session was planned for another site, the phone shows all hotspots of the current site
  (a console warning) instead of none.
- Sessions cannot be deleted from the UI and never expire. Remove the JSON file to delete one.
- In camera AR (`?mode=basic`), the chip's tap scrolls the controls panel to the Session section; it
  does not open a sheet.
- The desk map has no basemap, only the dose raster and isolines on the survey grid.
- The desk and the server are assumed to share a clock (NTP), because "seen" ages use server time.
