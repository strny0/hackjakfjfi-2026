# hotspots.server

The FastAPI backend: it serves the web app (`task4/web`) and the results, and keeps sites, dig sessions and AR run
logs. It shows that a phone with only a browser can open a site, follow a dig and send its field data back.
It depends on `hotspots.analysis`, `.io` and `.report`, never the other way round.

Run it (from `task4/`, on the provided dataset; add `--http` for plain HTTP, the default is self-signed HTTPS):

    python -m hotspots serve --config config.yaml --http --port 8000

`examples/api_client.py` and `examples/api_curl.sh` then read `/api/config`, `/api/sites` and the manifest.

| File | Routes and role |
|---|---|
| `app.py` | `create_app` wiring; `/`, `/api/config`, `/api/run`, the log token and admin guards, static mounts |
| `logs.py` | `/api/logs`, `/logs/{name}`: recorder uploads (gzip allowed), log token to read |
| `live.py` | `/api/live/{name}`: a phone appends its recorder events to `<live>/<name>.jsonl` |
| `sessions.py`, `session_routes.py` | dig sessions: the store, then the plan, sharing (operator link, QR, export) and field routes (status, SSE) |
| `sites.py` | `/api/sites`, `/api/me`: uploads, the job queue, ownership and share keys |
| `deliverables.py` | `/api/sites/{id}/deliverables`, `.zip`, `/run`: export runs |
| `readings.py`, `analytics.py`, `runs.py` | readings upload parsing, anonymous usage events, AR run summaries for the console |
| `certs.py` | the self-signed certificate phones need for camera and sensors |

Settings (environment; the admin token and live mode also from `task4/.env`): `HOTSPOTS_LOG_TOKEN` (logs, live
streams), `HOTSPOTS_ADMIN_TOKEN` (admin console, all sites), `HOTSPOTS_UPLOAD_LIMIT_GB` (default 10) and
`HOTSPOTS_LIVE`: `off` (default, also for unknown values), `optin` (after the phone's "Start live link") or `auto`
(every AR run streams).

Sites: one directory per site, only `results/` is served. The owner is the uploading device's anonymous uid; the
owner or the admin deletes it and reads or rotates its share key (an HMAC of the id and a nonce); a device that
presents the key joins as an editor. Uploads past the disk limit or `MAX_SITES` evict the oldest uploaded sites,
never the built-in or a running one. An export run writes to `<site>/export/` (`.builtin-export*/` for the built-in
site), never to the served results. Dig sessions: the id reads, the edit key edits, the operator key (an HMAC of
the id) lets the crew's phones post status.

Tests (from `task4/`):

    .venv/Scripts/python -m pytest -q tests/test_server.py tests/test_session_manager_api.py tests/test_sites.py \
        tests/test_site_storage.py tests/test_deliverables.py tests/test_admin_runs.py
