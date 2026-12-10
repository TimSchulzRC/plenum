// Änderungen an Einträgen und Typen als reine Funktionen: Sie prüfen, rechnen den neuen Stand aus und sagen,
// was sich geändert hat. Speichern und Protokollieren macht main/items/service.ts. So bleibt der Kern
// derselbe, wenn später ein Sync-Server oder ein CRDT-Kern die Daten hält.
import {
  STATUS_GROUPS,
  asList,
  fieldKindsFor,
  firstOption,
  isEmpty,
  statusField,
  type FieldDef,
  type FieldKind,
  type Item,
  type ItemPatch,
  type NewItem,
  type OptionDef,
  type StatusGroup,
  type Tone,
  type TypeDef,
  type Value
} from './model'
import { t } from '../i18n'
import { F, fieldName, optionName, typeName } from './system'
import { ValueError, coerceValue, personEmails, type ResolveContext } from './values'
import { companyForEmails } from './companies'

export interface OpsContext {
  now: number
  newId(prefix: string): string
  type(id: string): TypeDef | undefined
  item(id: string): Item | undefined
  types(): TypeDef[]
  items(): Item[]
  // Unbekannte Person mit Mailadresse anlegen (Agent, Anlegen aus einer Mail)
  createPerson?(email: string, name?: string): Item
}

export function resolveContext(ctx: OpsContext): ResolveContext {
  return { types: ctx.types(), items: ctx.items(), now: ctx.now, createPerson: ctx.createPerson }
}

// Ein Eintrag ist sichtbar, wenn weder er noch sein Typ gelöscht ist
export function visible(ctx: Pick<OpsContext, 'type'>, item: Item): boolean {
  if (item.deletedAt) return false
  const type = ctx.type(item.type)
  return !!type && !type.deletedAt
}

export function liveType(ctx: Pick<OpsContext, 'type'>, id: string): TypeDef {
  const type = ctx.type(id)
  if (!type || type.deletedAt) throw new ValueError(`Datenbank ${id} gibt es nicht`)
  return type
}

// ---------- Werte prüfen ----------

const MAX_TITLE = 500
const MAX_BODY = 200_000

function cleanTitle(s: unknown): string {
  return String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE)
}

// Prüft einen Wert im gespeicherten Format (aus der Oberfläche) oder liest ihn frei (Agent, raw).
// Relationen behalten nur Einträge, die es gibt. Gelöschte, die schon verknüpft waren (prev), bleiben stehen,
// damit sie beim Wiederherstellen wieder auftauchen. Neu mit Gelöschtem verknüpfen geht nicht.
function checkValue(ctx: OpsContext, type: TypeDef, field: FieldDef, v: unknown, prev: string[] = []): Value | null {
  if (v == null) return null
  const value = coerceValue(resolveContext(ctx), type, field, v)
  if (value == null) return null
  if (field.kind === 'relation') {
    const ids = asList(value).filter((id) => {
      const x = ctx.item(id)
      if (!x || x.type !== field.target) return false
      if (visible(ctx, x) || prev.includes(id)) return true
      throw new ValueError(`„${x.title}“ ist gelöscht und lässt sich nicht verknüpfen`)
    })
    return ids
  }
  return isEmpty(value) ? null : value
}

interface ValueWrites {
  values: Record<string, Value>
  // Gegenseiten: Feld der Gegenseite → neue Liste
  mirrors: { field: FieldDef; ids: string[] }[]
}

function applyValues(ctx: OpsContext, type: TypeDef, base: Record<string, Value>, input: Record<string, unknown> | undefined): ValueWrites {
  const values = { ...base }
  const mirrors: ValueWrites['mirrors'] = []
  for (const [key, raw] of Object.entries(input ?? {})) {
    const field = type.fields.find((f) => f.id === key)
    if (!field) throw new ValueError(`${typeName(type)} hat kein Feld ${key}`)
    if (field.kind === 'computed') throw new ValueError(`${fieldName(type, field)} wird berechnet und lässt sich nicht setzen`)
    const v = checkValue(ctx, type, field, raw, field.mirror ? [] : asList(base[key]))
    if (field.mirror) {
      mirrors.push({ field, ids: asList(v ?? undefined) })
      continue
    }
    // Ein Status ist nie leer: Löschen setzt die erste offene Option
    const fallback = v == null && field.kind === 'status' ? firstOption(type, 'todo')?.id : undefined
    if (fallback) values[key] = fallback
    else if (v == null) delete values[key]
    else values[key] = v
  }
  return { values, mirrors }
}

// Einträge, die über eine Gegenseite auf item zeigen (die Aufgaben eines Projekts)
export function mirrorIds(ctx: Pick<OpsContext, 'items' | 'type'>, item: Item, field: FieldDef): string[] {
  if (!field.mirror || !field.target) return []
  return ctx
    .items()
    .filter((x) => x.type === field.target && visible(ctx, x) && asList(x.values[field.mirror!]).includes(item.id))
    .map((x) => x.id)
}

// Wert eines Feldes, auch Gegenseiten. Berechnete Felder liefern undefined (siehe query.ts).
export function readValue(ctx: Pick<OpsContext, 'items' | 'type'>, item: Item, field: FieldDef): Value | undefined {
  if (field.mirror) return mirrorIds(ctx, item, field)
  return item.values[field.id]
}

// ---------- Einträge ----------

export interface ItemResult {
  item: Item
  diff: Record<string, [unknown, unknown]>
  // Andere Einträge, die sich mitändern (Gegenseiten)
  related: { item: Item; diff: Record<string, [unknown, unknown]> }[]
}

export function createItem(ctx: OpsContext, input: NewItem, by: string): ItemResult {
  const type = liveType(ctx, input.type)
  const title = cleanTitle(input.title)
  if (!title) throw new ValueError(type.system === 'person' || type.system === 'company' ? 'Der Name fehlt' : 'Der Titel fehlt')
  const { values, mirrors } = applyValues(ctx, type, {}, input.values ?? undefined)
  // Eine neue Person bekommt die Firma, zu deren Domain ihre Mailadresse passt, solange niemand eine angibt
  if (type.system === 'person' && !(F.company in (input.values ?? {})) && type.fields.some((f) => f.id === F.company && f.kind === 'relation')) {
    const company = companyForEmails(ctx, personEmails({ values } as Item))
    if (company) values[F.company] = [company.id]
  }
  // Neue Einträge beginnen offen
  const sf = statusField(type)
  if (sf && values[sf.id] == null) {
    const first = firstOption(type, 'todo')
    if (first) values[sf.id] = first.id
  }
  const item: Item = {
    id: ctx.newId('i'),
    type: type.id,
    title,
    body: String(input.body ?? '').slice(0, MAX_BODY),
    values,
    createdAt: ctx.now,
    createdBy: by,
    updatedAt: ctx.now,
    updatedBy: by
  }
  const diff: Record<string, [unknown, unknown]> = { title: [undefined, title] }
  if (item.body) diff.body = [undefined, item.body]
  for (const [k, v] of Object.entries(values)) diff[k] = [undefined, v]
  const staged: Staged = new Map()
  for (const m of mirrors) writeMirror(ctx, item, m.field, m.ids, by, staged)
  return { item, diff, related: [...staged.values()] }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function updateItem(ctx: OpsContext, current: Item, patch: ItemPatch, by: string): ItemResult {
  const type = liveType(ctx, current.type)
  const diff: Record<string, [unknown, unknown]> = {}
  const next: Item = { ...current, values: { ...current.values } }
  if (patch.title !== undefined) {
    const title = cleanTitle(patch.title)
    if (!title) throw new ValueError(type.system === 'person' || type.system === 'company' ? 'Der Name darf nicht leer sein' : 'Der Titel darf nicht leer sein')
    if (title !== current.title) diff.title = [current.title, title]
    next.title = title
  }
  if (patch.body !== undefined) {
    const body = String(patch.body).slice(0, MAX_BODY)
    if (body !== current.body) diff.body = [current.body, body]
    next.body = body
  }
  const { values, mirrors } = applyValues(ctx, type, current.values, patch.values ?? undefined)
  // Auch nicht über das Feld selbst: Die Gegenseite schriebe später auf den Eintrag und verlöre seine übrigen Änderungen
  for (const f of type.fields) {
    if (f.kind === 'relation' && !f.mirror && asList(values[f.id]).includes(current.id)) throw new ValueError(`„${current.title}“ lässt sich nicht mit sich selbst verknüpfen`)
  }
  for (const key of new Set([...Object.keys(current.values), ...Object.keys(values)])) {
    if (!same(current.values[key], values[key])) diff[key] = [current.values[key], values[key]]
  }
  next.values = values
  const staged: Staged = new Map()
  for (const m of mirrors) {
    const before = mirrorIds(ctx, current, m.field)
    writeMirror(ctx, next, m.field, m.ids, by, staged)
    if (!same(before, m.ids)) diff[m.field.id] = [before, m.ids]
  }
  const related = [...staged.values()]
  if (Object.keys(diff).length) {
    next.updatedAt = ctx.now
    next.updatedBy = by
  }
  return { item: Object.keys(diff).length ? next : current, diff, related }
}

// Mitgeänderte Einträge einer Aktion. Zwei Gegenseiten können denselben Eintrag treffen, die zweite baut auf der ersten auf.
type Staged = Map<string, ItemResult['related'][number]>

// Gegenseite setzen: Die Einträge in ids zeigen danach auf item, alle anderen nicht mehr
function writeMirror(ctx: OpsContext, item: Item, field: FieldDef, ids: string[], by: string, staged: Staged): void {
  const target = ctx.type(field.target!)
  const back = target?.fields.find((f) => f.id === field.mirror)
  if (!target || !back) return
  // Sonst überschriebe die Gegenseite die übrigen Änderungen am Eintrag selbst
  if (ids.includes(item.id)) throw new ValueError(`„${item.title}“ lässt sich nicht mit sich selbst verknüpfen`)
  const current = new Set(mirrorIds(ctx, item, field))
  const wanted = new Set(ids)
  for (const x of ctx.items()) {
    if (x.type !== target.id || !visible(ctx, x)) continue
    const has = current.has(x.id)
    const want = wanted.has(x.id)
    if (has === want) continue
    const prev = staged.get(x.id)
    const base = prev?.item ?? x
    const list = asList(base.values[back.id])
    const nextList = want ? (back.multiple ? [...list, item.id] : [item.id]) : list.filter((id) => id !== item.id)
    const values = { ...base.values }
    if (nextList.length) values[back.id] = nextList
    else delete values[back.id]
    staged.set(x.id, { item: { ...base, values, updatedAt: ctx.now, updatedBy: by }, diff: { ...prev?.diff, [back.id]: [x.values[back.id], values[back.id]] } })
  }
}

// ---------- Typen ----------

export interface NewField {
  name: string
  kind: FieldKind
  options?: { id?: string; name: string; group?: StatusGroup; tone?: Tone }[]
  multiple?: boolean
  target?: string
  // Relation: Gegenseite im Zieltyp mit diesem Namen anlegen
  inverseName?: string
  description?: string
}

export interface NewType {
  name: string
  singular?: string
  icon?: string
  tone?: Tone
  fields?: NewField[]
}

export interface TypeResult {
  // Geänderte oder neue Typen (bei Relationen mit Gegenseite auch der Zieltyp)
  types: TypeDef[]
}

const norm = (s: string) => s.trim().toLowerCase()
const cleanName = (s: unknown, max = 80) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

function checkTypeName(ctx: OpsContext, name: string, except?: string): string {
  const n = cleanName(name)
  if (!n) throw new ValueError('Der Name der Datenbank fehlt')
  const clash = ctx.types().find((x) => !x.deletedAt && x.id !== except && norm(typeName(x)) === norm(n))
  if (clash) throw new ValueError(`Eine Datenbank „${typeName(clash)}“ gibt es schon`)
  return n
}

function buildOptions(ctx: OpsContext, kind: FieldKind, raw: NewField['options'], old?: OptionDef[], shown: (o: OptionDef) => string = (o) => o.name ?? o.id): OptionDef[] | undefined {
  if (kind !== 'select' && kind !== 'status') return undefined
  const out: OptionDef[] = []
  for (const o of raw ?? []) {
    const prev = o.id ? old?.find((x) => x.id === o.id) : undefined
    const name = cleanName(o.name, 60)
    if (!name && !prev) continue
    const opt: OptionDef = { id: prev?.id ?? ctx.newId('o') }
    // Mitgelieferte Optionen ohne eigenen Namen behalten ihre Übersetzung, bis jemand sie umbenennt
    if (!prev) opt.name = name
    else if (name && name !== shown(prev)) opt.name = name
    else if (prev.name) opt.name = prev.name
    if (kind === 'status') {
      const group = o.group ?? prev?.group
      if (!group || !STATUS_GROUPS.includes(group)) throw new ValueError(`Status „${name}“ braucht eine Gruppe (todo, active, done)`)
      opt.group = group
    }
    const tone = o.tone ?? prev?.tone
    if (tone) opt.tone = tone
    if (out.some((x) => norm(shown(x)) === norm(shown(opt)))) throw new ValueError(`Die Option „${shown(opt)}“ gibt es zweimal`)
    out.push(opt)
  }
  if (kind === 'status') {
    for (const g of ['todo', 'done'] as const) if (!out.some((o) => o.group === g)) throw new ValueError(`Der Status braucht mindestens eine Option in der Gruppe ${g === 'todo' ? 'Offen (todo)' : 'Erledigt (done)'}`)
  }
  return out
}

function buildField(ctx: OpsContext, type: TypeDef, spec: NewField): FieldDef {
  const name = cleanName(spec.name)
  if (!name) throw new ValueError('Der Name des Feldes fehlt')
  const kinds = fieldKindsFor(type)
  if (spec.kind === 'status' && !kinds.includes('status')) throw new ValueError(`${typeName(type)} hat schon einen Status`)
  if (!kinds.includes(spec.kind)) throw new ValueError(`Feldart ${spec.kind} gibt es nicht. Möglich: ${kinds.join(', ')}`)
  if (type.fields.some((f) => norm(fieldName(type, f)) === norm(name))) throw new ValueError(`${typeName(type)} hat schon ein Feld „${name}“`)
  const field: FieldDef = { id: ctx.newId('f'), name, kind: spec.kind }
  if (spec.description) field.description = cleanName(spec.description, 300)
  if (spec.multiple && ['select', 'relation', 'email', 'phone', 'url', 'text'].includes(spec.kind)) field.multiple = true
  if (spec.kind === 'source') field.multiple = true
  // Ein Status ohne Optionen bekommt die üblichen drei, benannt in der Sprache dessen, der ihn anlegt
  const raw = spec.kind === 'status' && !spec.options?.length ? [{ name: t('Offen'), group: 'todo' as const }, { name: t('In Arbeit'), group: 'active' as const }, { name: t('Erledigt'), group: 'done' as const }] : spec.options
  const options = buildOptions(ctx, spec.kind, raw)
  if (options) field.options = options
  if (spec.kind === 'relation') {
    const target = spec.target ? ctx.types().find((x) => !x.deletedAt && (x.id === spec.target || norm(typeName(x)) === norm(spec.target!))) : undefined
    if (!target) throw new ValueError(`Relation ${name}: Ziel-Datenbank ${spec.target ?? '(fehlt)'} gibt es nicht`)
    field.target = target.id
  }
  return field
}

export function createType(ctx: OpsContext, spec: NewType): TypeResult {
  const name = checkTypeName(ctx, spec.name)
  const type: TypeDef = { id: ctx.newId('ty'), name, fields: [], createdAt: ctx.now, updatedAt: ctx.now }
  const singular = cleanName(spec.singular)
  if (singular) type.singular = singular
  if (spec.icon) type.icon = cleanName(spec.icon, 30)
  if (spec.tone) type.tone = spec.tone
  let types: TypeDef[] = [type]
  // Die neue Datenbank muss schon bekannt sein, wenn ein Feld auf sie selbst zeigt
  const inner: OpsContext = { ...ctx, type: (id) => types.find((x) => x.id === id) ?? ctx.type(id), types: () => [...ctx.types().filter((x) => !types.some((y) => y.id === x.id)), ...types] }
  for (const f of spec.fields ?? []) {
    const res = addField(inner, types[0], f)
    types = mergeTypes(types, res.types)
  }
  return { types }
}

function mergeTypes(list: TypeDef[], changed: TypeDef[]): TypeDef[] {
  const out = list.map((x) => changed.find((y) => y.id === x.id) ?? x)
  for (const c of changed) if (!out.some((x) => x.id === c.id)) out.push(c)
  return out
}

export function addField(ctx: OpsContext, type: TypeDef, spec: NewField): TypeResult {
  const field = buildField(ctx, type, spec)
  const next: TypeDef = { ...type, fields: [...type.fields, field], updatedAt: ctx.now }
  const inverse = cleanName(spec.inverseName)
  if (field.kind !== 'relation' || !inverse) return { types: [next] }
  // Gegenseite: im Zieltyp (bei einer Relation auf sich selbst im selben Typ) ein Feld, das nichts speichert
  const targetBase = field.target === type.id ? next : ctx.type(field.target!)!
  if (targetBase.fields.some((f) => norm(fieldName(targetBase, f)) === norm(inverse))) throw new ValueError(`${typeName(targetBase)} hat schon ein Feld „${inverse}“`)
  const mirror: FieldDef = { id: ctx.newId('f'), name: inverse, kind: 'relation', target: type.id, mirror: field.id, multiple: true }
  const target: TypeDef = { ...targetBase, fields: [...targetBase.fields, mirror], updatedAt: ctx.now }
  return { types: field.target === type.id ? [target] : [next, target] }
}

export interface FieldPatch {
  name?: string
  description?: string
  multiple?: boolean
  // Vollständige Liste: Optionen mit id bleiben (umbenannt), ohne id kommen neu dazu, fehlende fallen weg
  options?: NewField['options']
}

export interface FieldUpdate extends TypeResult {
  // Entfernte Optionen und ihr Ersatz (Status: erste Option derselben Gruppe), für die Einträge
  replaced: Record<string, string | null>
}

export function updateField(ctx: OpsContext, type: TypeDef, fieldId: string, patch: FieldPatch): FieldUpdate {
  const field = type.fields.find((f) => f.id === fieldId)
  if (!field) throw new ValueError(`${typeName(type)} hat kein Feld ${fieldId}`)
  const next: FieldDef = { ...field }
  if (patch.name !== undefined) {
    const name = cleanName(patch.name)
    if (field.core && name !== fieldName(type, field)) throw new ValueError(`${fieldName(type, field)} ist ein Kernfeld und behält seinen Namen`)
    if (!field.core) {
      if (!name) throw new ValueError('Der Name des Feldes fehlt')
      if (type.fields.some((f) => f.id !== fieldId && norm(fieldName(type, f)) === norm(name))) throw new ValueError(`${typeName(type)} hat schon ein Feld „${name}“`)
      next.name = name
    }
  }
  if (patch.description !== undefined) {
    const d = cleanName(patch.description, 300)
    if (d) next.description = d
    else delete next.description
  }
  if (patch.multiple !== undefined && !field.core && ['select', 'relation', 'email', 'phone', 'url', 'text'].includes(field.kind) && !field.mirror) next.multiple = patch.multiple || undefined
  const replaced: Record<string, string | null> = {}
  if (patch.options !== undefined) {
    if (field.kind !== 'select' && field.kind !== 'status') throw new ValueError(`${fieldName(type, field)} hat keine Optionen`)
    const options = buildOptions(ctx, field.kind, patch.options, field.options, (o) => optionName(type, field, o))!
    for (const old of field.options ?? []) {
      if (options.some((o) => o.id === old.id)) continue
      replaced[old.id] = field.kind === 'status' ? (options.find((o) => o.group === old.group)?.id ?? options.find((o) => o.group === 'todo')?.id ?? null) : null
    }
    next.options = options
  }
  return { types: [{ ...type, fields: type.fields.map((f) => (f.id === fieldId ? next : f)), updatedAt: ctx.now }], replaced }
}

export function removeField(ctx: OpsContext, type: TypeDef, fieldId: string): TypeResult {
  const field = type.fields.find((f) => f.id === fieldId)
  if (!field) throw new ValueError(`${typeName(type)} hat kein Feld ${fieldId}`)
  if (field.core) throw new ValueError(`${fieldName(type, field)} ist ein Kernfeld und lässt sich nicht löschen`)
  const next: TypeDef = { ...type, fields: type.fields.filter((f) => f.id !== fieldId), updatedAt: ctx.now }
  // Die zugehörige Gegenseite fällt mit weg (die Werte stehen nur auf der speichernden Seite)
  const out: TypeDef[] = [next]
  for (const other of ctx.types()) {
    const base = other.id === type.id ? next : other
    const mirrors = base.fields.filter((f) => f.mirror === fieldId && f.target === type.id)
    if (!mirrors.length) continue
    const cleaned = { ...base, fields: base.fields.filter((f) => !mirrors.includes(f)), updatedAt: ctx.now }
    if (other.id === type.id) out[0] = cleaned
    else out.push(cleaned)
  }
  return { types: out }
}

export function updateTypeMeta(ctx: OpsContext, type: TypeDef, patch: { name?: string; singular?: string; icon?: string; tone?: Tone }): TypeResult {
  const next: TypeDef = { ...type, updatedAt: ctx.now }
  if (patch.name !== undefined) {
    if (type.system && !cleanName(patch.name)) delete next.name
    else next.name = checkTypeName(ctx, patch.name, type.id)
  }
  if (patch.singular !== undefined) {
    const s = cleanName(patch.singular)
    if (s) next.singular = s
    else delete next.singular
  }
  if (patch.icon !== undefined) next.icon = cleanName(patch.icon, 30) || undefined
  if (patch.tone !== undefined) next.tone = patch.tone
  return { types: [next] }
}

// Datenbank löschen. Systemtypen bleiben. Felder anderer Typen, die auf sie zeigen, fallen weg.
export function deleteType(ctx: OpsContext, type: TypeDef): TypeResult {
  if (type.system) throw new ValueError(`${typeName(type)} gehört zu Plenum und lässt sich nicht löschen`)
  const out: TypeDef[] = [{ ...type, deletedAt: ctx.now, updatedAt: ctx.now }]
  for (const other of ctx.types()) {
    if (other.id === type.id || other.deletedAt) continue
    const fields = other.fields.filter((f) => !(f.kind === 'relation' && f.target === type.id) && !(f.computed?.field && other.fields.find((x) => x.id === f.computed!.field)?.target === type.id))
    if (fields.length !== other.fields.length) out.push({ ...other, fields, updatedAt: ctx.now })
  }
  return { types: out }
}

// Einträge, deren Option wegfiel: Wert ersetzen oder entfernen
export function replaceOptions(ctx: OpsContext, type: TypeDef, field: FieldDef, replaced: Record<string, string | null>, by: string): ItemResult[] {
  if (!Object.keys(replaced).length) return []
  const out: ItemResult[] = []
  for (const x of ctx.items()) {
    if (x.type !== type.id) continue
    const v = x.values[field.id]
    const list = asList(v)
    if (!list.some((id) => id in replaced)) continue
    const mapped = list.map((id) => (id in replaced ? replaced[id] : id)).filter((id): id is string => !!id)
    const values = { ...x.values }
    const nextValue = field.multiple ? [...new Set(mapped)] : mapped[0]
    if (nextValue == null || (Array.isArray(nextValue) && !nextValue.length)) delete values[field.id]
    else values[field.id] = nextValue
    out.push({ item: { ...x, values, updatedAt: ctx.now, updatedBy: by }, diff: { [field.id]: [v, values[field.id]] }, related: [] })
  }
  return out
}

// Änderungen an Typen, wie Oberfläche und Agent sie schicken
export type TypeOp =
  | { op: 'createType'; type: NewType }
  | { op: 'updateType'; id: string; name?: string; singular?: string; icon?: string; tone?: Tone }
  | { op: 'deleteType'; id: string }
  | { op: 'addField'; type: string; field: NewField }
  | { op: 'updateField'; type: string; field: string; patch: FieldPatch }
  | { op: 'removeField'; type: string; field: string }
