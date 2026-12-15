// Google-Konten in google.json im Datenordner. Das Refresh-Token liegt verschlüsselt darin (safeStorage, wie die
// iCloud-Passwörter), nie im Klartext.
import { app, safeStorage } from 'electron'
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { canStorePasswords } from '../icloud/store'
import type { GoogleRecord } from './account'

export interface StoredGoogle {
  record: GoogleRecord
  refreshToken: string
}

interface Stored extends GoogleRecord {
  refreshToken: string
}

function file(): string {
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  return join(dir, 'google.json')
}

const decrypt = (v?: string): string => {
  if (!v) return ''
  try {
    return safeStorage.decryptString(Buffer.from(v, 'base64'))
  } catch {
    // Nicht mehr zu entschlüsseln (anderer Schlüsselbund): Konto bleibt, braucht aber eine neue Anmeldung
    return ''
  }
}

export function loadGoogle(): StoredGoogle[] {
  canStorePasswords()
  let list: Stored[]
  try {
    list = JSON.parse(readFileSync(file(), 'utf8')) as Stored[]
  } catch {
    return []
  }
  if (!Array.isArray(list)) return []
  // Nur die bekannten Felder: Ältere Dev-Builds legten hier noch eine eigene Client-ID mit Secret ab
  return list.map(({ refreshToken, id, email, displayName, scopes, createdAt }) => ({
    record: { id, email, displayName, scopes: Array.isArray(scopes) ? scopes : [], createdAt },
    refreshToken: decrypt(refreshToken)
  }))
}

export function saveGoogle(list: StoredGoogle[]): void {
  if (!canStorePasswords()) throw new Error('safeStorage nicht verfügbar')
  const enc = (v: string) => safeStorage.encryptString(v).toString('base64')
  const data: Stored[] = list.map(({ record, refreshToken }) => ({ ...record, refreshToken: enc(refreshToken) }))
  // Erst vollständig in eine neue Datei (nur für den Benutzer lesbar), dann ersetzen
  const target = file()
  const tmp = `${target}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
  renameSync(tmp, target)
}
