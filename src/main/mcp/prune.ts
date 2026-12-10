// Räumt Dateien weg, die Plenum für Agenten im Temp-Ordner ablegt. Electron-frei für die Tests.
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

// Löscht alles direkt unter dir, was seit maxAgeMs weder angelegt noch geändert wurde. Gibt die Namen zurück.
// ctime zählt mit: Eine gerade hineinkopierte alte Datei behält ihr mtime, ist aber neu im Ordner.
export async function pruneOld(dir: string, maxAgeMs: number, now = Date.now()): Promise<string[]> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const removed: string[] = []
  for (const name of names) {
    const path = join(dir, name)
    try {
      const st = await stat(path)
      if (now - Math.max(st.mtimeMs, st.ctimeMs) < maxAgeMs) continue
      await rm(path, { recursive: true, force: true })
      removed.push(name)
    } catch {
      /* schon weg oder gesperrt, beim nächsten Start wieder */
    }
  }
  return removed
}
