// Was die App auf dem iPhone ablegt: geladene Daten (Tabelle cache, beim Abmelden weg) und eigene
// Einstellungen dieses Geräts (Tabelle local) in SQLite, die Sitzung im Schlüsselbund (session.ts).
import { randomUUID } from 'expo-crypto'
import { openDatabaseSync } from 'expo-sqlite'
import { useSyncExternalStore } from 'react'

const db = openDatabaseSync('plenum.db')
db.execSync(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS cache (k TEXT PRIMARY KEY, v TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS local (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`)

export function readCache<T>(key: string): { value: T; at: number } | undefined {
  const row = db.getFirstSync<{ v: string; at: number }>('SELECT v, at FROM cache WHERE k = ?', key)
  if (!row) return undefined
  try {
    return { value: JSON.parse(row.v) as T, at: row.at }
  } catch {
    return undefined
  }
}

// Schreibt im Hintergrund, die Liste steht schon im Speicher
// Synchron wie clearCache: So kann kein Schreiben aus der alten Sitzung nach dem Abmelden noch ankommen
export function writeCache(key: string, value: unknown, at: number): void {
  try {
    db.runSync('INSERT OR REPLACE INTO cache (k, v, at) VALUES (?, ?, ?)', key, JSON.stringify(value), at)
  } catch {
    // Nur ein Zwischenspeicher: Beim nächsten Laden kommt der Stand vom Gerät
  }
}

// Ohne drop alles, sonst die Einträge, deren Schlüssel drop trifft
export function clearCache(drop?: (key: string) => boolean): void {
  if (!drop) {
    db.runSync('DELETE FROM cache')
    return
  }
  for (const { k } of db.getAllSync<{ k: string }>('SELECT k FROM cache')) if (drop(k)) db.runSync('DELETE FROM cache WHERE k = ?', k)
}

// ---------- Eigene Einstellungen dieses Geräts ----------

const listeners = new Map<string, Set<() => void>>()
const memo = new Map<string, unknown>()

export function getLocal<T>(key: string, fallback: T): T {
  if (memo.has(key)) return memo.get(key) as T
  const row = db.getFirstSync<{ v: string }>('SELECT v FROM local WHERE k = ?', key)
  let value = fallback
  if (row) {
    try {
      value = JSON.parse(row.v) as T
    } catch {
      // kaputter Eintrag: Standard
    }
  }
  memo.set(key, value)
  return value
}

export function setLocal(key: string, value: unknown): void {
  memo.set(key, value)
  if (value === undefined) db.runSync('DELETE FROM local WHERE k = ?', key)
  else db.runSync('INSERT OR REPLACE INTO local (k, v) VALUES (?, ?)', key, JSON.stringify(value))
  for (const l of listeners.get(key) ?? []) l()
}

export function useLocal<T>(key: string, fallback: T): [T, (v: T) => void] {
  const value = useSyncExternalStore(
    (cb) => {
      const set = listeners.get(key) ?? new Set()
      set.add(cb)
      listeners.set(key, set)
      return () => set.delete(cb)
    },
    () => getLocal(key, fallback)
  )
  return [value, (v: T) => setLocal(key, v)]
}

// Beim Abmelden: alles außer der Kennung dieser Installation, mit only nur diese Schlüssel
export function clearLocal(only?: string[]): void {
  if (only) for (const k of only) db.runSync('DELETE FROM local WHERE k = ?', k)
  else db.runSync("DELETE FROM local WHERE k != 'installId'")
  const keys = (only ?? [...memo.keys()]).filter((k) => k !== 'installId')
  for (const k of keys) {
    memo.delete(k)
    for (const l of listeners.get(k) ?? []) l()
  }
}

// Kennung dieser Installation: Gerät bei me:hello, Absender bei phone:request, Schlüssel bei push:register
export function installId(): string {
  let id = getLocal<string | null>('installId', null)
  if (!id) {
    id = `ios-${randomUUID()}`
    setLocal('installId', id)
  }
  return id
}
