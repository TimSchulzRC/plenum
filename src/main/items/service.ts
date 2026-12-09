// Hält Aufgaben, Projekte, Personen und eigene Datenbanken im Hauptprozess. Jede Änderung trägt ihre
// Herkunft (user, agent:plenum, agent:<client>), geht zuerst ins Protokoll und dann an die Oberfläche.
// Die Regeln stehen in shared/items/ops.ts, das Speichern in store.ts.
// Ohne Electron, damit `pnpm test` den Dienst mit einem temporären Ordner prüft.
import type { Change, ChangeOp, Item, ItemPatch, ItemsState, ItemsUpdate, NewItem, TypeDef } from '@shared/items/model'
import { ITEMS_VERSION, newId } from '@shared/items/model'
import {
  addField,
  createItem,
  createType,
  deleteType,
  liveType,
  removeField,
  replaceOptions,
  updateField,
  updateItem,
  updateTypeMeta,
  visible,
  type FieldPatch,
  type ItemResult,
  type NewField,
  type NewType,
  type OpsContext,
  type TypeOp
} from '@shared/items/ops'
import { ensureSystemTypes, PERSON } from '@shared/items/system'
import { findPerson, ValueError } from '@shared/items/values'
import type { Tone } from '@shared/items/model'
import { SYSTEM } from '@shared/items/origin'
import type { ItemsBackend } from './store'

export type { TypeOp }

export interface ItemServiceOptions {
  backend: ItemsBackend
  emit?(update: ItemsUpdate): void
  now?(): number
  log?(level: 'info' | 'warn', msg: string): void
  // Verzögerung, bis der ganze Stand geschrieben wird
  snapshotDelay?: number
}

interface PendingChange {
  op: ChangeOp
  id: string
  item?: Item
  type?: TypeDef
  diff?: Record<string, [unknown, unknown]>
}

// Eine Aktion mit allem, was sie mit sich bringt (Gegenseiten, neu angelegte Personen), als ein Schritt
class Batch {
  readonly items = new Map<string, Item>()
  readonly types = new Map<string, TypeDef>()
  readonly changes: PendingChange[] = []
}

export class ItemService {
  private readonly types = new Map<string, TypeDef>()
  private readonly items = new Map<string, Item>()
  private seq = 0
  private snapshotTimer?: ReturnType<typeof setTimeout>
  private readonly o: ItemServiceOptions

  constructor(o: ItemServiceOptions) {
    this.o = o
    const state = o.backend.load()
    for (const x of state.types) this.types.set(x.id, x)
    for (const x of state.items) this.items.set(x.id, x)
    this.seq = state.seq
    // Mitgelieferte Typen anlegen oder um neue Kernfelder ergänzen
    const upgraded = ensureSystemTypes([...this.types.values()], this.now())
    if (upgraded && !o.backend.readOnly) {
      const batch = new Batch()
      for (const t of upgraded) {
        const before = this.types.get(t.id)
        if (before && JSON.stringify(before) === JSON.stringify(t)) continue
        batch.types.set(t.id, t)
        batch.changes.push({ op: before ? 'type.update' : 'type.create', id: t.id, type: t })
      }
      this.commit(batch, SYSTEM, false)
    }
  }

  get readOnly(): boolean {
    return this.o.backend.readOnly
  }

  private now(): number {
    return this.o.now?.() ?? Date.now()
  }

  // ---------- Lesen ----------

  // Was die Oberfläche bekommt: alle lebenden Typen und Einträge
  state(): ItemsState {
    const types = [...this.types.values()].filter((x) => !x.deletedAt)
    const items = [...this.items.values()].filter((x) => visible(this.view(), x))
    return { version: ITEMS_VERSION, seq: this.seq, types, items }
  }

  type(id: string): TypeDef | undefined {
    return this.types.get(id)
  }

  item(id: string): Item | undefined {
    return this.items.get(id)
  }

  liveTypes(): TypeDef[] {
    return [...this.types.values()].filter((x) => !x.deletedAt)
  }

  liveItems(): Item[] {
    const v = this.view()
    return [...this.items.values()].filter((x) => visible(v, x))
  }

  history(id: string): Change[] {
    return this.o.backend.history(id)
  }

  changes(since: number, limit: number): { changes: Change[]; seq: number } {
    return { changes: this.o.backend.since(since, limit), seq: this.seq }
  }

  get lastSeq(): number {
    return this.seq
  }

  // Lesende Sicht ohne laufende Aktion
  view(): OpsContext {
    return this.context(new Batch())
  }

  private context(batch: Batch): OpsContext {
    const now = this.now()
    const ctx: OpsContext = {
      now,
      newId: (prefix) => newId(prefix, now),
      type: (id) => batch.types.get(id) ?? this.types.get(id),
      item: (id) => batch.items.get(id) ?? this.items.get(id),
      types: () => [...new Map([...this.types, ...batch.types]).values()],
      items: () => [...new Map([...this.items, ...batch.items]).values()]
    }
    return ctx
  }

  // ---------- Schreiben ----------

  private guard(): void {
    if (this.readOnly) throw new ValueError('Die Daten stammen aus einer neueren Plenum-Version und lassen sich hier nur lesen. Bitte Plenum aktualisieren.')
  }

  // Aktion ausführen und als ein Schritt speichern. createPerson legt unbekannte Personen mit an, wenn erlaubt.
  private run<T>(by: string, fn: (ctx: OpsContext, batch: Batch) => T, opts: { createPeople?: boolean } = {}): T {
    this.guard()
    const batch = new Batch()
    const ctx = this.context(batch)
    if (opts.createPeople) {
      ctx.createPerson = (email, name) => {
        const existing = findPerson(ctx.items(), PERSON, { email })
        if (existing) return existing
        const res = createItem(ctx, { type: PERSON, title: name || email, values: { emails: [email] } }, by)
        this.stage(batch, 'item.create', res)
        return res.item
      }
    }
    const out = fn(ctx, batch)
    this.commit(batch, by)
    return out
  }

  private stage(batch: Batch, op: ChangeOp, res: ItemResult): void {
    batch.items.set(res.item.id, res.item)
    batch.changes.push({ op, id: res.item.id, item: res.item, diff: res.diff })
    for (const r of res.related) {
      batch.items.set(r.item.id, r.item)
      batch.changes.push({ op: 'item.update', id: r.item.id, item: r.item, diff: r.diff })
    }
  }

  private stageTypes(batch: Batch, types: TypeDef[], op: (t: TypeDef) => ChangeOp): void {
    for (const t of types) {
      batch.types.set(t.id, t)
      batch.changes.push({ op: op(t), id: t.id, type: t })
    }
  }

  private commit(batch: Batch, by: string, emit = true): void {
    if (!batch.changes.length) return
    const at = this.now()
    const changes: Change[] = batch.changes.map((c) => ({ seq: ++this.seq, at, by, ...c }))
    try {
      this.o.backend.append(changes)
    } catch (e) {
      this.seq -= changes.length
      throw e
    }
    for (const [id, t] of batch.types) this.types.set(id, t)
    for (const [id, x] of batch.items) this.items.set(id, x)
    this.scheduleSnapshot()
    if (!emit) return
    const update: ItemsUpdate = { seq: this.seq }
    if (batch.types.size) update.types = this.liveTypes()
    if (batch.items.size) update.items = [...batch.items.values()]
    this.o.emit?.(update)
  }

  create(input: NewItem, by: string, opts: { createPeople?: boolean } = {}): Item {
    return this.run(
      by,
      (ctx, batch) => {
        const res = createItem(ctx, input, by)
        this.stage(batch, 'item.create', res)
        return res.item
      },
      opts
    )
  }

  update(id: string, patch: ItemPatch, by: string, opts: { createPeople?: boolean } = {}): Item {
    return this.run(
      by,
      (ctx, batch) => {
        const current = ctx.item(id)
        if (!current || !visible(ctx, current)) throw new ValueError(`Eintrag ${id} gibt es nicht`)
        const res = updateItem(ctx, current, patch, by)
        if (Object.keys(res.diff).length || res.related.length) this.stage(batch, 'item.update', res)
        return res.item
      },
      opts
    )
  }

  // In den Papierkorb. Verweise anderer Einträge bleiben stehen und tauchen beim Wiederherstellen wieder auf.
  remove(id: string, by: string): Item {
    return this.run(by, (ctx, batch) => {
      const current = ctx.item(id)
      if (!current || current.deletedAt) throw new ValueError(`Eintrag ${id} gibt es nicht`)
      const item = { ...current, deletedAt: ctx.now, updatedAt: ctx.now, updatedBy: by }
      this.stage(batch, 'item.delete', { item, diff: { deleted: [false, true] }, related: [] })
      return item
    })
  }

  restore(id: string, by: string): Item {
    return this.run(by, (ctx, batch) => {
      const current = ctx.item(id)
      if (!current) throw new ValueError(`Eintrag ${id} gibt es nicht`)
      if (!current.deletedAt) return current
      liveType(ctx, current.type)
      const item = { ...current, updatedAt: ctx.now, updatedBy: by }
      delete item.deletedAt
      this.stage(batch, 'item.restore', { item, diff: { deleted: [true, false] }, related: [] })
      return item
    })
  }

  typeOp(op: TypeOp, by: string): TypeDef[] {
    return this.typeBatch(by, (apply) => apply(op))
  }

  // Mehrere Änderungen an Typen als ein Schritt: Scheitert eine, gilt keine. view liest den Stand mit den
  // vorigen Änderungen dieses Schritts.
  typeBatch<T>(by: string, fn: (apply: (op: TypeOp) => TypeDef[], view: OpsContext) => T): T {
    return this.run(by, (ctx, batch) => {
      const created = new Set<string>()
      return fn((op) => this.applyTypeOp(ctx, batch, op, by, created), ctx)
    })
  }

  private applyTypeOp(ctx: OpsContext, batch: Batch, op: TypeOp, by: string, created: Set<string>): TypeDef[] {
    const record = (types: TypeDef[]) => this.stageTypes(batch, types, (t) => (created.has(t.id) ? 'type.create' : 'type.update'))
    switch (op.op) {
      case 'createType': {
        const res = createType(ctx, op.type)
        created.add(res.types[0].id)
        record(res.types)
        return res.types
      }
      case 'updateType': {
        const res = updateTypeMeta(ctx, liveType(ctx, op.id), op)
        record(res.types)
        return res.types
      }
      case 'deleteType': {
        const res = deleteType(ctx, liveType(ctx, op.id))
        this.stageTypes(batch, res.types, (t) => (t.id === op.id ? 'type.delete' : 'type.update'))
        return res.types
      }
      case 'addField': {
        const res = addField(ctx, liveType(ctx, op.type), op.field)
        record(res.types)
        return res.types
      }
      case 'updateField': {
        const type = liveType(ctx, op.type)
        const res = updateField(ctx, type, op.field, op.patch)
        record(res.types)
        const field = res.types[0].fields.find((f) => f.id === op.field)!
        for (const r of replaceOptions(ctx, res.types[0], field, res.replaced, by)) this.stage(batch, 'item.update', r)
        return res.types
      }
      case 'removeField': {
        const res = removeField(ctx, liveType(ctx, op.type), op.field)
        record(res.types)
        return res.types
      }
    }
  }

  // ---------- Sichern ----------

  private scheduleSnapshot(): void {
    if (this.snapshotTimer) return
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = undefined
      this.flush()
    }, this.o.snapshotDelay ?? 2000)
    // Der Timer hält den Prozess nicht am Leben (Tests, Beenden)
    ;(this.snapshotTimer as { unref?: () => void }).unref?.()
  }

  // Ganzen Stand jetzt schreiben (beim Beenden und verzögert nach Änderungen)
  flush(): void {
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer)
    this.snapshotTimer = undefined
    try {
      this.o.backend.snapshot({ version: ITEMS_VERSION, seq: this.seq, types: [...this.types.values()], items: [...this.items.values()] })
    } catch (e) {
      this.o.log?.('warn', `[items] Stand nicht gespeichert: ${(e as Error).message}`)
    }
  }
}
