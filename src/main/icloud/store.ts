// iCloud-Konten in icloud.json im Datenordner. Das app-spezifische Passwort liegt verschlüsselt darin
// (safeStorage, unter macOS mit dem Schlüssel der App im Schlüsselbund). Nur im Headless-Client ohne
// Schlüsselbund im Klartext, die Datei ist nur für den Benutzer lesbar (secrets.ts).
import { app } from 'electron'
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { ICloudRecord } from './account'
import { canStoreSecrets, decryptSecret, encryptSecret } from '../secrets'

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
      return [{ record, password: decryptSecret(password) }]
    } catch {
      // Nicht mehr zu entschlüsseln (anderer Schlüsselbund): Konto bleibt, braucht aber ein neues Passwort
      return [{ record, password: '' }]
    }
  })
}

// Ohne Schlüsselbund speichert die App auf dem Desktop kein Passwort (secrets.ts)
export function canStorePasswords(): boolean {
  return canStoreSecrets()
}

export function saveICloud(list: { record: ICloudRecord; password: string }[]): void {
  if (!canStorePasswords()) throw new Error('safeStorage nicht verfügbar')
  const data: Stored[] = list.map(({ record, password }) => ({ ...record, password: encryptSecret(password) }))
  // Erst vollständig in eine neue Datei (nur für den Benutzer lesbar), dann ersetzen: So bekommt auch eine
  // ältere Datei die Rechte, und ein Absturz beim Schreiben lässt die alte heil.
  const target = file()
  const tmp = `${target}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
  renameSync(tmp, target)
}
