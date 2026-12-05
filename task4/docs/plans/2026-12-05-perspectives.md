# Two perspectives: manager workspace, view-only operator link, analytics, admin

Status: in progress (5 Dec 2026). Builds on the existing dig sessions (hotspots/sessions.py, web/plan.html,
web/ops.html, js/session.js, js/session-ui.js, docs/handover.md). Extend these; do not duplicate them.

## Who does what

- **Manager** (radiation team): owns dig sessions. A session is one dig job on one site:
  - which pipeline hotspots to dig, in what order, with notes;
  - **custom spots** the manager adds by hand: a suspected source, or a pit to excavate;
  - **measurements**: dose readings at a point.

  The manager works on the same session in three views and switches freely between them:
  1. **Map** (desk-map, desktop or phone): click to add a spot or measurement; edit, move or delete it.
  2. **Simulated view** (the existing simulator): see the session's spots in 3D, as the operator would.
  3. **AR** (WebXR / basic): stand on site and "Mark spot here" or "Log measurement here" at the
     current pose. This also validates what the operator will see.

  The manager sees a list of their past sessions and can open, edit, duplicate, delete, and share
  them as a link or QR.
- **Operator** (excavator / "bagr" driver): opens the shared link or QR. **View-only** for the plan:
  - cannot add, edit or delete spots;
  - keeps the existing dig progress UI (arrive / digging / done / readings heartbeat), because that is
    status, not plan.
- **Admin** (us): `admin.html` behind the existing HOTSPOTS_LOG_TOKEN. Shows unique users, sessions
  per user, the spots and measurements people added, and recent activity.

## Identity and analytics (anonymous, no PII)

- `hotspots.uid`: a random id from `crypto.randomUUID()` in localStorage, mirrored to the cookie
  `hs_uid` (1 year, SameSite=Lax, path=/) so it survives localStorage clears and the server sees it on
  plain requests. Sent as the `X-Hotspots-User` header on API calls.
- Users may set a display name (optional, stored locally, sent with sessions as `created_by`).
- `POST /api/analytics` takes `{uid, type, page, session?, props?}`.
  - Events: `page_view`, `mode_start` (sim / ar / realmap), `session_create`, `session_edit`,
    `spot_add`, `measurement_add`, `share_open` (an operator opened a link), `calib_done`.
  - Appended to `analytics/events.jsonl` next to sessions/, with the server timestamp.
  - Size and rate limited per uid. Fire-and-forget on the client (sendBeacon when available).

## Ownership and edit rights

- Creating a session returns a secret `edit_key` (token_urlsafe), and the server stores its hash.
  The session records `owner` = the creator's uid.
- Edits (`PATCH /api/sessions/{id}`, `DELETE /api/sessions/{id}`) need the `X-Edit-Key` header, or the
  admin token.
- The client keeps `hotspots.mySessions` = `{id: {editKey, title, updated}}`.
  - `GET /api/my/sessions` (uid header) lists the sessions owned by that uid. It returns no edit keys;
    edit keys only ever come from local storage.
  - A manager on another device can import a session with a "manager link" (`?session=ID&edit=KEY`).
    That link is shown separately from the operator link, with a warning.
- Session creation no longer requires the log token. A new session's owner is the caller's uid.
  The token still protects the global list, and the admin.
- Operator link: `/web/?session=ID&role=operator`. Plain `?session=ID` stays operator too, for
  backward compatibility.

## Session schema additions

- `spots`: `[{id, lat, lon, label, kind: "source"|"pit"|"note", uSv_h?, radius_m?, note, added_via:
  "map"|"sim"|"ar", by, t}]`
- `measurements`: `[{id, lat, lon, uSv_h, note, added_via, by, t}]`
- `owner`, `edit_key_hash`, `rev` (bumped on every edit, so SSE pushes edits to open operator views).
- Limits: 300 spots, 2000 measurements.

## Views consume custom spots

- `orderHotspots` / the AR overlays and the simulator render session spots as extra markers, in a
  distinct colour and shape from pipeline hotspots. Measurements show as small labelled dots.
- The operator's dig list includes custom spots of kind "pit" and "source" after the selected
  hotspots.

## Pages

- `index.html` start screen: two clear entry cards, "Manage dig sessions" (→ manage.html) and
  "Go to site" (the existing AR / sim start). When opened with `?session=`, it shows the operator card
  directly.
- `manage.html` + `js/manage.js` replaces the create-only plan.html flow; plan.html redirects there.
  - **Sessions list:** title, site, updated, spot count, Open / Duplicate / Delete.
  - **Editor:** map with tools (Select / Add spot / Add measurement), a side list, and a title / site /
    notes form, all autosaved with PATCH.
  - **Buttons:** "Simulated view" (index.html?session=ID&edit=KEY&mode=sim), "Open in AR"
    (…&mode=ar), "Preview as operator" (role=operator), "Share" (operator link + QR + copy), and
    "Live ops" (ops.html).
- In sim / AR with `edit=KEY`: a manager toolbar with "Mark spot here", "Log measurement here" and
  "Back to editor". It PATCHes the session.
- `admin.html` + `js/admin.js`: a token prompt, then KPI tiles (unique users all time / 24 h, sessions,
  spots, measurements), a users table, a sessions table (owner, title, site, counts, updated, link to
  view), a recent events feed, and a spot map of all sessions.
