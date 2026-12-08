// iCloud-Konten in icloud.json im Datenordner. Das app-spezifische Passwort liegt verschlüsselt darin
// (safeStorage, unter macOS mit dem Schlüssel der App im Schlüsselbund), nie im Klartext.
import { app, safeStorage } from 'electron'
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { ICloudRecord } from './account'

interface Stored extends ICloudRecord {
  password: string
}

function file(): string {
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  return join(dir, 'icloud.json')
}

export function loadICloud(): { record: ICloudRecord; password: string }[] {
  canStorePasswords()
  let list: Stored[]
  try {
    list = JSON.parse(readFileSync(file(), 'utf8')) as Stored[]
  } catch {
    return []
  }
  if (!Array.isArray(list)) return []
  return list.flatMap(({ password, ...record }) => {
    try {
      return [{ record, password: safeStorage.decryptString(Buffer.from(password, 'base64')) }]
    } catch {
      // Nicht mehr zu entschlüsseln (anderer Schlüsselbund): Konto bleibt, braucht aber ein neues Passwort
      return [{ record, password: '' }]
    }
  })
}

// Ohne Schlüsselbund speichert die App kein Passwort. Unter Linux ohne Secret Service oder KWallet nimmt
// Electron einen festen Schlüssel (basic_text), das wäre so gut wie Klartext. Nur ungepackt zum Testen
// unter Linux: PLENUM_ICLOUD_PLAINTEXT=1 erlaubt es dort trotzdem.
export function canStorePasswords(): boolean {
  const linux = process.platform === 'linux'
  if (linux && !app.isPackaged && process.env.PLENUM_ICLOUD_PLAINTEXT) {
    if (!safeStorage.isEncryptionAvailable()) safeStorage.setUsePlainTextEncryption(true)
    return true
  }
  if (!safeStorage.isEncryptionAvailable()) return false
  return !linux || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())
}

export function saveICloud(list: { record: ICloudRecord; password: string }[]): void {
  if (!canStorePasswords()) throw new Error('safeStorage nicht verfügbar')
  const data: Stored[] = list.map(({ record, password }) => ({ ...record, password: safeStorage.encryptString(password).toString('base64') }))
  // Erst vollständig in eine neue Datei (nur für den Benutzer lesbar), dann ersetzen: So bekommt auch eine
  // ältere Datei die Rechte, und ein Absturz beim Schreiben lässt die alte heil.
  const target = file()
  const tmp = `${target}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
  renameSync(tmp, target)
}
