#!/usr/bin/env bash
# Startet eine gepackte Linux-Version unter Xvfb ohne Konto und wartet, bis das Hauptfenster
# geladen ist. Läuft in den Workflows nach dem Linux-Build, geht aber auch von Hand:
#   scripts/linux-smoke.sh release/Plenum-0.1.0-linux-x86_64.AppImage
# Die AppImage entpackt sich dafür selbst (APPIMAGE_EXTRACT_AND_RUN), ein Runner hat kein FUSE.
set -euo pipefail

app="$(realpath "$1")"
port="${SMOKE_PORT:-9333}"
work="$(mktemp -d)"
log="$work/app.log"
chmod +x "$app"

# Eigene Prozessgruppe, damit am Ende App, Xvfb und Hilfsprozesse zusammen enden. Die entpackte
# AppImage landet in TMPDIR und verschwindet mit dem Arbeitsordner.
APPIMAGE_EXTRACT_AND_RUN=1 TMPDIR="$work" PLENUM_USER_DATA_DIR="$work/data" TM_DEBUG_PORT="$port" \
  setsid xvfb-run -a -s "-screen 0 1400x1000x24" "$app" >"$log" 2>&1 &
pid=$!

ok=false
for _ in $(seq 1 90); do
  if curl -fs "http://127.0.0.1:$port/json/list" 2>/dev/null | grep -q '#/main'; then
    ok=true
    break
  fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
done

kill -TERM -- "-$pid" 2>/dev/null || true
sleep 2
kill -KILL -- "-$pid" 2>/dev/null || true

cat "$log"
rm -rf "$work"
if [[ "$ok" != true ]]; then
  echo "::error::$app hat das Hauptfenster nicht geladen"
  exit 1
fi
echo "Hauptfenster geladen: $app"
