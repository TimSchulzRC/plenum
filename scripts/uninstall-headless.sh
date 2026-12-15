#!/bin/sh
# Removes the Plenum headless client that install-headless.sh set up on Linux or macOS (docs/headless.md):
#
#   plenum uninstall
#   curl -fsSL https://raw.githubusercontent.com/TimSchulzRC/plenum/main/scripts/uninstall-headless.sh | sh
#
# Stops and removes the service, the app and the command, but only what install-headless.sh wrote: the files
# carry its mark. Asks before it deletes accounts and sign-ins (~/.config/Plenum, on macOS
# ~/Library/Application Support/Plenum). PLENUM_PURGE=1 deletes them without asking, PLENUM_PURGE=0 keeps them.
# Same variables as install-headless.sh: PLENUM_HOME, PLENUM_BIN.

# German quotation marks („…“) in the messages are intended.
# shellcheck disable=SC1111

set -eu

OS=$(uname -s)
LABEL=io.github.timschulzrc.plenum

case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in
  de*) DE=1 ;;
  *) DE=0 ;;
esac

say() {
  if [ "$DE" = 1 ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi
}

# Marks from install-headless.sh
MARK_HOME="Plenum headless client, installed by install-headless.sh"
MARK_COMMAND='# Command "plenum" for the Plenum headless client, written by install-headless.sh.'
MARK_UNIT="# Plenum headless client, written by install-headless.sh"
MARK_PLIST="<!-- Plenum headless client, written by install-headless.sh -->"

is_ours() {
  [ -f "$1" ] && head -n 2 "$1" 2>/dev/null | grep -qxF "$2"
}

# Locks file descriptor 9 like install-headless.sh: flock(1) on Linux, perl on macOS
lock_fd9() {
  if [ "$OS" = Darwin ]; then
    perl -MFcntl=:flock -e 'open(my $fh, ">&=", 9) or exit 2; flock($fh, LOCK_EX | LOCK_NB) or exit 1'
  elif command -v flock >/dev/null 2>&1; then
    flock -n 9
  fi
}

# Question on the terminal, also when the script comes through a pipe. Without a terminal: no.
confirm() {
  if [ "$DE" = 1 ]; then printf '%s [j/N] ' "$1"; else printf '%s [y/N] ' "$2"; fi
  answer=""
  if (: </dev/tty) 2>/dev/null && read -r answer </dev/tty; then :; else echo; fi
  case "$answer" in
    j | J | ja | Ja | y | Y | yes | Yes) return 0 ;;
    *) return 1 ;;
  esac
}

remove_service() {
  if [ "$OS" = Darwin ]; then
    plist="$HOME/Library/LaunchAgents/$LABEL.plist"
    is_ours "$plist" "$MARK_PLIST" || return 0
    launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
    rm -f "$plist"
    say "LaunchAgent $LABEL entfernt." "Removed the LaunchAgent $LABEL."
    return 0
  fi
  is_ours "$UNIT_DIR/plenum.service" "$MARK_UNIT" || return 0
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user disable --now plenum >/dev/null 2>&1 || true
  fi
  rm -f "$UNIT_DIR/plenum.service"
  if command -v systemctl >/dev/null 2>&1; then systemctl --user daemon-reload >/dev/null 2>&1 || true; fi
  say "Dienst „plenum“ entfernt." "Removed the service \"plenum\"."
}

# A "plenum serve" outside the service (PLENUM_NO_SERVICE, macOS over SSH) would keep running from the deleted app
# and could write into a deleted data folder again. Ends every process started from the app folder.
stop_running() {
  pids=$(ps -A -o pid= -o args= 2>/dev/null | awk -v p="$APP_HOME/app/" '{ pid = $1; sub(/^ *[0-9]+ /, ""); if (index($0, p) == 1) print pid }')
  [ -n "$pids" ] || return 0
  # shellcheck disable=SC2086 # one process ID per word
  kill $pids 2>/dev/null || true
  i=0
  while [ "$i" -lt 15 ]; do
    left=""
    for pid in $pids; do
      if kill -0 "$pid" 2>/dev/null; then left="$left $pid"; fi
    done
    [ -n "$left" ] || break
    sleep 1
    i=$((i + 1))
  done
  # shellcheck disable=SC2086
  if [ -n "$left" ]; then kill -9 $left 2>/dev/null || true; fi
  say "Plenum beendet." "Stopped Plenum."
}

main() {
  APP_HOME=${PLENUM_HOME:-$HOME/.local/share/plenum}
  BIN_DIR=${PLENUM_BIN:-$HOME/.local/bin}
  UNIT_DIR=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
  # The installed version knows its data folder: builds from pull requests use "Plenum (dev)"
  DATA_DIR=""
  if is_ours "$BIN_DIR/plenum" "$MARK_COMMAND"; then DATA_DIR=$("$BIN_DIR/plenum" data-dir 2>/dev/null || true); fi
  if [ -z "$DATA_DIR" ]; then
    if [ "$OS" = Darwin ]; then
      DATA_DIR=${PLENUM_USER_DATA_DIR:-$HOME/Library/Application Support/Plenum}
    else
      DATA_DIR=${PLENUM_USER_DATA_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/Plenum}
    fi
  fi
  for dir in "$APP_HOME" "$BIN_DIR" "$UNIT_DIR" "$DATA_DIR"; do
    case "$dir" in
      /*) ;;
      *)
        say "$dir ist kein absoluter Pfad." "$dir is not an absolute path." >&2
        exit 1
        ;;
    esac
  done

  # Not while install-headless.sh installs or updates, or another uninstall runs. The marker and the lock file
  # go last, after the question about the data: until then, a new install or uninstall stops, and after Ctrl+C
  # the folder still counts as Plenum's.
  ours=0
  if [ -f "$APP_HOME/.plenum-headless" ] && [ "$(head -n 1 "$APP_HOME/.plenum-headless" 2>/dev/null)" = "$MARK_HOME" ]; then ours=1; fi
  if [ "$ours" = 1 ]; then
    exec 9>"$APP_HOME/.install.lock"
    if ! lock_fd9; then
      say "Plenum wird gerade installiert, aktualisiert oder entfernt. Bitte danach noch einmal." "Plenum is being installed, updated or removed. Please try again afterwards." >&2
      exit 1
    fi
  fi

  remove_service
  if [ "$ours" = 1 ]; then stop_running; fi

  # Only the command install-headless.sh wrote, never a "plenum" from a package
  if is_ours "$BIN_DIR/plenum" "$MARK_COMMAND"; then
    rm -f "$BIN_DIR/plenum"
  fi
  # Only a folder install-headless.sh created, and in it only what the script put there
  if [ -d "$APP_HOME" ]; then
    if [ "$ours" = 1 ]; then
      rm -rf "$APP_HOME/app" "$APP_HOME/app.old" "$APP_HOME/.new" "$APP_HOME/uninstall.sh" "$APP_HOME/plenum.log"
      say "App entfernt ($APP_HOME)." "Removed the app ($APP_HOME)."
    else
      say "$APP_HOME bleibt: Der Ordner stammt nicht von install-headless.sh." "$APP_HOME stays: install-headless.sh did not create it."
    fi
  fi

  if [ -d "$DATA_DIR" ]; then
    purge=${PLENUM_PURGE:-}
    if [ -z "$purge" ]; then
      if confirm "Auch Konten, Anmeldungen und den MCP-Schlüssel löschen ($DATA_DIR)? Plenum mit Fenster auf diesem Rechner nutzt denselben Ordner." \
        "Also delete accounts, sign-ins and the MCP key ($DATA_DIR)? Plenum with a window on this machine uses the same folder."; then
        purge=1
      else
        purge=0
      fi
    fi
    if [ "$purge" = 1 ]; then
      rm -rf "$DATA_DIR"
      say "Konten und Anmeldungen gelöscht." "Deleted accounts and sign-ins."
    else
      say "Konten und Anmeldungen bleiben in $DATA_DIR." "Accounts and sign-ins stay in $DATA_DIR."
    fi
  fi

  if [ "$ours" = 1 ]; then
    rm -f "$APP_HOME/.plenum-headless" "$APP_HOME/.install.lock"
    rmdir "$APP_HOME" 2>/dev/null || true
  fi

  if command -v claude >/dev/null 2>&1; then
    say "Den Eintrag bei Claude Code entfernst du mit: claude mcp remove --scope user plenum" \
      "To remove the entry from Claude Code: claude mcp remove --scope user plenum"
  fi
  say "Plenum ist entfernt." "Plenum is removed."
}

main "$@"
