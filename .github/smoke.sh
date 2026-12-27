#!/usr/bin/env bash
# CI-Smoke eines dirigent-Stands (Checkout oder Export), aus dessen Ordner: .github/smoke.sh
#   1. demo --trocken bis zur Status-Seite (/stand.json), dann SIGTERM.
#   2. installieren --antworten (YouTrack, docker-sperre, ausdrücklich ohne Session-Benutzer) mit Wegwerf-HOME bis zur doctor-Ausgabe (doctor selbst darf rot sein:
#      kein Token, kein claude).
# Braucht bwrap und einen Benutzer-systemd (XDG_RUNTIME_DIR). Schreibt nur in Wegwerf-Ordner und WORKFLOW.md dieses Ordners;
# darum nur im CI aufrufen, nie in einem Checkout mit eigener WORKFLOW.md.
set -euo pipefail
cd "$(dirname "$0")/.."
[ ! -e WORKFLOW.md ] || { echo "WORKFLOW.md existiert schon; Smoke nur in einem frischen Stand" >&2; exit 1; }
tmp=$(mktemp -d)
export HOME="$tmp/home" XDG_STATE_HOME="$tmp/state" XDG_CONFIG_HOME="$tmp/config"
mkdir -p "$HOME"

node src/main.ts demo --trocken --port 18742 > "$tmp/demo.log" 2>&1 &
pid=$!
ok=0
for _ in $(seq 90); do
  if curl -fsS http://127.0.0.1:18742/stand.json > /dev/null 2>&1; then ok=1; break; fi
  kill -0 "$pid" 2> /dev/null || break
  sleep 1
done
kill -TERM "$pid" 2> /dev/null || true
wait "$pid" 2> /dev/null || true
if [ "$ok" != 1 ]; then cat "$tmp/demo.log"; echo "::error::demo --trocken: Status-Seite nicht erreichbar"; exit 1; fi
echo "✓ demo --trocken: Status-Seite erreichbar"

repo="$tmp/app"
git init -q -b main "$repo"
git -C "$repo" remote add origin https://github.com/example/app.git
git -C "$repo" -c user.name=ci -c user.email=ci@example.com commit -q --allow-empty -m init
printf '{"sprache":"en","repo":"%s","tracker":"youtrack","basis_zweig":"main","worktrees":"%s","tracker_url":"https://youtrack.example.com","projekt":"APP","login":"ci-bot","isolation":"docker-sperre","session_benutzer":"-","port":18743}\n' \
  "$repo" "$tmp/wt" > "$tmp/antworten.json"
node src/main.ts installieren --sprache en --antworten "$tmp/antworten.json" > "$tmp/installieren.log" 2>&1 || true
cat "$tmp/installieren.log"
grep -q 'bwrap probe in the sandbox' "$tmp/installieren.log" || { echo "::error::installieren lief nicht bis doctor"; exit 1; }
echo "✓ installieren --antworten bis doctor"
