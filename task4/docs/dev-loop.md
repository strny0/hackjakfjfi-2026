# Dev loop

> **Note (2026-12-08):** the hosted instance (kam-bagr.jastr.dev) and the file share (cloud.jastr.dev) were shut down after the hackathon. Crossed-out links below no longer work; run the app locally instead.

All commands from `task4/`.

## Run the server

    .venv/Scripts/python.exe -m hotspots serve --config config.yaml

Default port is 8443, HTTPS with a self-signed cert (`.certs/`). The console prints the
URL and a QR code. `--http` serves plain HTTP; `--port N` changes the port;
`--no-run` disables `POST /api/run` (use this on a public VM, e.g. behind Caddy with `--http`).
The app is at `/web/`.

## Start screen

- Three cards: **NTK site** (default), **Freeroam AR** (no data, drop test markers) and **Indoor test**
  (`room`, only if the manifest has it). `?site=<id>` and `?session=<id>` preselect.
- `?dev=1` shows **Developer options**: mode (AR / Simulator), results URL or zip, a hand-typed Google key
  (stored in this browser; the server's key is never stored), and **Centre it on my GPS position**.
- `?site=my-location` (or that button) centres the NTK data on one GPS fix (best fix within 10 s, stops early
  at 15 m or better), grid north = true north (rotation is always 0). The fix is kept for this page only;
  **Retry GPS** under Start takes a new one. Under `?dev=1`, **Copy here: line** gives the matching
  `config.yaml` line (`here: {lat, lon, rotation_deg: 0}`, lat/lon = data-area centre). Logic in `web/js/ar/here.js`.
- Below Start: big cards for **Site management** (`manage.html`) and **Explore the site in 3D** (`site3d.html`, hidden for
  the indoor test and zipped results). In the simulator, zooming in past the closest tabletop range (two more wheel notches
  or a further pinch) stands you there in first person, zooming out goes back; `?at=lat,lon,heading` starts the simulator or the 3D
  walk at a point, and both pages pass it along when switching to the other.

## Phone over USB (fastest loop)

1. Enable USB debugging, plug in the phone.
2. `adb reverse tcp:8443 tcp:8443`
3. Open `https://localhost:8443` on the phone (accept the self-signed cert warning).
   With `adb reverse`, plain `http://localhost:8443` (server started with `--http`) is also a
   secure context, so WebXR and sensors work without a cert prompt.
4. On the desktop open `chrome://inspect/#devices` for the remote console and DevTools.
   Reload the page on the phone after each change (the service worker is network-first;
   add `?nosw` to the URL to skip it).

## Phone over LAN (fallback)

Phone and PC on the same Wi-Fi. Open the LAN URL printed at startup or scan the QR code.
Needs HTTPS (the default) for WebXR. If serving from WSL, pass `--public-host <Windows LAN IP>`.

## Indoor room test

Debugs WebXR AR and the landmark calibration in a room at night, without GPS or daylight. Site
`Room test (indoor)` (or `?site=room`) is built in the browser (`web/js/ar/room.js`): the whole data area
is shrunk to 3 m (`?roomsize=<m>`), markers and line widths shrink with it (not below 1/10), and GPS
and compass never feed the pose (GPS only centres a plain minimap; hidden without a fix in 15 s). Nothing
shows until both marks are set. WebXR only: camera AR refuses this site.

1. Put two tape marks on the floor or a table, **A** and then **B** 2 m from A (`?roomab=<m>` for
   another distance). The data area is centred on the midpoint of A-B; grid east points from A to B.
2. Open ~~`https://kam-bagr.jastr.dev/web/?site=room`~~ (or pick the **Indoor test** card), **Start AR**.
3. Guided steps: **Step 1 of 2** aim the cross at A, **Mark**; **Step 2 of 2** at B, **Mark**; "Done. The data
   is placed." Undo / Redo chips redo one mark; holding the bottom button (once a spot is marked) starts over
   with both. The fit locks at 1 m span (outdoor default 5 m) and the data lies
   on the surface the marks are on.

Desktop: `?xrsim=1&site=room` (the posts are A and B). Logs are labelled `webxr-room-<run>-<device>`.

Repeatability: pick one hotspot, put a third tape mark where it lands and note its offset from that
mark; Save log, reload, mark A and B again, measure again; repeat 3-5 times. The spread of the
offsets is the session-to-session error; `node tools/replay.mjs <log>` shows each run's fit RMS
and sigma (it replays with the logged calibrator options). `node tools/replay.mjs --synth[=seed]` replays a
synthetic walk with known truth; with truth the output ends with `verdict: MET` or `MISSED` against < 2 m / < 5 deg.

## Session logs

The app can POST a JSON session log to `/api/logs`. Files land in `task4/logs/`
(gitignored) as `<UTC yyyymmddTHHMMSSZ>-<label>.json`; the optional `label` field of the body
becomes the name suffix. `GET /api/logs` lists them (newest first), `GET /logs/<name>` downloads one.
Max body 25 MB.

Set `HOTSPOTS_LOG_TOKEN=<secret>` before starting the server to require the header
`X-Log-Token: <secret>` on both `/api/logs` routes (401 otherwise).

## Uploaded sites

`/api/sites` (`hotspots/server/sites.py`, API in the README under "Uploaded sites") builds a site from uploaded files,
one job at a time, with `.venv` python in a subprocess: the pipeline for a dataset with spectra, otherwise
`hotspots/io/site_import.py` (dose-only datasets, results sites, and the reprojection of pipeline output when the
data is not in EPSG:3045). Creating and deleting need `HOTSPOTS_ADMIN_TOKEN=<secret>` on the server (403 when
unset) and the header `X-Hotspots-Admin: <secret>`. `--no-run` does not affect it. Data goes to `--sites DIR`
(default `sites/` next to the sessions dir; `task4/sites/` locally, gitignored); a job's output is in
`<id>/job.log`. A site that was running when the server stopped is marked failed on the next start; queued ones
run again.

    curl -k -H "X-Hotspots-Admin: $A" -F "files[]=@../assignments/4/Dataset.zip" -F name=Test          https://localhost:8443/api/sites
    curl -k -H "X-Hotspots-Admin: $A" -F "files[]=@iso.kmz" -F "files[]=@Cs-137.tif" -F kind=results          -F name=Theirs https://localhost:8443/api/sites

The import step alone, on a site folder (`input/`, `site.json`, `config.yaml`):
`.venv/Scripts/python -m hotspots.io.site_import sites/<id>`.

A site's assignment deliverables as one zip (`hotspots/report/deliverables.py`, routes in
`hotspots/server/deliverables.py`, Site management's **Export deliverables**):

    curl -X POST http://localhost:8800/api/sites/ntk/deliverables/run   # a fresh pipeline run; poll with GET
    curl -o ntk.zip http://localhost:8800/api/sites/ntk/deliverables.zip

Open the result with `/web/?results=/results/sites/<id>/&site=<id>`. Add `&google=0` to `manage.html` while
testing: its 3D view then uses open data instead of the Google tile quota.

## Hosting

Live at ~~https://kam-bagr.jastr.dev/~~ (Hetzner VM, Caddy for HTTPS, systemd unit `hotspots`).
Files are in `task4/deploy/`.

    bash task4/deploy/deploy.sh          # from Git Bash, repo root or anywhere inside

It ships the committed HEAD (set `DEPLOY_REF=<commit>` to ship another) into `/srv/hotspots/app.new`
with its own `.venv`, reruns the pipeline there (`DEPLOY_RERUN=0` copies the running `results/` instead
when the dataset, config, pipeline code and requirements are unchanged; when they changed, finished uploaded
sites are queued to be rebuilt), validates and installs the Caddyfile and unit, then
swaps `app` -> `app.old`, `app.new` -> `app`, restarts and smoke-tests the URLs. `app.old` is the
rollback (the script prints the command on failure). Splat scenes, `.env` and logs are never uploaded.

- The server runs `serve --http --no-run --host 127.0.0.1 --port 8000`; Caddy proxies it.
  `/` redirects to `/web/`.
- Dependencies come from `requirements.txt` (`.venv` on the VM).
- Uploaded sites live in `/srv/hotspots/sites` (survive deploys). `HOTSPOTS_ADMIN_TOKEN` in
  `/etc/hotspots.env` enables creating and deleting them (`/web/manage.html`).
- Session logs live in `/srv/hotspots/logs` (survive deploys). The token is in `/etc/hotspots.env`
  on the VM and in the repo-root `.env` locally (`HOTSPOTS_LOG_TOKEN`); send it as `X-Log-Token`.
  List: ~~`curl -H "X-Log-Token: $T" https://kam-bagr.jastr.dev/api/logs`~~.
- Live link (`/api/live`): `HOTSPOTS_LIVE` in `/etc/hotspots.env` sets it, then
  `systemctl restart hotspots`. `off` (default): hidden, appends get 403.
  `optin`: only after the phone's "Start live link" button. `auto`: every WebXR AR run streams its log.
  Unless it is off, a phone can override with `?live=1` / `?live=0`. The oldest streams are dropped past 300 streams / 512 MB.
- Logs and unit status: `ssh -i ~/.ssh/hotspots_hetzner root@178.104.90.63 journalctl -u hotspots -e`.
- On a LAN with a lying DNS, test with ~~`curl --resolve kam-bagr.jastr.dev:443:178.104.90.63 ...`~~.
