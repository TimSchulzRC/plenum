#!/bin/sh
# Installs the Plenum headless client on Linux or macOS (docs/headless.md):
#
#   curl -fsSL https://raw.githubusercontent.com/TimSchulzRC/plenum/main/scripts/install-headless.sh | sh
#
# Puts the app in ~/.local/share/plenum, the command "plenum" in ~/.local/bin and a service for the current
# user: systemd on Linux, a LaunchAgent on macOS. Needs no root. On Linux only sudo once if libraries are missing
# (apt) or to keep the service running without a login (loginctl enable-linger). Running it again updates Plenum.
# Accounts and sign-ins stay in Plenum's data folder (~/.config/Plenum, on macOS ~/Library/Application
# Support/Plenum).
#
# Environment:
#   PLENUM_PACKAGE      file or URL of a package to install instead of the newest release on GitHub: the AppImage on
#                       Linux, the ZIP on macOS
#   PLENUM_HOME         where the app goes (default ~/.local/share/plenum)
#   PLENUM_BIN          where the command goes (default ~/.local/bin)
#   PLENUM_NO_SERVICE   1: no service, start Plenum yourself with "plenum serve"
#
# Everything runs inside main(), so "curl | sh" reads the whole script before it starts.

# German quotation marks („…“) in the messages are intended.
# shellcheck disable=SC1111

set -eu

REPO=TimSchulzRC/plenum
RAW="https://raw.githubusercontent.com/$REPO/main/scripts"
OS=$(uname -s)
# Name of the LaunchAgent on macOS
LABEL=io.github.timschulzrc.plenum
# First lines of the files this script writes. Uninstall and later installs touch only files that carry them.
MARK_HOME="Plenum headless client, installed by install-headless.sh"
MARK_COMMAND='# Command "plenum" for the Plenum headless client, written by install-headless.sh.'
MARK_UNIT="# Plenum headless client, written by install-headless.sh"
MARK_PLIST="<!-- Plenum headless client, written by install-headless.sh -->"

case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in
  de*) DE=1 ;;
  *) DE=0 ;;
esac

# say "Deutsch" "English"
say() {
  if [ "$DE" = 1 ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi
}

die() {
  say "$1" "$2" >&2
  exit 1
}

# ---------- Linux and macOS differ here ----------

sha256() {
  if [ "$OS" = Darwin ]; then shasum -a 256 "$1"; else sha256sum "$1"; fi | awk '{ print $1 }'
}

# with_timeout <seconds> <command…>. macOS has no timeout(1): perl sets an alarm that survives exec.
with_timeout() {
  secs=$1
  shift
  if [ "$OS" = Darwin ]; then
    perl -e 'alarm shift; exec @ARGV or exit 127' "$secs" "$@"
  else
    timeout -k 2 "$secs" "$@"
  fi
}

# Locks file descriptor 9. macOS has no flock(1): perl locks the open file that the shell holds, so the lock
# stays until the shell ends.
lock_fd9() {
  if [ "$OS" = Darwin ]; then
    perl -MFcntl=:flock -e 'open(my $fh, ">&=", 9) or exit 2; flock($fh, LOCK_EX | LOCK_NB) or exit 1'
  else
    flock -n 9
  fi
}

# A process that has not ended. kill -0 also reaches one that has ended but was not waited for.
alive() {
  if [ "$OS" = Darwin ]; then
    state=$(ps -o stat= -p "$1" 2>/dev/null) || return 1
    case "$state" in "" | Z*) return 1 ;; esac
    return 0
  fi
  [ -d "/proc/$1" ] && ! grep -q '^State:[[:space:]]*Z' "/proc/$1/status" 2>/dev/null
}

# The app bundle in an unpacked macOS app folder
bundle_in() {
  for b in "$1"/*.app; do
    [ -d "$b" ] && printf '%s' "$b" && return 0
  done
  return 1
}

# Program, app.asar and the start of the server inside an unpacked app folder
exe_in() {
  if [ "$OS" = Darwin ]; then
    b=$(bundle_in "$1") || return 1
    printf '%s/Contents/MacOS/%s' "$b" "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$b/Contents/Info.plist")"
  else
    printf '%s/plenum' "$1"
  fi
}

asar_in() {
  if [ "$OS" = Darwin ]; then
    b=$(bundle_in "$1") || return 1
    printf '%s/Contents/Resources/app.asar' "$b"
  else
    printf '%s/resources/app.asar' "$1"
  fi
}

# Runs the command line of the app in an unpacked folder: cli <folder> <arguments…>
cli() {
  dir=$1
  shift
  ELECTRON_RUN_AS_NODE=1 "$(exe_in "$dir")" "$(asar_in "$dir")/out/cli/cli.js" "$@"
}

# Newest build for this system on GitHub, nightlies included. On macOS the full ZIP, not the patch.
release_url() {
  json=$(curl -fsSL -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/$REPO/releases?per_page=20") ||
    die "GitHub ist nicht erreichbar." "Cannot reach GitHub."
  if [ "$OS" = Darwin ]; then pattern="/Plenum-[^\"/]*-mac-$1\\.zip"; else pattern="-linux-$1\\.AppImage"; fi
  printf '%s' "$json" | grep -o "\"browser_download_url\": *\"[^\"]*$pattern\"" | head -n 1 | sed 's/.*"\(https:[^"]*\)"$/\1/'
}

# ---------- Linux: libraries ----------

# Debian package for a library the app links against
deb_package() {
  case "$1" in
    libnss3.so | libnssutil3.so | libsmime3.so) echo libnss3 ;;
    libnspr4.so | libplc4.so | libplds4.so) echo libnspr4 ;;
    libatk-1.0.so.0) echo libatk1.0-0 ;;
    libatk-bridge-2.0.so.0) echo libatk-bridge2.0-0 ;;
    libatspi.so.0) echo libatspi2.0-0 ;;
    libcups.so.2) echo libcups2 ;;
    libdbus-1.so.3) echo libdbus-1-3 ;;
    libcairo.so.2) echo libcairo2 ;;
    libgtk-3.so.0 | libgdk-3.so.0) echo libgtk-3-0 ;;
    libpango-1.0.so.0) echo libpango-1.0-0 ;;
    libpangocairo-1.0.so.0) echo libpangocairo-1.0-0 ;;
    libX11.so.6) echo libx11-6 ;;
    libXcomposite.so.1) echo libxcomposite1 ;;
    libXdamage.so.1) echo libxdamage1 ;;
    libXext.so.6) echo libxext6 ;;
    libXfixes.so.3) echo libxfixes3 ;;
    libXrandr.so.2) echo libxrandr2 ;;
    libgbm.so.1) echo libgbm1 ;;
    libdrm.so.2) echo libdrm2 ;;
    libexpat.so.1) echo libexpat1 ;;
    libxcb.so.1) echo libxcb1 ;;
    libxkbcommon.so.0) echo libxkbcommon0 ;;
    libudev.so.1) echo libudev1 ;;
    libasound.so.2) echo libasound2 ;;
    libglib-2.0.so.0 | libgobject-2.0.so.0 | libgio-2.0.so.0 | libgmodule-2.0.so.0) echo libglib2.0-0 ;;
    *) return 1 ;;
  esac
}

# Missing libraries on one line, separated by spaces
missing_libraries() {
  ldd "$1" 2>/dev/null | awk '/not found/ { print $1 }' | sort -u | tr '\n' ' ' | sed 's/ *$//'
}

# Libraries the app needs but the system lacks. On Debian and Ubuntu they come from apt, elsewhere the
# script names them.
install_libraries() {
  missing=$(missing_libraries "$1")
  [ -z "$missing" ] && return 0
  if ! command -v apt-get >/dev/null 2>&1; then
    die "Plenum braucht diese Bibliotheken, die hier fehlen: $missing. Installiere sie mit dem Paketmanager und starte das Skript noch einmal." \
      "Plenum needs these libraries, which are missing here: $missing. Install them with your package manager and run the script again."
  fi
  packages=""
  for lib in $missing; do
    pkg=$(deb_package "$lib") || die "Unbekannte Bibliothek $lib fehlt. Installiere sie und starte das Skript noch einmal." "Unknown library $lib is missing. Install it and run the script again."
    case " $packages " in *" $pkg "*) ;; *) packages="$packages $pkg" ;; esac
  done
  sudo=sudo
  $sudo apt-get update -qq </dev/null || die "apt-get update ist fehlgeschlagen." "apt-get update failed."
  # Since Debian 13 and Ubuntu 24.04 many libraries carry the suffix t64 (libasound2t64). The old name is then
  # only virtual, and on Ubuntu several packages provide it, so apt would not pick one.
  resolved=""
  for pkg in $packages; do
    if apt-cache show "${pkg}t64" >/dev/null 2>&1; then pkg="${pkg}t64"; fi
    resolved="$resolved $pkg"
  done
  packages=$resolved
  say "Plenum braucht noch diese Pakete:$packages" "Plenum still needs these packages:$packages"
  # shellcheck disable=SC2086
  $sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends $packages </dev/null >/dev/null 9>&- || die "Die Pakete ließen sich nicht installieren." "Could not install the packages."
  missing=$(missing_libraries "$1")
  [ -z "$missing" ] || die "Es fehlen immer noch: $missing" "Still missing: $missing"
}

# ---------- Generated files ----------

# Value in single quotes for the generated command
quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

# Path in double quotes for ExecStart, % doubled. systemd refuses ", \ and $ in the program path, main() rejects
# such folders.
unit_quote() {
  printf '"%s"' "$(printf '%s' "$1" | sed -e 's/%/%%/g')"
}

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

# Our files carry the mark in the first or second line (after #!/bin/sh or <?xml …?>)
is_ours() {
  [ -f "$1" ] && head -n 2 "$1" 2>/dev/null | grep -qxF "$2"
}

write_command() {
  mkdir -p "$BIN_DIR"
  tmp="$BIN_DIR/.plenum.$$"
  app="$APP_HOME/app"
  # update and uninstall keep the folders and the service setting of this installation
  keep="PLENUM_HOME=$(quote "$APP_HOME") PLENUM_BIN=$(quote "$BIN_DIR") PLENUM_NO_SERVICE=$(quote "${PLENUM_NO_SERVICE:-}")"
  if [ "$OS" = Darwin ]; then
    start="exec $(quote "$(exe_in "$app")") --headless \"\$@\""
  else
    start="exec $(quote "$app/AppRun") --headless --ozone-platform=headless \"\$@\""
  fi
  cat >"$tmp" <<EOF
#!/bin/sh
$MARK_COMMAND
# Every update writes it again.
case "\${1:-}" in
  serve)
    shift
    $start
    ;;
  update)
    # Download first: "curl | sh" would end without error if the download fails
    script=\$(mktemp) || exit 1
    if curl -fsSL -o "\$script" $(quote "$RAW/install-headless.sh"); then
      env $keep sh "\$script"
      status=\$?
    else
      echo "plenum update: download failed" >&2
      status=1
    fi
    rm -f "\$script"
    exit "\$status"
    ;;
  uninstall)
    exec env $keep sh $(quote "$APP_HOME/uninstall.sh")
    ;;
  *)
    ELECTRON_RUN_AS_NODE=1 exec $(quote "$(exe_in "$app")") $(quote "$(asar_in "$app")/out/cli/cli.js") "\$@"
    ;;
esac
EOF
  chmod 755 "$tmp"
  mv -f "$tmp" "$BIN_DIR/plenum"
}

copy_uninstaller() {
  case "$0" in
    */install-headless.sh)
      if [ -f "${0%/*}/uninstall-headless.sh" ]; then
        cp "${0%/*}/uninstall-headless.sh" "$APP_HOME/uninstall.sh"
        return
      fi
      ;;
  esac
  curl -fsSL -o "$APP_HOME/uninstall.sh" "$RAW/uninstall-headless.sh" ||
    say "Das Skript zum Entfernen ließ sich nicht laden, „plenum uninstall“ geht deshalb nicht." \
      "Could not download the uninstall script, so \"plenum uninstall\" will not work."
}

# ---------- Service: systemd on Linux, LaunchAgent on macOS ----------

# Can this script manage the service right now? On macOS only in a session with a login at the Mac.
service_available() {
  [ -z "${PLENUM_NO_SERVICE:-}" ] || return 1
  if [ "$OS" = Darwin ]; then
    launchctl print "gui/$(id -u)" >/dev/null 2>&1
  else
    command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1
  fi
}

service_file() {
  if [ "$OS" = Darwin ]; then printf '%s' "$AGENT_DIR/$LABEL.plist"; else printf '%s' "$UNIT_DIR/plenum.service"; fi
}

service_mark() {
  if [ "$OS" = Darwin ]; then printf '%s' "$MARK_PLIST"; else printf '%s' "$MARK_UNIT"; fi
}

service_running() {
  if [ "$OS" = Darwin ]; then
    launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | grep -q 'state = running'
  else
    systemctl --user is-active --quiet plenum 2>/dev/null
  fi
}

service_stop() {
  if [ "$OS" = Darwin ]; then
    launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
  else
    systemctl --user stop plenum >/dev/null 2>&1
  fi
}

# Starts the service, or restarts it if it runs
service_start() {
  if [ "$OS" = Darwin ]; then
    launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$(id -u)" "$(service_file)" 9>&-
  else
    systemctl --user restart plenum 9>&-
  fi
}

# Where the service writes its output
service_log_hint() {
  if [ "$OS" = Darwin ]; then printf '%s' "$APP_HOME/plenum.log"; else printf 'journalctl --user -u plenum'; fi
}

write_service() {
  if [ "$OS" = Darwin ]; then
    mkdir -p "$AGENT_DIR"
    cat >"$(service_file)" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
$MARK_PLIST
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml_escape "$BIN_DIR/plenum")</string>
    <string>serve</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$APP_HOME/plenum.log")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$APP_HOME/plenum.log")</string>
</dict>
</plist>
EOF
    plutil -lint "$(service_file)" >/dev/null || die "Die Datei des Dienstes ist ungültig." "The service file is invalid."
    return 0
  fi
  mkdir -p "$UNIT_DIR"
  cat >"$UNIT_DIR/plenum.service" <<EOF
$MARK_UNIT
[Unit]
Description=Plenum headless client (MCP server for agents)
After=network-online.target

[Service]
ExecStart=$(unit_quote "$BIN_DIR/plenum") serve
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable plenum >/dev/null 2>&1
}

# Without lingering, systemd stops user services at logout and starts them only at the next login. A LaunchAgent
# on macOS starts with the login at the Mac.
keep_running() {
  [ "$OS" = Darwin ] && return 0
  user=$(id -un)
  [ "$(loginctl show-user "$user" -p Linger --value 2>/dev/null || true)" = yes ] && return 0
  loginctl enable-linger "$user" 2>/dev/null && return 0
  say "Damit Plenum auch ohne Anmeldung läuft, braucht „loginctl enable-linger“ einmal sudo." \
    "To keep Plenum running without a login, \"loginctl enable-linger\" needs sudo once."
  sudo loginctl enable-linger "$user" </dev/null ||
    say "Das ging nicht. Plenum läuft nur, solange du angemeldet bist. Später: sudo loginctl enable-linger $user" \
      "That did not work. Plenum runs only while you are logged in. Later: sudo loginctl enable-linger $user"
}

# ---------- Install ----------

# Only one install or update at a time. The lock goes when the process ends, also after kill -9. Programs
# that keep running (the service, apt) get "9>&-" so they do not hold the lock.
# The file is never deleted while installing: a second run would lock a new file.
take_lock() {
  exec 9>"$APP_HOME/.install.lock"
  lock_fd9 || die "Plenum wird gerade schon installiert, aktualisiert oder entfernt." "Plenum is already being installed, updated or removed."
}

# Is PLENUM_HOME empty? A lock file alone counts as empty: uninstall stopped between its last two steps.
home_is_empty() {
  for f in "$APP_HOME"/* "$APP_HOME"/.[!.]* "$APP_HOME"/..?*; do
    [ -e "$f" ] || continue
    [ "$f" = "$APP_HOME/.install.lock" ] && continue
    return 1
  done
  return 0
}

# Is PLENUM_HOME a folder this script created?
home_is_ours() {
  [ -f "$APP_HOME/.plenum-headless" ] && [ "$(head -n 1 "$APP_HOME/.plenum-headless" 2>/dev/null)" = "$MARK_HOME" ]
}

SWAPPED=0
SERVICE=0
RUNNING=0
PROBE=
PROBE_DIR=

# Runs on every exit. Once the old version is stopped or moved, any failure puts it back.
cleanup() {
  status=$?
  set +e
  stop_probe
  if [ "$SWAPPED" = 1 ] && [ "$status" != 0 ]; then restore_previous; fi
  rm -rf "${STAGE:-}" "${PROBE_DIR:-}"
  exit "$status"
}

restore_previous() {
  restored=0
  if [ -d "$APP_HOME/app.old" ]; then
    if [ "$SERVICE" = 1 ]; then service_stop; fi
    rm -rf "$APP_HOME/app" && mv "$APP_HOME/app.old" "$APP_HOME/app" && restored=1
  fi
  if [ "$RUNNING" = 1 ]; then
    write_command
    service_start >/dev/null 2>&1
    if wait_for_server; then
      say "Das Update ist fehlgeschlagen, die bisherige Version läuft wieder." "The update failed, the previous version is running again." >&2
      return 0
    fi
  fi
  if [ "$restored" = 1 ]; then
    write_command
    say "Das Update ist fehlgeschlagen, die bisherige Version ist wieder installiert." "The update failed, the previous version is installed again." >&2
  fi
}

# Up to a minute. Each "plenum status" gets at most 5 seconds: a server that accepts the connection and then
# hangs must not stretch the wait.
wait_for_server() {
  end=$(($(date +%s) + 60))
  while left=$((end - $(date +%s))) && [ "$left" -gt 0 ]; do
    if with_timeout "$(cap5 "$left")" "$BIN_DIR/plenum" status >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

# The time left, but at most 5 seconds
cap5() {
  if [ "$1" -gt 5 ]; then echo 5; else echo "$1"; fi
}

# Starts the new version once with an empty data folder and an MCP port of its own, so a running Plenum keeps
# running and no account signs in. Only a version that answers "plenum status" replaces the old one, also
# without a service, where the script cannot start Plenum itself. The folder sits in /tmp: the path of the
# socket in it may not be longer than about 100 characters. Usage data stays off, whatever the installed
# Plenum has set.
probe_server() {
  # Called in an || list, where set -e does not apply: each step returns on its own
  PROBE_DIR=$(mktemp -d /tmp/plenum-probe.XXXXXX) || return 1
  printf '{"port": %s}\n' $((40000 + $$ % 20000)) >"$PROBE_DIR/mcp.json" || return 1
  printf '{"usageData": false}\n' >"$PROBE_DIR/settings.json" || return 1
  # Started directly, not through a function: $! has to be the app, which stop_probe ends. The platform
  # "headless" exists only on Linux.
  if [ "$OS" = Darwin ]; then
    PLENUM_USER_DATA_DIR="$PROBE_DIR" "$(exe_in "$new")" --headless 9>&- >"$STAGE/probe.log" 2>&1 &
  else
    PLENUM_USER_DATA_DIR="$PROBE_DIR" "$new/AppRun" --headless --ozone-platform=headless 9>&- >"$STAGE/probe.log" 2>&1 &
  fi
  PROBE=$!
  started=1
  end=$(($(date +%s) + 60))
  while left=$((end - $(date +%s))) && [ "$left" -gt 0 ] && alive "$PROBE"; do
    if PLENUM_USER_DATA_DIR="$PROBE_DIR" ELECTRON_RUN_AS_NODE=1 with_timeout "$(cap5 "$left")" "$(exe_in "$new")" "$(asar_in "$new")/out/cli/cli.js" status >/dev/null 2>&1; then
      started=0
      break
    fi
    sleep 1
  done
  stop_probe
  rm -rf "$PROBE_DIR"
  PROBE_DIR=
  if [ "$started" != 0 ]; then tail -n 5 "$STAGE/probe.log" >&2; fi
  return "$started"
}

stop_probe() {
  [ -n "$PROBE" ] || return 0
  kill "$PROBE" 2>/dev/null
  i=0
  while [ "$i" -lt 10 ] && alive "$PROBE"; do
    sleep 1
    i=$((i + 1))
  done
  kill -9 "$PROBE" 2>/dev/null
  wait "$PROBE" 2>/dev/null
  PROBE=
}

# The new version must answer before the old one goes. If anything fails after the old one stopped,
# cleanup() puts it back.
swap_and_start() {
  if service_available; then SERVICE=1; fi
  if [ "$SERVICE" = 1 ] && is_ours "$(service_file)" "$(service_mark)" && service_running; then
    RUNNING=1
  fi
  rm -rf "$APP_HOME/app.old"
  SWAPPED=1
  if [ "$RUNNING" = 1 ]; then service_stop; fi
  if [ -d "$APP_HOME/app" ]; then mv "$APP_HOME/app" "$APP_HOME/app.old"; fi
  mv "$new" "$APP_HOME/app"
  copy_uninstaller
  write_command

  if [ "$SERVICE" = 0 ]; then
    SWAPPED=0
    rm -rf "$APP_HOME/app.old"
    say "" ""
    if [ "$OS" = Darwin ] && [ -z "${PLENUM_NO_SERVICE:-}" ]; then
      say "Plenum ist installiert. Ohne Anmeldung am Mac (nur SSH) gibt es keinen LaunchAgent. Starte Plenum selbst: plenum serve" \
        "Plenum is installed. Without a login at the Mac (SSH only) there is no LaunchAgent. Start Plenum yourself: plenum serve"
    else
      say "Plenum ist installiert. Ohne Dienst startest du es selbst: plenum serve" \
        "Plenum is installed. Without a service, start it yourself: plenum serve"
    fi
    return 0
  fi
  write_service
  keep_running
  service_start
  say "Plenum startet …" "Starting Plenum…"
  wait_for_server || die "Plenum ist nicht gestartet. $(service_log_hint) zeigt, warum." \
    "Plenum did not start. $(service_log_hint) shows why."
  SWAPPED=0
  rm -rf "$APP_HOME/app.old"
  say "" ""
  if [ "$OS" = Darwin ]; then
    say "Plenum läuft ohne Fenster und Dock-Symbol und startet mit deiner Anmeldung am Mac." \
      "Plenum is running without a window or Dock icon and starts when you log in to the Mac."
  else
    say "Plenum läuft als Dienst „plenum“ und startet mit dem Rechner." "Plenum is running as the service \"plenum\" and starts with the machine."
  fi
}

# Downloads or copies the package to $1 and checks it against the release's checksums
fetch_package() {
  file=$1
  if [ -n "${PLENUM_PACKAGE:-}" ]; then
    case "$PLENUM_PACKAGE" in
      http://* | https://*) curl -fL --progress-bar -o "$file" "$PLENUM_PACKAGE" || die "Download fehlgeschlagen." "Download failed." ;;
      *) cp "$PLENUM_PACKAGE" "$file" ;;
    esac
    return 0
  fi
  url=$(release_url "$arch")
  [ -n "$url" ] || die "Auf GitHub gibt es noch keine Version für dieses System." "There is no build for this system on GitHub yet."
  name=${url##*/}
  say "Lade $name …" "Downloading $name…"
  curl -fL --progress-bar -o "$file" "$url" || die "Download fehlgeschlagen." "Download failed."
  expected=$(curl -fsSL "${url%/*}/SHA256SUMS.txt" | awk -v n="$name" '$2 == n || $2 == "*" n { print $1 }')
  [ -n "$expected" ] || die "Für $name gibt es keine Prüfsumme." "There is no checksum for $name."
  [ "$expected" = "$(sha256 "$file")" ] || die "Die Prüfsumme von $name stimmt nicht." "The checksum of $name does not match."
}

# Unpacks the package into $STAGE/app. Unpacked, the AppImage needs no FUSE and starts like any other program.
unpack() {
  if [ "$OS" = Darwin ]; then
    mkdir -p "$STAGE/zip"
    # ditto keeps the symbolic links and the signature of the frameworks
    ditto -x -k "$1" "$STAGE/zip" || die "Entpacken fehlgeschlagen." "Could not unpack the ZIP."
    rm -f "$1"
    bundle=$(bundle_in "$STAGE/zip") || die "Im ZIP fehlt die App." "The ZIP does not contain the app."
    mkdir -p "$STAGE/app"
    mv "$bundle" "$STAGE/app/"
    rm -rf "$STAGE/zip"
  else
    chmod +x "$1"
    (cd "$STAGE" && ./Plenum.AppImage --appimage-extract >/dev/null) || die "Entpacken fehlgeschlagen." "Could not unpack the AppImage."
    rm -f "$1"
    mv "$STAGE/squashfs-root" "$STAGE/app"
  fi
  new="$STAGE/app"
  [ -x "$(exe_in "$new")" ] || die "Im Paket fehlt das Programm." "The package does not contain the program."
}

main() {
  case "$OS" in
    Linux | Darwin) ;;
    *) die "Dieses Skript ist für Linux und macOS. Unter Windows: scripts/install-headless.ps1" "This script is for Linux and macOS. On Windows: scripts/install-headless.ps1" ;;
  esac
  [ "$(id -u)" != 0 ] || die "Bitte als normaler Benutzer ausführen, nicht als root. Plenum läuft als Dienst dieses Benutzers." \
    "Run this as your normal user, not as root. Plenum runs as a service of that user."
  case "$OS:$(uname -m)" in
    Linux:x86_64 | Linux:amd64) arch=x86_64 ;;
    Linux:aarch64 | Linux:arm64) arch=arm64 ;;
    Darwin:arm64) arch=arm64 ;;
    Darwin:x86_64) arch=x64 ;;
    *) die "Für $OS $(uname -m) gibt es keine Version." "There is no build for $OS $(uname -m)." ;;
  esac
  if [ "$OS" = Darwin ]; then tools="curl shasum ditto perl launchctl plutil"; else tools="curl sha256sum ldd flock timeout"; fi
  for tool in $tools; do
    command -v "$tool" >/dev/null 2>&1 || die "$tool fehlt." "$tool is missing."
  done

  APP_HOME=${PLENUM_HOME:-$HOME/.local/share/plenum}
  BIN_DIR=${PLENUM_BIN:-$HOME/.local/bin}
  UNIT_DIR=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
  AGENT_DIR=$HOME/Library/LaunchAgents
  for dir in "$APP_HOME" "$BIN_DIR" "$UNIT_DIR"; do
    case "$dir" in
      *'"'* | *\\* | *'$'* | *"
"*) die "$dir enthält Zeichen, die der Dienst nicht annimmt (\" \\ \$ oder einen Zeilenumbruch)." "$dir contains characters the service does not accept (\" \\ \$ or a line break)." ;;
      /*) ;;
      *) die "$dir ist kein absoluter Pfad." "$dir is not an absolute path." ;;
    esac
  done
  # Uninstall deletes PLENUM_HOME, so it has to be a folder of its own
  if [ -d "$APP_HOME" ] && ! home_is_ours && ! home_is_empty; then
    die "$APP_HOME gibt es schon, und es gehört nicht zu Plenum. Wähle mit PLENUM_HOME einen eigenen Ordner." \
      "$APP_HOME already exists and does not belong to Plenum. Choose a folder of its own with PLENUM_HOME."
  fi
  if [ -e "$BIN_DIR/plenum" ] && ! is_ours "$BIN_DIR/plenum" "$MARK_COMMAND"; then
    die "$BIN_DIR/plenum gibt es schon und stammt nicht von diesem Skript. Wähle mit PLENUM_BIN einen anderen Ordner." \
      "$BIN_DIR/plenum already exists and was not written by this script. Choose another folder with PLENUM_BIN."
  fi
  if [ -e "$(service_file)" ] && ! is_ours "$(service_file)" "$(service_mark)"; then
    die "Es gibt schon einen anderen Dienst „plenum“ ($(service_file))." \
      "There is already another service \"plenum\" ($(service_file))."
  fi
  # Also one from elsewhere: on Linux from /etc/systemd/user, on macOS loaded from another file
  if service_available; then
    if [ "$OS" = Darwin ]; then
      fragment=$(launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | awk '$1 == "path" && $2 == "=" { sub(/^[^=]*= /, ""); print; exit }' || true)
      if [ -n "$fragment" ] && [ "$fragment" != "$(service_file)" ]; then
        die "Es gibt schon einen anderen Dienst $LABEL ($fragment)." "There is already another service $LABEL ($fragment)."
      fi
    else
      fragment=$(systemctl --user show plenum -p FragmentPath --value 2>/dev/null || true)
      if [ -n "$fragment" ] && ! is_ours "$fragment" "$MARK_UNIT"; then
        die "Es gibt schon einen anderen Dienst „plenum“ ($fragment)." "There is already another service \"plenum\" ($fragment)."
      fi
    fi
  fi
  mkdir -p "$APP_HOME"
  take_lock
  printf '%s\n' "$MARK_HOME" >"$APP_HOME/.plenum-headless"
  trap cleanup EXIT
  trap 'exit 130' INT TERM HUP

  # A run that failed between the two moves left only app.old
  if [ ! -d "$APP_HOME/app" ] && [ -d "$APP_HOME/app.old" ]; then mv "$APP_HOME/app.old" "$APP_HOME/app"; fi
  STAGE="$APP_HOME/.new"
  rm -rf "$STAGE"
  mkdir -p "$STAGE"
  if [ "$OS" = Darwin ]; then package="$STAGE/Plenum.zip"; else package="$STAGE/Plenum.AppImage"; fi

  fetch_package "$package"
  unpack "$package"
  if [ "$OS" = Linux ]; then install_libraries "$(exe_in "$new")"; fi
  # The new version has to run before it replaces the old one
  cli "$new" help >/dev/null 2>&1 ||
    die "Die neue Version startet nicht, die bisherige bleibt." "The new version does not start, the previous one stays."
  say "Probestart der neuen Version …" "Test start of the new version…"
  probe_server || die "Die neue Version startet nicht ohne Fenster, die bisherige bleibt." \
    "The new version does not start without a window, the previous one stays."
  rm -f "$STAGE/probe.log"

  swap_and_start

  case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *)
      say "$BIN_DIR steht noch nicht im PATH. Öffne eine neue Shell oder führe aus: export PATH=\"$BIN_DIR:\$PATH\"" \
        "$BIN_DIR is not in your PATH yet. Open a new shell or run: export PATH=\"$BIN_DIR:\$PATH\""
      ;;
  esac
  say "Weiter mit: plenum login (Microsoft) oder plenum sync login (Konten deiner anderen Geräte)" \
    "Next: plenum login (Microsoft) or plenum sync login (accounts of your other devices)"
}

main "$@"
