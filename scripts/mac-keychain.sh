#!/bin/bash
# Legt einen eigenen Schlüsselbund mit dem Zertifikat „Plenum Code Signing“ an, damit
# scripts/mac-sign.cjs damit signieren kann. Erwartet MAC_CERT_P12 (PKCS#12 als Base64) und
# MAC_CERT_PASSWORD. Gibt MAC_SIGN_IDENTITY und MAC_SIGN_KEYCHAIN als Zeilen für $GITHUB_ENV aus.
# Aufruf: scripts/mac-keychain.sh [Ordner] >> "$GITHUB_ENV"
set -euo pipefail
dir="${1:-${RUNNER_TEMP:-$(mktemp -d)}}"
keychain="$dir/plenum-signing.keychain-db"
pass="$(openssl rand -hex 16)"
p12="$dir/plenum-signing.p12"
trap 'rm -f "$p12"' EXIT
printf '%s' "$MAC_CERT_P12" | base64 --decode > "$p12"
security create-keychain -p "$pass" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$pass" "$keychain"
security import "$p12" -k "$keychain" -P "$MAC_CERT_PASSWORD" -T /usr/bin/codesign >&2
# codesign findet die Identität trotz --keychain nur, wenn der Schlüsselbund in der Suchliste
# steht, sonst meldet es „no identity found“. Die bisherigen Einträge bleiben erhalten.
existing=()
while IFS= read -r line; do
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line#\"}"
  existing+=("${line%\"}")
done < <(security list-keychains -d user)
security list-keychains -d user -s "$keychain" "${existing[@]}"
# Ohne Partitionsliste fragt macOS beim Signieren nach dem Passwort des Schlüsselbunds.
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$pass" "$keychain" > /dev/null
# Ohne -v: Dem eigenen Zertifikat vertraut der Mac nicht, codesign signiert trotzdem damit.
identity="$(security find-identity -p codesigning "$keychain" | awk '/"Plenum Code Signing"/ { print $2; exit }')"
if [[ -z "$identity" ]]; then
  echo "::error::Kein Zertifikat „Plenum Code Signing“ im Schlüsselbund" >&2
  exit 1
fi
echo "MAC_SIGN_IDENTITY=$identity"
echo "MAC_SIGN_KEYCHAIN=$keychain"
