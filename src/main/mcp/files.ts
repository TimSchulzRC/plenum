import { app } from 'electron'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pruneOld } from './prune'
import type { FileBody } from './tools'

// Dateien, die read_file lädt, landen im Temp-Ordner des Systems, je Abruf in einem eigenen Unterordner.
// So kann der Agent sie mit seinen eigenen Werkzeugen lesen (PDF, Office, Bilder).
export const mcpFilesDir = (): string => join(app.getPath('temp'), 'Plenum MCP')

// Ein Strom geht Stück für Stück in die Datei, auch Dateien über 1 GB brauchen so kaum Speicher.
// Bricht er ab, verschwindet die halbe Datei wieder.
export async function saveMcpFile(name: string, data: FileBody): Promise<string> {
  const safe = name.replace(/[^\p{L}\p{N} ._()-]/gu, '_').replace(/^\.+/, '').slice(0, 150) || 'datei'
  const base = mcpFilesDir()
  await mkdir(base, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(join(base, 'datei-'))
  const path = join(dir, safe)
  try {
    await writeFile(path, data, { mode: 0o600 })
  } catch (e) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    throw e
  }
  return path
}

// So lange bleiben geladene Dateien liegen. Danach hat der Agent sie längst gelesen oder angehängt.
const MCP_FILES_MAX_AGE_MS = 7 * 24 * 60 * 60_000

// Beim Start: alte Abrufe weg, damit der Ordner nicht nur mit dem Aufräumen des Systems schrumpft
export function pruneMcpFiles(): Promise<string[]> {
  return pruneOld(mcpFilesDir(), MCP_FILES_MAX_AGE_MS)
}
