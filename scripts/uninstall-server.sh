#!/bin/sh
# Removes the Plenum server that install-server.sh set up (docs/server.md):
#
#   plenum uninstall
#   curl -fsSL https://raw.githubusercontent.com/TimSchulzRC/plenum/main/scripts/uninstall-server.sh | sh
#
# Stops and removes the service, the app and the command. Asks before it deletes accounts and sign-ins
# (~/.config/Plenum). PLENUM_PURGE=1 deletes them without asking, PLENUM_PURGE=0 keeps them.
# Same variables as install-server.sh: PLENUM_HOME, PLENUM_BIN.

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

  if [ -f "$UNIT_DIR/plenum.service" ]; then
    if command -v systemctl >/dev/null 2>&1; then
      systemctl --user disable --now plenum >/dev/null 2>&1 || true
    fi
    rm -f "$UNIT_DIR/plenum.service"
    if command -v systemctl >/dev/null 2>&1; then systemctl --user daemon-reload >/dev/null 2>&1 || true; fi
    say "Dienst „plenum“ entfernt." "Removed the service \"plenum\"."
  fi

  # Only the command install-server.sh wrote, never a "plenum" from a package
  if [ -f "$BIN_DIR/plenum" ] && grep -q 'install-server.sh' "$BIN_DIR/plenum" 2>/dev/null; then
    rm -f "$BIN_DIR/plenum"
  fi
  if [ -d "$APP_HOME" ]; then
    rm -rf "$APP_HOME"
    say "App entfernt ($APP_HOME)." "Removed the app ($APP_HOME)."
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

  if command -v claude >/dev/null 2>&1; then
    say "Den Eintrag bei Claude Code entfernst du mit: claude mcp remove --scope user plenum" \
      "To remove the entry from Claude Code: claude mcp remove --scope user plenum"
  fi
  say "Plenum ist entfernt." "Plenum is removed."
}

main "$@"
