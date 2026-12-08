#!/usr/bin/env bash
# Deploy the committed HEAD to the Hetzner VM. Run from Git Bash anywhere in the repo.
# Builds a complete new tree (code, venv, results) in app.new while the old app keeps serving, then
# swaps it in, restarts and smoke-tests. The previous tree stays in app.old for rollback:
#   ssh root@HOST 'cd /srv/hotspots && mv app app.bad && mv app.old app && systemctl restart hotspots'
# Idempotent: re-running ships the new HEAD and only reruns the pipeline if its inputs changed.
set -euo pipefail

# Target server, public domain and SSH key: DEPLOY_HOST, DEPLOY_DOMAIN, DEPLOY_KEY (env).
# The team VM (kam-bagr.jastr.dev) was shut down after the hackathon, so host and domain have no default.
# The domain replaces the kam-bagr.jastr.dev placeholder in the Caddyfile and the unit's --public-host.
HOST=${DEPLOY_HOST:?set DEPLOY_HOST}
DOMAIN=${DEPLOY_DOMAIN:?set DEPLOY_DOMAIN}
KEY=${DEPLOY_KEY:-~/.ssh/hotspots_hetzner}
KEY=${KEY/#\~/$HOME}
SSH_OPTS=(-i "$KEY" -o StrictHostKeyChecking=accept-new)
R=/srv/hotspots
UV=/usr/local/bin/uv   # the hotspots user cannot run root's ~/.local/bin/uv; see "== uv"

cd "$(git rev-parse --show-toplevel)"
REF=${DEPLOY_REF:-HEAD}   # a commit-ish; defaults to the committed HEAD
rssh() { ssh "${SSH_OPTS[@]}" "root@$HOST" "$@"; }
as_hotspots() { rssh "cd $R/app.new/task4 && runuser -u hotspots -- env HOME=$R sh -ec '$1'"; }

# What a rebuild of results/ depends on: input data, config and the pipeline code (git tree ids).
HASH=$(git rev-parse $REF:assignments/4/Dataset.zip $REF:task4/config.yaml \
       $REF:task4/hotspots $REF:task4/requirements.txt | sha256sum | cut -c1-16)
[ -z "$(git status --porcelain -- task4 assignments/4 | grep -v '^??')" ] \
  || echo "note: uncommitted changes are NOT deployed (HEAD only)"

echo "== uv"
# cloud-init installed uv as root (the cloud-init file is not in the repo); the astral install script
# defaults to the installing user's ~/.local/bin. Make sure a world-executable copy sits at $UV.
rssh "set -e
if [ ! -x $UV ]; then
  src=\$(command -v uv || true)
  for c in /root/.local/bin/uv /root/.cargo/bin/uv; do
    if [ -z \"\$src\" ] && [ -x \$c ]; then src=\$c; fi
  done
  [ -n \"\$src\" ] || { echo 'uv not found on the server' >&2; exit 1; }
  install -m 755 \"\$src\" $UV
fi
$UV --version"

echo "== ship $(git rev-parse --short "$REF") into app.new"
rssh "rm -rf $R/app.new && mkdir -p $R/app.new $R/logs $R/sessions $R/analytics $R/sites"
# Splat scenes (data/splats) are gitignored. No .env is tracked.
git archive "$REF" assignments/4 task4 -- ':!task4/docs/img' \
  | rssh "tar -x -C $R/app.new"
# Build stamp: the page knows which commit it is (meta tag), version.json says what is deployed now;
# the app compares the two and offers a reload (web/js/app-version.js).
COMMIT=$(git rev-parse --short "$REF"); BUILT=$(git log -1 --format=%cI "$REF")
rssh "sed -i 's/<meta name=\"hotspots-build\" content=\"dev\"><meta name=\"hotspots-build-date\" content=\"\">/<meta name=\"hotspots-build\" content=\"$COMMIT\"><meta name=\"hotspots-build-date\" content=\"$BUILT\">/' $R/app.new/task4/web/index.html
grep -q 'content=\"$COMMIT\"' $R/app.new/task4/web/index.html"
printf '{"commit": "%s", "date": "%s"}\n' "$COMMIT" "$BUILT" | rssh "cat > $R/app.new/task4/web/version.json"
rssh "chown -R hotspots:hotspots $R/app.new $R/logs $R/sessions $R/analytics $R/sites"

echo "== dependencies (fresh venv in app.new)"
# pyproject has no dependency list; requirements.txt is the source of truth. Relocatable, because
# app.new is renamed to app below (the service runs .venv/bin/python -m, not entry-point scripts).
as_hotspots "$UV venv -q --relocatable --python 3.12 .venv
  $UV pip install --python .venv/bin/python -q -r requirements.txt"

echo "== results"
# The pipeline always reruns (about 15 s), so the served results match the shipped code and data.
# DEPLOY_RERUN=0 copies the running app's results instead when the inputs are unchanged.
if [ "${DEPLOY_RERUN:-1}" = 0 ] && rssh "grep -qx $HASH $R/app/task4/results/.inputs-hash 2>/dev/null"; then
  echo "inputs unchanged, copying results from the running app"
  rssh "cp -a $R/app/task4/results $R/app.new/task4/results"
else
  START=$(date +%s)
  as_hotspots ".venv/bin/python -m hotspots run --config config.yaml && echo $HASH > results/.inputs-hash"
  echo "pipeline took $(( $(date +%s) - START ))s"
fi
# Uploaded sites built by older pipeline / import code: queue the finished ones again. The server runs
# queued sites on start (one at a time); a site shows "Processing" until its rerun is done.
if ! rssh "grep -qx $HASH $R/sites/.inputs-hash 2>/dev/null"; then
  rssh "runuser -u hotspots -- python3 - $R/sites $HASH" <<'PY'
import json, sys
from pathlib import Path
root = Path(sys.argv[1])
n = 0
for f in sorted(root.glob("*/site.json")):
    m = json.loads(f.read_text(encoding="utf-8"))
    if m.get("state") == "done":
        m.update(state="queued", started=None, finished=None, error=None)
        f.write_text(json.dumps(m, indent=2), encoding="utf-8")
        n += 1
(root / ".inputs-hash").write_text(sys.argv[2], encoding="utf-8")
print(f"uploaded sites queued for a rerun: {n}")
PY
fi

echo "== token"
rssh "if [ ! -f /etc/hotspots.env ]; then
  umask 077; echo HOTSPOTS_LOG_TOKEN=\$(openssl rand -hex 24) > /etc/hotspots.env; fi
# Site management (POST/DELETE /api/sites) is off without HOTSPOTS_ADMIN_TOKEN; never printed.
grep -q '^HOTSPOTS_ADMIN_TOKEN=' /etc/hotspots.env || (umask 077; echo HOTSPOTS_ADMIN_TOKEN=\$(openssl rand -hex 24) >> /etc/hotspots.env)
chmod 600 /etc/hotspots.env; chown root:root /etc/hotspots.env"
if ! grep -q '^HOTSPOTS_LOG_TOKEN=' .env 2>/dev/null; then
  rssh "grep '^HOTSPOTS_LOG_TOKEN=' /etc/hotspots.env" >> .env
  echo "HOTSPOTS_LOG_TOKEN written to local .env"
fi
if ! grep -q '^HOTSPOTS_ADMIN_TOKEN=' .env 2>/dev/null; then
  rssh "grep '^HOTSPOTS_ADMIN_TOKEN=' /etc/hotspots.env" >> .env
  echo "HOTSPOTS_ADMIN_TOKEN written to local .env"
fi

echo "== caddy config"
# Server-only site blocks (other instances on this VM) stay in /etc/caddy/Caddyfile.local and are appended.
sed "s/kam-bagr\.jastr\.dev/$DOMAIN/g" task4/deploy/Caddyfile \
  | rssh "{ cat; cat /etc/caddy/Caddyfile.local 2>/dev/null || true; } > /etc/caddy/Caddyfile.new"
rssh "caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile.new \
      && mv /etc/caddy/Caddyfile.new /etc/caddy/Caddyfile"

echo "== swap (app -> app.old, app.new -> app) and restart"
sed "s/kam-bagr\.jastr\.dev/$DOMAIN/g" task4/deploy/hotspots.service | rssh "cat > /etc/systemd/system/hotspots.service"
rssh "set -e
cd $R
rm -rf app.old
if [ -d app ]; then mv app app.old; fi
mv app.new app
systemctl daemon-reload && systemctl enable hotspots >/dev/null 2>&1
systemctl restart hotspots && systemctl reload-or-restart caddy
# other instances running from the same app tree (hotspots-<name>.service, server-only units) pick up the new code
systemctl try-restart 'hotspots-*.service' || true"

echo "== smoke test"
fail=0
for path in /web/ /results/manifest.json /api/config; do
  code=000
  for _ in $(seq 1 20); do   # first run: wait for the certificate
    code=$(curl -s -o /dev/null -w '%{http_code}' --resolve "$DOMAIN:443:$HOST" "https://$DOMAIN$path" || true)
    [ "$code" != 000 ] && [ "$code" != 502 ] && break
    sleep 3
  done
  echo "$code https://$DOMAIN$path"
  [ "$code" = 200 ] || fail=1
done
code=$(curl -s -o /dev/null -w '%{http_code}' --resolve "$DOMAIN:443:$HOST" "https://$DOMAIN/" || true)
echo "$code https://$DOMAIN/ (redirect to /web/ expected)"
[ "$code" = 307 ] || fail=1
if [ "$fail" != 0 ]; then
  echo "SMOKE TEST FAILED. Roll back with:"
  echo "  ssh -i $KEY root@$HOST 'cd $R && mv app app.bad && mv app.old app && systemctl restart hotspots'"
fi

# Discord notice. The webhook URL is a secret: it lives only in the local, gitignored .env as
# DISCORD_WEBHOOK and is never echoed. Lists the commits since the previously deployed build.
HOOK=$(grep -m1 '^DISCORD_WEBHOOK=' .env 2>/dev/null | cut -d= -f2- || true)
if [ -n "$HOOK" ]; then
  # after the swap app.old is the previous build; its version.json names the commit it ran
  PREV=$(rssh "cat $R/app.old/task4/web/version.json 2>/dev/null" | sed -n 's/.*"commit": *"\([0-9a-f]*\)".*/\1/p' || true)
  if [ -n "$PREV" ] && git cat-file -e "$PREV^{commit}" 2>/dev/null && [ "$PREV" != "$COMMIT" ]; then
    CHANGES=$(git log --no-merges --format='• %s' "$PREV..$REF" -- task4 | head -12)
  else
    CHANGES=$(git log --no-merges --format='• %s' -3 "$REF" -- task4)
  fi
  [ "$fail" = 0 ] && STATUS="✅ deployed" || STATUS="⚠️ deployed, SMOKE TEST FAILED"
  MSG=$(printf '%s **%s** to https://%s/web/\n%s' "$STATUS" "$COMMIT" "$DOMAIN" "$CHANGES" | head -c 1900)
  JSON=$(printf '%s' "$MSG" | python -c 'import json,sys; print(json.dumps({"content": sys.stdin.read(), "username": "kam-bagr deploy"}))' 2>/dev/null \
         || printf '%s' "$MSG" | python3 -c 'import json,sys; print(json.dumps({"content": sys.stdin.read(), "username": "kam-bagr deploy"}))')
  code=$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d "$JSON" "$HOOK" || true)
  echo "discord notice: HTTP $code"
fi
exit $fail
