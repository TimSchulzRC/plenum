// Geheimnisse in Dateien des Datenordners: die Sitzung des Plenum-Kontos (plenum-account.json) und
// app-spezifische iCloud-Passwörter (icloud.json). Beide Dateien schreibt Plenum nur für den Benutzer lesbar (0600).
//
// - keyring: verschlüsselt mit safeStorage (macOS Schlüsselbund, Windows DPAPI, Linux Secret Service oder KWallet).
// - file: Headless-Client ohne Schlüsselbund, etwa auf einem Linux-Server. Der Wert steht im Klartext in der Datei
//   wie bei anderer Serversoftware (.netrc, Docker, gh). Die Microsoft-Anmeldungen (Cookies) liegen im Datenordner
//   ohnehin unverschlüsselt, Electron verschlüsselt Cookies nicht. Siehe docs/headless.md.
// - none: Desktop ohne Schlüsselbund. Plenum speichert dann keine Geheimnisse.
import { app, safeStorage } from 'electron'
import { sealed, type SecretStorage } from './secret-format'

let fileFallback = false

// Headless-Client: ohne Schlüsselbund in Dateien mit 0600 speichern statt gar nicht
export function allowSecretFiles(on: boolean): void {
  fileFallback = on
}

// Unter Linux ohne Secret Service oder KWallet nimmt Electron einen festen Schlüssel (basic_text), das wäre so gut
// wie Klartext. Nur ungepackt zum Testen: PLENUM_ICLOUD_PLAINTEXT=1 erlaubt es dort trotzdem.
function keyring(): boolean {
  const linux = process.platform === 'linux'
  if (linux && !app.isPackaged && process.env.PLENUM_ICLOUD_PLAINTEXT) {
    if (!safeStorage.isEncryptionAvailable()) safeStorage.setUsePlainTextEncryption(true)
    return true
  }
  if (!safeStorage.isEncryptionAvailable()) return false
  return !linux || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())
}

export function secretStorage(): SecretStorage {
  if (keyring()) return 'keyring'
  return fileFallback ? 'file' : 'none'
}

export function canStoreSecrets(): boolean {
  return secretStorage() !== 'none'
}

export function encryptSecret(text: string): string {
  const storage = secretStorage()
  if (storage === 'none') throw new Error('safeStorage nicht verfügbar')
  return sealed.seal(text, storage, (s) => safeStorage.encryptString(s).toString('base64'))
}

export function decryptSecret(data: string): string {
  return sealed.open(data, (s) => safeStorage.decryptString(Buffer.from(s, 'base64')))
}
