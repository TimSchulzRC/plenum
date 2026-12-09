// Speicher für Aufgaben, Projekte, Personen und eigene Datenbanken im Datenordner (items/).
//
// - changes.jsonl: jede Änderung als Zeile, mit Herkunft und dem ganzen Stand danach. Sie wird zuerst
//   geschrieben (und mit fsync gesichert), damit nach einem Absturz nichts fehlt. Zugleich der Verlauf.
// - items.json: der ganze Stand mit der Nummer der letzten enthaltenen Änderung, verzögert geschrieben,
//   atomar über eine temporäre Datei und rename. Die vorige Fassung bleibt als items.json.bak.
// - Wird das Protokoll groß, wandert es nach dem nächsten Stand nach changes.1.jsonl (eine Generation).
//
// Laden: Stand lesen, dann alle Änderungen mit höherer Nummer nachspielen. Hinter dieser Klasse kann
// später ein Sync-Server oder ein CRDT-Kern stehen, die Schnittstelle zum Dienst bleibt.
// Ohne Electron, damit `pnpm test` sie mit einem temporären Ordner prüft.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { ITEMS_VERSION, type Change, type ItemsState } from '@shared/items/model'

export interface ItemsBackend {
  load(): ItemsState
  // Änderungen anhängen, erst danach gelten sie
  append(changes: Change[]): void
  // Ganzen Stand sichern
  snapshot(state: ItemsState): void
  // Verlauf (ohne den ganzen Stand je Änderung), älteste zuerst
  history(id: string): Change[]
  since(seq: number, limit: number): Change[]
  // Daten stammen aus einer neueren Plenum-Version: nur lesen
  readonly readOnly: boolean
}

const FORMAT = 'plenum-items'
// Ab dieser Größe beginnt nach dem nächsten Stand ein neues Protokoll
const ROTATE_BYTES = 4 * 1024 * 1024

interface SnapshotFile extends ItemsState {
  format: string
}

const empty = (): ItemsState => ({ version: ITEMS_VERSION, seq: 0, types: [], items: [] })

// Ältere Stände auf das aktuelle Format bringen. Version 1 ist die erste.
export function migrate(state: ItemsState): ItemsState {
  return { ...state, version: ITEMS_VERSION }
}

function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.tmp`
  const fd = openSync(tmp, 'w', 0o600)
  try {
    writeSync(fd, text)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  if (existsSync(path)) renameSync(path, `${path}.bak`)
  renameSync(tmp, path)
}

function readLines(path: string): Change[] {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return []
  }
  const out: Change[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const c = JSON.parse(line) as Change
      if (typeof c.seq === 'number' && typeof c.op === 'string' && typeof c.id === 'string') out.push(c)
    } catch {
      // Abgebrochene letzte Zeile nach einem Absturz: überspringen
    }
  }
  return out
}

const light = (c: Change): Change => ({ seq: c.seq, at: c.at, by: c.by, op: c.op, id: c.id, ...(c.diff ? { diff: c.diff } : {}) })

export class FileItemsStore implements ItemsBackend {
  readOnly = false
  private readonly dir: string
  private readonly log: (level: 'info' | 'warn', msg: string) => void

  constructor(dir: string, log: (level: 'info' | 'warn', msg: string) => void = () => undefined) {
    this.dir = dir
    this.log = log
    mkdirSync(dir, { recursive: true })
  }

  private get snapshotPath(): string {
    return join(this.dir, 'items.json')
  }
  private get logPath(): string {
    return join(this.dir, 'changes.jsonl')
  }
  private get oldLogPath(): string {
    return join(this.dir, 'changes.1.jsonl')
  }

  private readSnapshot(): ItemsState | null {
    for (const path of [this.snapshotPath, `${this.snapshotPath}.bak`]) {
      if (!existsSync(path)) continue
      try {
        const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<SnapshotFile>
        if (raw.format !== FORMAT || !Array.isArray(raw.types) || !Array.isArray(raw.items)) throw new Error('kein Plenum-Datenstand')
        return { version: Number(raw.version) || 1, seq: Number(raw.seq) || 0, types: raw.types, items: raw.items }
      } catch (e) {
        this.log('warn', `[items] ${path} nicht lesbar: ${(e as Error).message}`)
      }
    }
    return null
  }

  load(): ItemsState {
    let state = this.readSnapshot() ?? empty()
    if (state.version > ITEMS_VERSION) {
      // Eine neuere Version hat geschrieben. Lesen ja, schreiben nicht, sonst gingen ihre Felder verloren.
      this.readOnly = true
      this.log('warn', `[items] Daten in Version ${state.version}, diese App kennt ${ITEMS_VERSION}: nur lesen`)
    }
    const types = new Map(state.types.map((x) => [x.id, x]))
    const items = new Map(state.items.map((x) => [x.id, x]))
    let seq = state.seq
    let replayed = 0
    for (const c of [...readLines(this.oldLogPath), ...readLines(this.logPath)]) {
      if (c.seq <= seq) continue
      if (c.item && c.op.startsWith('item.')) items.set(c.id, c.item)
      else if (c.type && c.op.startsWith('type.')) types.set(c.id, c.type)
      seq = c.seq
      replayed++
    }
    state = { version: state.version, seq, types: [...types.values()], items: [...items.values()] }
    if (replayed) this.log('info', `[items] ${replayed} Änderungen aus dem Protokoll nachgespielt`)
    if (state.version < ITEMS_VERSION && !this.readOnly) {
      state = migrate(state)
      this.snapshot(state)
    }
    return state
  }

  append(changes: Change[]): void {
    if (this.readOnly) throw new Error('Die Daten stammen aus einer neueren Plenum-Version und lassen sich hier nur lesen')
    if (!changes.length) return
    const fd = openSync(this.logPath, 'a', 0o600)
    try {
      writeSync(fd, changes.map((c) => JSON.stringify(c)).join('\n') + '\n')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  }

  snapshot(state: ItemsState): void {
    if (this.readOnly) return
    const file: SnapshotFile = { format: FORMAT, ...state, version: ITEMS_VERSION }
    writeAtomic(this.snapshotPath, JSON.stringify(file))
    // Alles bis state.seq steht im Stand, das Protokoll darf in die Vorgeneration
    try {
      if (statSync(this.logPath).size > ROTATE_BYTES) renameSync(this.logPath, this.oldLogPath)
    } catch {
      /* noch kein Protokoll */
    }
  }

  history(id: string): Change[] {
    return [...readLines(this.oldLogPath), ...readLines(this.logPath)].filter((c) => c.id === id).map(light)
  }

  since(seq: number, limit: number): Change[] {
    const all = [...readLines(this.oldLogPath), ...readLines(this.logPath)].filter((c) => c.seq > seq)
    return all.slice(0, limit)
  }
}
