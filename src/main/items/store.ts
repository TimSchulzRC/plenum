// Speicher für Aufgaben, Projekte, Personen und eigene Datenbanken im Datenordner (items/).
//
// - changes.jsonl: je Aktion eine Zeile mit ihren Änderungen (Herkunft, ganzer Stand danach) und der
//   Version, die sie schrieb. Sie wird zuerst geschrieben (und mit fsync gesichert), damit nach einem Absturz
//   nichts fehlt. Eine abgerissene Zeile fällt ganz weg, also nie nur ein Teil einer Aktion. Zugleich der Verlauf.
// - items.json: der ganze Stand mit der Nummer der letzten enthaltenen Änderung, verzögert geschrieben,
//   atomar über eine temporäre Datei und rename. Die vorige Fassung bleibt als items.json.bak.
// - Wird das Protokoll groß, wandert es nach dem nächsten Stand nach changes.1.jsonl (eine Generation).
//
// Laden: Stand lesen, dann alle Änderungen mit höherer Nummer nachspielen. Hinter dieser Klasse kann
// später ein Sync-Server oder ein CRDT-Kern stehen, die Schnittstelle zum Dienst bleibt.
// Ohne Electron, damit `pnpm test` sie mit einem temporären Ordner prüft.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, truncateSync, writeSync } from 'node:fs'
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

interface LogLine {
  v: number
  changes: Change[]
}

const isChange = (c: unknown): c is Change => !!c && typeof (c as Change).seq === 'number' && typeof (c as Change).op === 'string' && typeof (c as Change).id === 'string'

function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

// Änderungen und die höchste Version, die eine Zeile geschrieben hat. Es zählen nur Zeilen mit
// Zeilenende: Was nach dem letzten \n steht, ist abgerissen, auch wenn es sich als JSON lesen lässt.
function parseLog(text: string): { changes: Change[]; version: number } {
  const changes: Change[] = []
  let version = 0
  for (const line of text.split('\n').slice(0, -1)) {
    if (!line.trim()) continue
    try {
      const l = JSON.parse(line) as Partial<LogLine>
      // Die Version zuerst: Eine neuere schreibt ihre Zeilen vielleicht anders
      version = Math.max(version, Number(l.v) || 1)
      if (!Array.isArray(l.changes) || !l.changes.every(isChange)) continue
      changes.push(...l.changes)
    } catch {
      // Abgerissene Zeile nach einem Absturz: die ganze Aktion fällt weg
    }
  }
  return { changes, version }
}

const readLines = (path: string): Change[] => parseLog(readText(path)).changes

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
        if (raw.format !== FORMAT) throw new Error('kein Plenum-Datenstand')
        const version = Number(raw.version) || 1
        const list = <T>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : [])
        // Von einer neueren Version: so nehmen, wie es ist (nur lesen), nie auf die Sicherung zurückfallen
        if (version > ITEMS_VERSION) return { version, seq: Number(raw.seq) || 0, types: list(raw.types), items: list(raw.items) }
        if (!Array.isArray(raw.types) || !Array.isArray(raw.items)) throw new Error('kein Plenum-Datenstand')
        return { version, seq: Number(raw.seq) || 0, types: raw.types, items: raw.items }
      } catch (e) {
        this.log('warn', `[items] ${path} nicht lesbar: ${(e as Error).message}`)
      }
    }
    return null
  }

  load(): ItemsState {
    let state = this.readSnapshot() ?? empty()
    const old = parseLog(readText(this.oldLogPath))
    const text = readText(this.logPath)
    const current = parseLog(text)
    const version = Math.max(state.version, old.version, current.version)
    if (version > ITEMS_VERSION) {
      // Eine neuere Version hat geschrieben. Lesen ja, schreiben nicht, sonst gingen ihre Felder verloren.
      this.readOnly = true
      this.log('warn', `[items] Daten in Version ${version}, diese App kennt ${ITEMS_VERSION}: nur lesen`)
    } else if (text && !text.endsWith('\n')) {
      // Abgerissene letzte Zeile abschneiden, sonst klebte die nächste Aktion an ihr und ginge mit verloren
      truncateSync(this.logPath, Buffer.byteLength(text.slice(0, text.lastIndexOf('\n') + 1)))
      this.log('warn', '[items] Abgerissene letzte Zeile im Protokoll entfernt')
    }
    const types = new Map(state.types.map((x) => [x.id, x]))
    const items = new Map(state.items.map((x) => [x.id, x]))
    let seq = state.seq
    let replayed = 0
    for (const c of [...old.changes, ...current.changes]) {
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
      const line: LogLine = { v: ITEMS_VERSION, changes }
      writeSync(fd, JSON.stringify(line) + '\n')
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
