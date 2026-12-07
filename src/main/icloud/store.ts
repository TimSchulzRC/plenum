// iCloud-Konten in icloud.json im Datenordner. Das app-spezifische Passwort liegt verschlüsselt darin
// (safeStorage, unter macOS mit dem Schlüssel der App im Schlüsselbund), nie im Klartext.
import { app, safeStorage } from 'electron'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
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

// Ohne Schlüsselbund (etwa Linux ohne Secret Service) speichert die App kein Passwort. Nur ungepackt zum
// Testen unter Linux: PLENUM_ICLOUD_PLAINTEXT=1 erlaubt es dort ohne echte Verschlüsselung.
export function canStorePasswords(): boolean {
  if (!safeStorage.isEncryptionAvailable() && !app.isPackaged && process.platform === 'linux' && process.env.PLENUM_ICLOUD_PLAINTEXT) safeStorage.setUsePlainTextEncryption(true)
  return safeStorage.isEncryptionAvailable() || (!app.isPackaged && process.platform === 'linux' && !!process.env.PLENUM_ICLOUD_PLAINTEXT)
}

export function saveICloud(list: { record: ICloudRecord; password: string }[]): void {
  if (!canStorePasswords()) throw new Error('safeStorage nicht verfügbar')
  const data: Stored[] = list.map(({ record, password }) => ({ ...record, password: safeStorage.encryptString(password).toString('base64') }))
  writeFileSync(file(), JSON.stringify(data, null, 2), { mode: 0o600 })
}
