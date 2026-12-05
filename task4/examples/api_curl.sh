#!/bin/sh
# Call a running server (python -m hotspots serve) with curl: /api/config, /api/sites, the manifest.
# From task4/: sh examples/api_curl.sh [http://127.0.0.1:8000]
set -eu
BASE="${1:-http://127.0.0.1:8000}"
for path in /api/config /api/sites /results/manifest.json; do
  echo "== GET $path"
  curl -fsS "$BASE$path" | head -c 400
  echo
done
