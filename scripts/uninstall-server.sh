#!/bin/sh
# Removes the Plenum server that install-server.sh set up (docs/headless.md):
#
#   plenum uninstall
#   curl -fsSL https://raw.githubusercontent.com/TimSchulzRC/plenum/main/scripts/uninstall-server.sh | sh
#
# Stops and removes the service, the app and the command, but only what install-server.sh wrote: the files
# carry its mark. Asks before it deletes accounts and sign-ins (~/.config/Plenum). PLENUM_PURGE=1 deletes
# them without asking, PLENUM_PURGE=0 keeps them. Same variables as install-server.sh: PLENUM_HOME, PLENUM_BIN.

# German quotation marks („…“) in the messages are intended.
# shellcheck disable=SC1111

set -eu

case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in
  de*) DE=1 ;;
  *) DE=0 ;;
esac

say() {
  if [ "$DE" = 1 ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi
}

# Marks from install-server.sh
MARK_HOME="Plenum server, installed by install-server.sh"
MARK_COMMAND='# Command "plenum" for the Plenum server, written by install-server.sh.'
MARK_UNIT="# Plenum server, written by install-server.sh"

is_ours() {
  [ -f "$1" ] && head -n 2 "$1" 2>/dev/null | grep -qxF "$2"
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

main() {
  APP_HOME=${PLENUM_HOME:-$HOME/.local/share/plenum}
  BIN_DIR=${PLENUM_BIN:-$HOME/.local/bin}
  UNIT_DIR=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
  DATA_DIR=${PLENUM_USER_DATA_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/Plenum}
  for dir in "$APP_HOME" "$BIN_DIR" "$UNIT_DIR" "$DATA_DIR"; do
    case "$dir" in
      /*) ;;
      *)
        say "$dir ist kein absoluter Pfad." "$dir is not an absolute path." >&2
        exit 1
        ;;
    esac
  done

  # Not while install-server.sh installs or updates, or another uninstall runs. The marker and the lock file go
  # last, after the question about the data: until then, a new install or uninstall stops, and after Ctrl+C the
  # folder still counts as Plenum's.
  ours=0
  if [ -f "$APP_HOME/.plenum-server" ] && [ "$(head -n 1 "$APP_HOME/.plenum-server" 2>/dev/null)" = "$MARK_HOME" ]; then ours=1; fi
  if [ "$ours" = 1 ] && command -v flock >/dev/null 2>&1; then
    exec 9>"$APP_HOME/.install.lock"
    if ! flock -n 9; then
      say "Plenum wird gerade installiert, aktualisiert oder entfernt. Bitte danach noch einmal." "Plenum is being installed, updated or removed. Please try again afterwards." >&2
      exit 1
    fi
  fi

  if is_ours "$UNIT_DIR/plenum.service" "$MARK_UNIT"; then
    if command -v systemctl >/dev/null 2>&1; then
      systemctl --user disable --now plenum >/dev/null 2>&1 || true
    fi
    rm -f "$UNIT_DIR/plenum.service"
    if command -v systemctl >/dev/null 2>&1; then systemctl --user daemon-reload >/dev/null 2>&1 || true; fi
    say "Dienst „plenum“ entfernt." "Removed the service \"plenum\"."
  fi

  # Only the command install-server.sh wrote, never a "plenum" from a package
  if is_ours "$BIN_DIR/plenum" "$MARK_COMMAND"; then
    rm -f "$BIN_DIR/plenum"
  fi
  # Only a folder install-server.sh created, and in it only what the script put there
  if [ -d "$APP_HOME" ]; then
    if [ "$ours" = 1 ]; then
      rm -rf "$APP_HOME/app" "$APP_HOME/app.old" "$APP_HOME/.new" "$APP_HOME/uninstall.sh" "$APP_HOME/.lock"
      say "App entfernt ($APP_HOME)." "Removed the app ($APP_HOME)."
    else
      say "$APP_HOME bleibt: Der Ordner stammt nicht von install-server.sh." "$APP_HOME stays: install-server.sh did not create it."
    fi
  fi

  if [ -d "$DATA_DIR" ]; then
    purge=${PLENUM_PURGE:-}
    if [ -z "$purge" ]; then
      if confirm "Auch Konten, Anmeldungen und den MCP-Schlüssel löschen ($DATA_DIR)? Eine Desktop-Version von Plenum auf diesem Rechner nutzt denselben Ordner." \
        "Also delete accounts, sign-ins and the MCP key ($DATA_DIR)? A desktop version of Plenum on this machine uses the same folder."; then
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
    rm -f "$APP_HOME/.plenum-server" "$APP_HOME/.install.lock"
    rmdir "$APP_HOME" 2>/dev/null || true
  fi

  if command -v claude >/dev/null 2>&1; then
    say "Den Eintrag bei Claude Code entfernst du mit: claude mcp remove --scope user plenum" \
      "To remove the entry from Claude Code: claude mcp remove --scope user plenum"
  fi
  say "Plenum ist entfernt." "Plenum is removed."
}

main "$@"
