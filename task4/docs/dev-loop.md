# Dev loop

All commands from `task4/`.

## Run the server

    .venv/Scripts/python.exe -m hotspots serve --config config.yaml

Default port is 8443, HTTPS with a self-signed cert (`.certs/`). The console prints the
URL and a QR code. `--http` serves plain HTTP; `--port N` changes the port;
`--no-run` disables `POST /api/run` (use this on a public VM, e.g. behind Caddy with `--http`).
The app is at `/web/`.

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

## Session logs

The app can POST a JSON session log to `/api/logs`. Files land in `task4/logs/`
(gitignored) as `<UTC yyyymmddTHHMMSSZ>-<label>.json`; the optional `label` field of the body
becomes the name suffix. `GET /api/logs` lists them (newest first), `GET /logs/<name>` downloads one.
Max body 25 MB.

Set `HOTSPOTS_LOG_TOKEN=<secret>` before starting the server to require the header
`X-Log-Token: <secret>` on both `/api/logs` routes (401 otherwise).
