// Listen über Einträge: filtern, sortieren, gruppieren, Fortschritt und die Abschnitte von Heute.
// Oberfläche und Agent nutzen dieselben Regeln.
import { compareText } from '../i18n'
import {
  STATUS_GROUPS,
  asList,
  asRange,
  asSources,
  isDone,
  optionById,
  statusField,
  statusGroup,
  type FieldDef,
  type Item,
  type LastContact,
  type StatusGroup,
  type TypeDef,
  type Value
} from './model'
import { mirrorIds, readValue, visible } from './ops'
import { COMPANY, F, PERSON, PROJECT, TASK, fieldName, groupName, optionName } from './system'
import { companyPeople } from './companies'
import { addDays, personEmails, todayIso } from './values'

export interface ItemSource {
  type(id: string): TypeDef | undefined
  item(id: string): Item | undefined
  items(): Item[]
}

// Einfache Quelle über Listen, für Oberfläche und Tests
export function itemSource(types: TypeDef[], items: Item[]): ItemSource {
  const t = new Map(types.map((x) => [x.id, x]))
  const i = new Map(items.map((x) => [x.id, x]))
  return { type: (id) => t.get(id), item: (id) => i.get(id), items: () => items }
}

// ---------- Fortschritt ----------

export function progress(src: ItemSource, type: TypeDef, item: Item, field: FieldDef): { done: number; total: number } {
  const via = type.fields.find((f) => f.id === field.computed?.field)
  if (!via || !via.target) return { done: 0, total: 0 }
  const ids = asList(readValue(src, item, via))
  const target = src.type(via.target)
  let done = 0
  let total = 0
  for (const id of ids) {
    const x = src.item(id)
    if (!x || !visible(src, x)) continue
    total++
    if (isDone(target, x)) done++
  }
  return { done, total }
}

// ---------- Text ----------

// Titel und Text, dazu lesbare Werte (Optionen, verknüpfte Titel, Mailadressen) für die Suche
export function itemText(src: ItemSource, item: Item): string {
  const type = src.type(item.type)
  const parts = [item.title, item.body]
  for (const f of type?.fields ?? []) {
    const v = item.values[f.id]
    if (v == null) continue
    if (f.kind === 'select' || f.kind === 'status') parts.push(...asList(v).map((id) => { const o = optionById(f, id); return o ? optionName(type, f, o) : '' }))
    else if (f.kind === 'relation') parts.push(...asList(v).map((id) => src.item(id)?.title ?? ''))
    else if (f.kind === 'source') parts.push(...asSources(v).map((s) => (s.kind === 'chat' ? `${s.title ?? ''} ${s.from ?? ''} ${s.text ?? ''}` : `${s.subject ?? ''} ${'from' in s ? (s.from ?? '') : ''}`)))
    else if (typeof v === 'string' || typeof v === 'number') parts.push(String(v))
    else if (Array.isArray(v)) parts.push(...v.filter((x) => typeof x === 'string'))
  }
  if (type?.system === 'person') parts.push(...personEmails(item))
  return parts.join(' \n').toLowerCase()
}

// ---------- Filter ----------

export interface ItemFilter {
  type?: string
  // Wörter, alle müssen vorkommen
  text?: string
  // Statusgruppen, leer: alle
  groups?: StatusGroup[]
  // Feld → erlaubte Werte (Option-IDs, Eintrags-IDs). '' steht für leer.
  fields?: Record<string, string[]>
  // Fällig bis einschließlich (JJJJ-MM-TT)
  dueBefore?: string
  dueAfter?: string
}

export function matches(src: ItemSource, item: Item, f: ItemFilter): boolean {
  if (!visible(src, item)) return false
  if (f.type && item.type !== f.type) return false
  const type = src.type(item.type)
  if (f.groups?.length && statusField(type) && !f.groups.includes(statusGroup(type, item))) return false
  for (const [fieldId, allowed] of Object.entries(f.fields ?? {})) {
    if (!allowed.length) continue
    const field = type?.fields.find((x) => x.id === fieldId)
    if (!field) return false
    const raw = readValue(src, item, field)
    // Zahlen und Häkchen als Text, wie sie im Filter stehen. Ein nie gesetztes Häkchen ist „false“.
    const v = field.kind === 'checkbox' ? [String(raw === true)] : typeof raw === 'number' ? [String(raw)] : asList(raw)
    if (!(v.length ? v.some((x) => allowed.includes(x)) : allowed.includes(''))) return false
  }
  if (f.dueBefore || f.dueAfter) {
    const due = dueOf(type, item)
    if (!due) return false
    if (f.dueBefore && due > f.dueBefore) return false
    if (f.dueAfter && due < f.dueAfter) return false
  }
  if (f.text?.trim()) {
    const hay = itemText(src, item)
    if (!f.text.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w))) return false
  }
  return true
}

// Fälligkeit: das Feld due der Aufgaben, sonst das erste Datumsfeld
export function dueField(type: TypeDef | undefined): FieldDef | undefined {
  return type?.fields.find((f) => f.id === F.due && f.kind === 'date') ?? type?.fields.find((f) => f.kind === 'date')
}

export function dueOf(type: TypeDef | undefined, item: Item): string | undefined {
  const f = dueField(type)
  const v = f ? item.values[f.id] : undefined
  return typeof v === 'string' ? v : undefined
}

// ---------- Sortieren ----------

export type SortKey = 'title' | 'created' | 'updated' | string
export interface Sort {
  key: SortKey
  desc?: boolean
}

function fieldRank(src: ItemSource, type: TypeDef | undefined, field: FieldDef, item: Item): number | string | undefined {
  const v = readValue(src, item, field)
  if (v == null || (Array.isArray(v) && !v.length)) return undefined
  switch (field.kind) {
    case 'status': {
      const o = optionById(field, v)
      return o ? STATUS_GROUPS.indexOf(o.group ?? 'todo') * 100 + (field.options ?? []).indexOf(o) : undefined
    }
    case 'select': {
      const idx = (field.options ?? []).findIndex((o) => o.id === asList(v)[0])
      return idx < 0 ? undefined : idx
    }
    case 'relation':
      return src.item(asList(v)[0])?.title.toLowerCase()
    case 'range':
      return asRange(v).start ?? asRange(v).end
    case 'number':
      return typeof v === 'number' ? v : undefined
    case 'checkbox':
      return v === true ? 0 : 1
    default:
      return typeof v === 'string' ? v.toLowerCase() : Array.isArray(v) && typeof v[0] === 'string' ? v[0].toLowerCase() : undefined
  }
}

// Leere Werte stehen immer hinten, auch absteigend
export function sortItems(src: ItemSource, items: Item[], sort: Sort): Item[] {
  const rank = (x: Item): number | string | undefined => {
    if (sort.key === 'title') return x.title.toLowerCase()
    if (sort.key === 'created') return x.createdAt
    if (sort.key === 'updated') return x.updatedAt
    const type = src.type(x.type)
    const field = type?.fields.find((f) => f.id === sort.key)
    return field ? fieldRank(src, type, field, x) : undefined
  }
  const keyed = items.map((x) => ({ x, r: rank(x) }))
  keyed.sort((a, b) => {
    if (a.r === undefined && b.r === undefined) return b.x.createdAt - a.x.createdAt
    if (a.r === undefined) return 1
    if (b.r === undefined) return -1
    const c = typeof a.r === 'number' && typeof b.r === 'number' ? a.r - b.r : compareText(String(a.r), String(b.r))
    return (sort.desc ? -c : c) || b.x.createdAt - a.x.createdAt
  })
  return keyed.map((k) => k.x)
}

// ---------- Gruppieren ----------

export interface Group {
  // Option-ID, Eintrags-ID, Fälligkeit oder '' für leer
  key: string
  label: string
  tone?: string
  // Für das Brett: Wert, den ein hierher gezogener Eintrag bekommt (null: leeren)
  value?: Value | null
  items: Item[]
}

export type DueBucket = 'overdue' | 'today' | 'week' | 'later' | 'none'

export function dueBucket(due: string | undefined, now = Date.now()): DueBucket {
  if (!due) return 'none'
  const today = todayIso(now)
  if (due < today) return 'overdue'
  if (due === today) return 'today'
  if (due <= addDays(today, 7)) return 'week'
  return 'later'
}

// Gruppen eines Feldes in fester Reihenfolge: Optionen wie definiert, Relationen nach Titel, leer zuletzt.
// Leere Gruppen bleiben bei Status und Auswahl stehen (Spalten im Brett). Bei Mehrfachauswahl steht ein
// Eintrag in jeder seiner Gruppen (eine Firma, die Partner und Kunde ist, in beiden Spalten).
export function groupItems(src: ItemSource, type: TypeDef, items: Item[], fieldId: string, labels: { none: string; due: Record<DueBucket, string> }, now = Date.now()): Group[] {
  const field = type.fields.find((f) => f.id === fieldId)
  if (!field) return [{ key: '', label: '', items }]
  if (field.kind === 'status' || field.kind === 'select') {
    const groups: Group[] = (field.options ?? []).map((o) => ({ key: o.id, label: optionName(type, field, o), tone: o.tone ?? (o.group === 'done' ? 'green' : o.group === 'active' ? 'blue' : 'gray'), value: field.multiple ? [o.id] : o.id, items: [] }))
    const none: Group = { key: '', label: labels.none, value: null, items: [] }
    // Ohne gültigen Status (Status neu angelegt, Option entfernt) zählt ein Eintrag als offen wie in statusGroup
    const fallback = field.kind === 'status' ? groups.find((y) => field.options?.find((o) => o.id === y.key)?.group === 'todo') : undefined
    for (const x of items) {
      const ids = asList(x.values[field.id])
      const first = groups.find((y) => ids.includes(y.key))
      const hits = field.multiple ? groups.filter((y) => ids.includes(y.key)) : first ? [first] : []
      if (hits.length) for (const g of hits) g.items.push(x)
      else (fallback ?? none).items.push(x)
    }
    return field.kind === 'status' ? groups : [...groups, none]
  }
  if (field.kind === 'date') {
    const order: DueBucket[] = ['overdue', 'today', 'week', 'later', 'none']
    const groups = order.map((b) => ({ key: b, label: labels.due[b], items: [] as Item[] }))
    for (const x of items) {
      const v = x.values[field.id]
      groups[order.indexOf(dueBucket(typeof v === 'string' ? v : undefined, now))].items.push(x)
    }
    return groups.filter((g) => g.items.length)
  }
  if (field.kind === 'checkbox') {
    const yes: Group = { key: 'yes', label: fieldName(type, field), value: true, items: [] }
    const no: Group = { key: '', label: labels.none, value: null, items: [] }
    for (const x of items) (x.values[field.id] === true ? yes : no).items.push(x)
    return [yes, no].filter((g) => g.items.length)
  }
  if (field.kind === 'relation') {
    const map = new Map<string, Group>()
    const none: Group = { key: '', label: labels.none, value: null, items: [] }
    for (const x of items) {
      const ids = asList(readValue(src, x, field)).filter((id) => {
        const y = src.item(id)
        return !!y && visible(src, y)
      })
      if (!ids.length) none.items.push(x)
      for (const id of field.multiple ? ids : ids.slice(0, 1)) {
        let g = map.get(id)
        if (!g) map.set(id, (g = { key: id, label: src.item(id)!.title, value: [id], items: [] }))
        g.items.push(x)
      }
    }
    return [...[...map.values()].sort((a, b) => compareText(a.label, b.label)), ...(none.items.length ? [none] : [])]
  }
  // Text und Zahl: nach Wert
  const map = new Map<string, Group>()
  for (const x of items) {
    const v = x.values[field.id]
    const key = v == null ? '' : String(Array.isArray(v) ? v[0] : v)
    let g = map.get(key)
    if (!g) map.set(key, (g = { key, label: key || labels.none, items: [] }))
    g.items.push(x)
  }
  return [...map.values()].sort((a, b) => (a.key === '' ? 1 : b.key === '' ? -1 : compareText(a.label, b.label)))
}

// Neuer Wert, wenn eine Karte aus der Gruppe from in eine Gruppe mit dem Wert to gezogen wird. Bei
// Mehrfachauswahl weicht nur die Option der Herkunft (in „Ohne“ keiner neuen), die anderen bleiben.
export function dropValue(field: FieldDef, current: Value | undefined, from: string, to: Value | null): Value | null {
  if (field.kind !== 'select' || !field.multiple) return to
  const next = [...new Set([...asList(current).filter((o) => o !== from), ...asList(to ?? undefined)])]
  return next.length ? next : null
}

// Felder, nach denen sich gruppieren lässt
export function groupableFields(type: TypeDef): FieldDef[] {
  return type.fields.filter((f) => ['status', 'select', 'date', 'checkbox', 'relation'].includes(f.kind) && !(f.kind === 'relation' && f.multiple && f.mirror))
}

// ---------- Ich ----------

// Personen, die man selbst ist: Ihre Mailadresse gehört zu einem der eigenen Konten
export function myPersonIds(src: ItemSource, myEmails: string[]): string[] {
  const mine = new Set(myEmails.map((e) => e.toLowerCase()))
  return src
    .items()
    .filter((x) => x.type === PERSON && visible(src, x) && personEmails(x).some((e) => mine.has(e)))
    .map((x) => x.id)
}

// ---------- Heute ----------

export interface TodaySections {
  overdue: Item[]
  today: Item[]
  active: Item[]
  waiting: Item[]
  upcoming: Item[]
  doneToday: Item[]
}

// Meine offenen Aufgaben (ohne Zuständige oder mir zugewiesen): überfällig, heute fällig, in Arbeit,
// wartet auf andere, die nächsten sieben Tage. Dazu, was heute erledigt wurde.
export function todaySections(src: ItemSource, me: string[], now = Date.now()): TodaySections {
  const today = todayIso(now)
  const week = addDays(today, 7)
  const out: TodaySections = { overdue: [], today: [], active: [], waiting: [], upcoming: [], doneToday: [] }
  const type = src.type(TASK)
  if (!type) return out
  const dayStart = new Date(now).setHours(0, 0, 0, 0)
  for (const x of src.items()) {
    if (x.type !== TASK || !visible(src, x)) continue
    const assignee = asList(x.values[F.assignee])
    if (assignee.length && !assignee.some((id) => me.includes(id))) continue
    const group = statusGroup(type, x)
    if (group === 'done') {
      if (x.updatedAt >= dayStart) out.doneToday.push(x)
      continue
    }
    const due = dueOf(type, x)
    if (due && due < today) out.overdue.push(x)
    else if (due === today) out.today.push(x)
    else if (asList(x.values[F.waitingFor]).length) out.waiting.push(x)
    else if (group === 'active') out.active.push(x)
    else if (due && due <= week) out.upcoming.push(x)
  }
  const byDue = (a: Item, b: Item) => (dueOf(type, a) ?? '').localeCompare(dueOf(type, b) ?? '') || priorityRank(type, a) - priorityRank(type, b) || a.createdAt - b.createdAt
  const byPriority = (a: Item, b: Item) => priorityRank(type, a) - priorityRank(type, b) || a.createdAt - b.createdAt
  out.overdue.sort(byDue)
  out.today.sort(byPriority)
  out.active.sort(byPriority)
  out.waiting.sort(byDue)
  out.upcoming.sort(byDue)
  out.doneToday.sort((a, b) => b.updatedAt - a.updatedAt)
  return out
}

export function priorityRank(type: TypeDef | undefined, item: Item): number {
  const f = type?.fields.find((x) => x.id === F.priority)
  const idx = f?.options?.findIndex((o) => o.id === item.values[F.priority]) ?? -1
  return idx < 0 ? 99 : idx
}

// Offene Aufgaben, die auf eine Person warten oder ihr gehören (Personenseite)
export function personTasks(src: ItemSource, personId: string): { assigned: Item[]; waiting: Item[] } {
  const type = src.type(TASK)
  const assigned: Item[] = []
  const waiting: Item[] = []
  for (const x of src.items()) {
    if (x.type !== TASK || !visible(src, x)) continue
    if (asList(x.values[F.waitingFor]).includes(personId) && !isDone(type, x)) waiting.push(x)
    else if (asList(x.values[F.assignee]).includes(personId)) assigned.push(x)
  }
  const open = (x: Item) => (isDone(type, x) ? 1 : 0)
  assigned.sort((a, b) => open(a) - open(b) || (dueOf(type, a) ?? '9').localeCompare(dueOf(type, b) ?? '9'))
  return { assigned, waiting }
}

// ---------- Letzter Kontakt ----------

// Letzter Kontakt eines Eintrags: bei Personen der gespeicherte, bei Firmen der neueste ihrer Personen
export function itemLastContact(src: ItemSource, item: Item, get: (personId: string) => LastContact | undefined): LastContact | undefined {
  const type = src.type(item.type)
  const field = type?.fields.find((f) => f.computed?.fn === 'lastContact')
  const via = field?.computed?.field ? type!.fields.find((f) => f.id === field.computed!.field) : undefined
  if (!via) return get(item.id)
  let best: LastContact | undefined
  let checked = false
  for (const id of asList(readValue(src, item, via))) {
    const c = get(id)
    if (!c) continue
    checked = true
    if (c.at && (!best || c.at > best.at)) best = c
  }
  // Nachgesehen, aber nichts gefunden: wie bei einer Person at 0, damit „Kein Kontakt gefunden“ erscheint
  return best ?? (checked ? { at: 0, kind: 'mail', checkedAt: 0 } : undefined)
}

// ---------- Firmen und Beteiligte ----------

export interface Party {
  // Firma oder undefined für Personen ohne Firma
  company?: Item
  // Kunde des Projekts
  customer: boolean
  people: Item[]
}

// Wer an einem Projekt beteiligt ist, nach Firma: zuerst der Kunde, dann die beteiligten Firmen, dann Firmen,
// die nur über ihre Personen dabei sind, zuletzt Personen ohne Firma
export function projectParties(src: ItemSource, project: Item): Party[] {
  const alive = (id: string) => {
    const x = src.item(id)
    return x && visible(src, x) ? x : undefined
  }
  const people = asList(project.values[F.people]).map(alive).filter((x): x is Item => !!x && x.type === PERSON)
  const customer = asList(project.values[F.customer]).map(alive).find((x) => x?.type === COMPANY)
  const listed = asList(project.values[F.companies]).map(alive).filter((x): x is Item => !!x && x.type === COMPANY)
  const out: Party[] = []
  const add = (company: Item, customer = false) => {
    if (!out.some((p) => p.company?.id === company.id)) out.push({ company, customer, people: [] })
  }
  if (customer) add(customer, true)
  for (const c of listed) add(c)
  const extra: Item[] = []
  for (const p of people) {
    const c = alive(asList(p.values[F.company])[0] ?? '')
    if (c && c.type === COMPANY && !out.some((x) => x.company?.id === c.id) && !extra.includes(c)) extra.push(c)
  }
  for (const c of extra.sort((a, b) => compareText(a.title, b.title))) add(c)
  for (const p of people) {
    const c = alive(asList(p.values[F.company])[0] ?? '')
    const party = out.find((x) => x.company && x.company.id === c?.id)
    if (party) party.people.push(p)
    else {
      let none = out.find((x) => !x.company)
      if (!none) out.push((none = { customer: false, people: [] }))
      none.people.push(p)
    }
  }
  // Personen ohne Firma stehen immer am Ende
  return [...out.filter((x) => x.company), ...out.filter((x) => !x.company)]
}

// Offene Aufgaben rund um eine Firma: aus Projekten, an denen sie beteiligt oder Kunde ist, und solche, die
// einer ihrer Personen gehören oder auf sie warten
export function companyTasks(src: ItemSource, companyId: string): Item[] {
  const type = src.type(TASK)
  const people = new Set(companyPeople(src, companyId).map((x) => x.id))
  const projects = new Set(
    src
      .items()
      .filter((x) => x.type === PROJECT && visible(src, x) && (asList(x.values[F.customer]).includes(companyId) || asList(x.values[F.companies]).includes(companyId)))
      .map((x) => x.id)
  )
  const out = src.items().filter((x) => {
    if (x.type !== TASK || !visible(src, x) || isDone(type, x)) return false
    if (asList(x.values[F.project]).some((id) => projects.has(id))) return true
    return [...asList(x.values[F.assignee]), ...asList(x.values[F.waitingFor])].some((id) => people.has(id))
  })
  return out.sort((a, b) => (dueOf(type, a) ?? '9').localeCompare(dueOf(type, b) ?? '9') || priorityRank(type, a) - priorityRank(type, b) || a.createdAt - b.createdAt)
}

export { groupName, mirrorIds }
