#!/bin/sh
# For CI only: installs the headless client from a package with scripts/install-headless.sh, checks
# "plenum status" and the Microsoft sign-in as text, then removes everything with "plenum uninstall", the data
# folder of Plenum included. Runs in .github/workflows/headless.yml on Linux and macOS:
#
#   scripts/headless-smoke.sh release/Plenum-0.1.0-linux-x86_64.AppImage
set -eu

[ -n "${CI:-}" ] || {
  echo "Only for CI: this deletes the data folder of Plenum." >&2
  exit 1
}
pkg="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
export PLENUM_PACKAGE="$pkg" LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
OS=$(uname -s)
bin="$HOME/.local/bin"
app_home="$HOME/.local/share/plenum"
if [ "$OS" = Darwin ]; then data="$HOME/Library/Application Support/Plenum"; else data="$HOME/.config/Plenum"; fi

# timeout(1) is missing on macOS
with_timeout() {
  perl -e 'alarm shift; exec @ARGV or exit 127' "$@"
}

fail() {
  echo "::error::$1"
  exit 1
}

# No usage data from CI, release builds carry the key
mkdir -p "$data"
printf '{"usageData": false}\n' >"$data/settings.json"

echo "== Install"
sh scripts/install-headless.sh

served=""
if ! with_timeout 10 "$bin/plenum" status >/dev/null 2>&1; then
  echo "No service on this runner, starting plenum serve"
  "$bin/plenum" serve >"${RUNNER_TEMP:-/tmp}/plenum-serve.log" 2>&1 &
  served=$!
  i=0
  until with_timeout 5 "$bin/plenum" status >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -lt 60 ] || fail "plenum serve did not answer"
    sleep 1
  done
fi

echo "== plenum status"
status=$(with_timeout 10 "$bin/plenum" status)
echo "$status"
echo "$status" | grep -q 'Plenum is running without a window.' || fail "unexpected status"
echo "$status" | grep -q 'No account yet' || fail "the data folder was not empty"

if [ "$OS" = Darwin ]; then
  echo "== Dock"
  # A Dock icon means type "Foreground". Without one macOS lists the app as UIElement.
  entry=$(lsappinfo list | awk -v dir="$app_home/app/" 'index($0, "bundle path=\"" dir) { found = 1 } found && /type=/ { print; exit }')
  echo "${entry:-no entry in lsappinfo}"
  case "$entry" in *'type="Foreground"'*) fail "Plenum has a Dock icon" ;; esac
fi

echo "== plenum login nobody@example.com"
# Microsoft's sign-in page as text. Without input the command gives up, and the new account goes again.
out=$(with_timeout 120 "$bin/plenum" login nobody@example.com </dev/null 2>&1 || true)
echo "$out"
echo "$out" | grep -q 'New account nobody@example.com' || fail "login did not start"
echo "$out" | grep -Eq 'login\.(microsoftonline\.com|live\.com)' || fail "no Microsoft sign-in page"
with_timeout 10 "$bin/plenum" status | grep -q 'No account yet' || fail "the abandoned account stayed"

echo "== Uninstall"
if [ -n "$served" ]; then
  kill "$served"
  wait "$served" || true
fi
PLENUM_PURGE=1 "$bin/plenum" uninstall
[ ! -e "$bin/plenum" ] || fail "the command is still there"
[ ! -e "$app_home" ] || fail "$app_home is still there"
[ ! -e "$data" ] || fail "$data is still there"
if [ "$OS" = Darwin ]; then
  [ ! -e "$HOME/Library/LaunchAgents/io.github.timschulzrc.plenum.plist" ] || fail "the LaunchAgent is still there"
  if launchctl print "gui/$(id -u)/io.github.timschulzrc.plenum" >/dev/null 2>&1; then fail "the LaunchAgent still runs"; fi
else
  if systemctl --user is-active --quiet plenum 2>/dev/null; then fail "the service still runs"; fi
fi
sleep 2
if ps -axo command | grep -F "$app_home/app" | grep -v grep; then fail "Plenum still runs"; fi
echo "Headless client on $OS: install, status, sign-in page and uninstall work."
