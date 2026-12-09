// Werte lesen und prüfen: Datum, Status, Auswahl, Relationen. Der Agent und die Schnellerfassung schreiben
// frei („morgen“, „erledigt“, „Anna“), hier wird daraus der gespeicherte Wert. Was sich nicht lesen
// lässt, wird mit Grund abgelehnt, nichts wird geraten.
import { intlLocale } from '../i18n'
import { STATUS_GROUPS, asList, asMicrosoft, type DateRange, type FieldDef, type Item, type OptionDef, type SourceRef, type StatusGroup, type TypeDef, type Value } from './model'
import { F, fieldName, optionAliases, optionName, typeName } from './system'

// Fehler mit einer Meldung, die so an den Agenten oder in die Oberfläche geht
export class ValueError extends Error {
  readonly expected = true
}

// ---------- Datum ----------

const pad = (n: number) => String(n).padStart(2, '0')

// Tag in Ortszeit als JJJJ-MM-TT
export function isoDay(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function todayIso(now = Date.now()): string {
  return isoDay(new Date(now))
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  return isoDay(new Date(y, m - 1, d + days))
}

export function dayStart(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).getTime()
}

const validDay = (y: number, m: number, d: number) => {
  const x = new Date(y, m - 1, d)
  return x.getFullYear() === y && x.getMonth() === m - 1 && x.getDate() === d
}

// Wochentage in beiden Sprachen, Sonntag = 0
const WEEKDAYS: [RegExp, number][] = [
  [/^(so|son|sonntag|su|sun|sunday)$/, 0],
  [/^(mo|mon|montag|monday)$/, 1],
  [/^(di|die|dienstag|tu|tue|tues|tuesday)$/, 2],
  [/^(mi|mit|mittwoch|we|wed|wednesday)$/, 3],
  [/^(do|don|donnerstag|th|thu|thur|thurs|thursday)$/, 4],
  [/^(fr|fre|freitag|fri|friday)$/, 5],
  [/^(sa|sam|samstag|sat|saturday)$/, 6]
]

// Liest ein Datum: JJJJ-MM-TT, TT.MM.JJJJ, TT.MM., MM/TT/JJJJ, heute, morgen, übermorgen, ein Wochentag
// (der nächste, heute zählt mit), nächste Woche (Montag), +3d, +2w, in 3 Tagen. undefined: nicht lesbar.
export function parseDay(input: string, now = Date.now()): string | undefined {
  const s = input.trim().toLowerCase().replace(/\s+/g, ' ')
  if (!s) return undefined
  const today = todayIso(now)
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[t ].*)?$/)
  if (m) return validDay(+m[1], +m[2], +m[3]) ? `${m[1]}-${pad(+m[2])}-${pad(+m[3])}` : undefined
  m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})?$/)
  if (m) {
    const nowYear = new Date(now).getFullYear()
    let y = m[3] ? +m[3] : nowYear
    if (m[3] && m[3].length === 2) y += 2000
    if (!validDay(y, +m[2], +m[1])) return undefined
    let iso = `${y}-${pad(+m[2])}-${pad(+m[1])}`
    // Ohne Jahr: der nächste solche Tag
    if (!m[3] && iso < today) iso = `${y + 1}-${pad(+m[2])}-${pad(+m[1])}`
    return iso
  }
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (m) return validDay(+m[3], +m[1], +m[2]) ? `${m[3]}-${pad(+m[1])}-${pad(+m[2])}` : undefined
  if (/^(heute|today|tod)$/.test(s)) return today
  if (/^(morgen|tomorrow|tmr|tom)$/.test(s)) return addDays(today, 1)
  if (/^(übermorgen|uebermorgen|day after tomorrow)$/.test(s)) return addDays(today, 2)
  if (/^(gestern|yesterday)$/.test(s)) return addDays(today, -1)
  if (/^(nächste woche|naechste woche|next week)$/.test(s)) {
    const dow = new Date(now).getDay()
    return addDays(today, ((8 - dow) % 7) || 7)
  }
  m = s.match(/^\+(\d{1,3}) ?([dtwm])$/) ?? s.match(/^in (\d{1,3}) (tag|tagen|day|days|woche|wochen|week|weeks)$/)
  if (m) {
    const n = +m[1]
    const unit = m[2][0]
    return addDays(today, unit === 'w' ? n * 7 : unit === 'm' ? n * 30 : n)
  }
  const wd = WEEKDAYS.find(([re]) => re.test(s.replace(/\.$/, '')))
  if (wd) {
    const dow = new Date(now).getDay()
    return addDays(today, (wd[1] - dow + 7) % 7)
  }
  return undefined
}

// Kurz zum Anzeigen: Heute, Morgen, Gestern, Wochentag in der nächsten Woche, sonst Datum
export function dayLabel(iso: string, now = Date.now(), labels: { today: string; tomorrow: string; yesterday: string }): string {
  const today = todayIso(now)
  if (iso === today) return labels.today
  if (iso === addDays(today, 1)) return labels.tomorrow
  if (iso === addDays(today, -1)) return labels.yesterday
  const d = new Date(dayStart(iso))
  const diff = Math.round((dayStart(iso) - dayStart(today)) / 86_400_000)
  if (diff > 1 && diff < 7) return d.toLocaleDateString(intlLocale(), { weekday: 'long' })
  const sameYear = d.getFullYear() === new Date(now).getFullYear()
  return d.toLocaleDateString(intlLocale(), sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' })
}

// ---------- Optionen ----------

const GROUP_WORDS: Record<StatusGroup, RegExp> = {
  todo: /^(todo|to do|open|offen|neu|new|geplant|planned|not started|backlog)$/,
  active: /^(active|aktiv|doing|in arbeit|in progress|läuft|laeuft|laufend|begonnen|started|wip)$/,
  done: /^(done|erledigt|fertig|abgeschlossen|completed|complete|finished|closed|geschlossen)$/
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')

// Option nach ID oder Namen (in der Sprache der Oberfläche)
export function findOption(type: TypeDef | undefined, field: FieldDef, raw: string): OptionDef | undefined {
  const s = norm(raw)
  const options = field.options ?? []
  return options.find((o) => o.id === raw.trim()) ?? options.find((o) => norm(optionName(type, field, o)) === s) ?? options.find((o) => optionAliases(type, field, o).some((a) => norm(a) === s))
}

export function findStatus(type: TypeDef | undefined, field: FieldDef, raw: string): OptionDef | undefined {
  const exact = findOption(type, field, raw)
  if (exact) return exact
  const s = norm(raw)
  const group = STATUS_GROUPS.find((g) => GROUP_WORDS[g].test(s))
  return group ? field.options?.find((o) => o.group === group) : undefined
}

// ---------- Relationen ----------

export interface ResolveContext {
  types: TypeDef[]
  items: Item[]
  now: number
  // Unbekannte Person mit Mailadresse anlegen (nur der Agent und die Oberfläche beim Anlegen aus einer Mail)
  createPerson?(email: string, name?: string): Item
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/
export const isEmail = (s: string) => EMAIL.test(s.trim())

// „Anna Muster <anna@example.com>“ oder nur die Adresse
export function parseAddress(raw: string): { name?: string; email: string } | undefined {
  const s = raw.trim()
  const m = s.match(/^(.*?)\s*<([^<>]+)>$/)
  if (m && isEmail(m[2])) return { name: m[1].replace(/^["']|["']$/g, '').trim() || undefined, email: m[2].trim().toLowerCase() }
  return isEmail(s) ? { email: s.toLowerCase() } : undefined
}

export function personEmails(item: Item): string[] {
  const list = asList(item.values[F.emails]).map((e) => e.toLowerCase())
  const upn = asMicrosoft(item.values[F.microsoft])?.upn?.toLowerCase()
  return upn && !list.includes(upn) ? [...list, upn] : list
}

// Person mit dieser Mailadresse oder MRI
export function findPerson(items: Item[], personType: string, q: { email?: string; mri?: string }): Item | undefined {
  const email = q.email?.trim().toLowerCase()
  return items.find((x) => {
    if (x.type !== personType || x.deletedAt) return false
    if (email && personEmails(x).includes(email)) return true
    return !!q.mri && asMicrosoft(x.values[F.microsoft])?.mri === q.mri
  })
}

// Ein Eintrag aus ID, Titel oder (bei Personen) Mailadresse. Mehrdeutiges wird abgelehnt.
export function resolveRef(ctx: ResolveContext, target: TypeDef, raw: string): Item {
  const s = raw.trim()
  // Per ID auch Gelöschte: Die Oberfläche schickt bei Relationen die ganze Liste, ops.ts entscheidet
  const byId = ctx.items.find((x) => x.type === target.id && x.id === s)
  if (byId) return byId
  const pool = ctx.items.filter((x) => x.type === target.id && !x.deletedAt)
  if (target.system === 'person') {
    const addr = parseAddress(s)
    if (addr) {
      const found = findPerson(pool, target.id, { email: addr.email })
      if (found) return found
      if (ctx.createPerson) return ctx.createPerson(addr.email, addr.name)
      throw new ValueError(`Keine Person mit ${addr.email}`)
    }
  }
  const n = norm(s)
  const exact = pool.filter((x) => norm(x.title) === n)
  if (exact.length === 1) return exact[0]
  const partial = exact.length ? exact : pool.filter((x) => norm(x.title).includes(n))
  if (partial.length === 1) return partial[0]
  const name = typeName(target)
  if (!partial.length) throw new ValueError(`„${s}“ gibt es in ${name} nicht${target.system === 'person' ? '. Mit einer Mailadresse wird die Person angelegt.' : '.'}`)
  throw new ValueError(`„${s}“ ist in ${name} nicht eindeutig: ${partial.slice(0, 6).map((x) => `${x.title} (${x.id})`).join(', ')}`)
}

// ---------- Werte ----------

function list(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string') return raw.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean)
  return raw == null ? [] : [raw]
}

function parseNumber(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw !== 'string') return undefined
  const s = raw.trim().replace(/\s/g, '')
  // 1.234,5 (deutsch) und 1,234.5 (englisch)
  const de = /^-?\d{1,3}(\.\d{3})*(,\d+)?$|^-?\d+(,\d+)?$/.test(s)
  const v = Number(de && s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, ''))
  return Number.isFinite(v) ? v : undefined
}

function parseBool(raw: unknown): boolean | undefined {
  if (typeof raw === 'boolean') return raw
  const s = typeof raw === 'string' ? norm(raw) : typeof raw === 'number' ? String(raw) : ''
  if (/^(true|ja|yes|1|x|an|on|wahr)$/.test(s)) return true
  if (/^(false|nein|no|0|aus|off|falsch)$/.test(s)) return false
  return undefined
}

function day(raw: unknown, now: number, label: string): string {
  const v = typeof raw === 'string' ? parseDay(raw, now) : undefined
  if (!v) throw new ValueError(`${label}: „${String(raw)}“ ist kein Datum. Erwartet wird z. B. 2026-12-24, 24.12., morgen oder Freitag.`)
  return v
}

// Freie Eingabe in den gespeicherten Wert. null oder leer löscht den Wert.
export function coerceValue(ctx: ResolveContext, type: TypeDef, field: FieldDef, raw: unknown): Value | null {
  const label = fieldName(type, field)
  if (raw == null || raw === '' || (Array.isArray(raw) && raw.length === 0)) return null
  switch (field.kind) {
    case 'computed':
      throw new ValueError(`${label} wird berechnet und lässt sich nicht setzen`)
    case 'text':
    case 'url':
    case 'phone': {
      if (field.multiple) return list(raw).map((x) => String(x).trim()).filter(Boolean)
      const s = String(raw).trim()
      if (field.kind === 'url' && s && !/^[a-z][a-z0-9+.-]*:/i.test(s)) return `https://${s}`
      return s || null
    }
    case 'email': {
      const out = list(raw).map((x) => String(x).trim().toLowerCase())
      const bad = out.filter((x) => !isEmail(x))
      if (bad.length) throw new ValueError(`${label}: keine E-Mail-Adresse: ${bad.join(', ')}`)
      return field.multiple ? [...new Set(out)] : (out[0] ?? null)
    }
    case 'number': {
      const n = parseNumber(raw)
      if (n === undefined) throw new ValueError(`${label}: „${String(raw)}“ ist keine Zahl`)
      return n
    }
    case 'checkbox': {
      const b = parseBool(raw)
      if (b === undefined) throw new ValueError(`${label}: „${String(raw)}“ ist weder ja noch nein`)
      return b
    }
    case 'date':
      return day(raw, ctx.now, label)
    case 'range': {
      let r: DateRange
      if (typeof raw === 'object' && !Array.isArray(raw)) {
        const o = raw as Record<string, unknown>
        r = { start: o.start ? day(o.start, ctx.now, label) : undefined, end: o.end ? day(o.end, ctx.now, label) : undefined }
      } else {
        const parts = String(raw).split(/\s*(?:\.\.|–|—|bis|to)\s*|\s+-\s+/)
        r = { start: parts[0] ? day(parts[0], ctx.now, label) : undefined, end: parts[1] ? day(parts[1], ctx.now, label) : undefined }
      }
      if (r.start && r.end && r.end < r.start) throw new ValueError(`${label}: Das Ende liegt vor dem Beginn`)
      return r.start || r.end ? r : null
    }
    case 'status': {
      const o = findStatus(type, field, String(raw))
      if (!o) throw new ValueError(`${label}: „${String(raw)}“ gibt es nicht. Möglich: ${(field.options ?? []).map((x) => optionName(type, field, x)).join(', ')}`)
      return o.id
    }
    case 'select': {
      const values = field.multiple ? list(raw) : [raw]
      const ids = values.map((v) => {
        const o = findOption(type, field, String(v))
        if (!o) throw new ValueError(`${label}: „${String(v)}“ gibt es nicht. Möglich: ${(field.options ?? []).map((x) => optionName(type, field, x)).join(', ')}`)
        return o.id
      })
      return field.multiple ? [...new Set(ids)] : ids[0]
    }
    case 'relation': {
      const target = ctx.types.find((x) => x.id === field.target && !x.deletedAt)
      if (!target) throw new ValueError(`${label}: Die Datenbank dazu gibt es nicht mehr`)
      const ids = [...new Set(list(raw).map((v) => resolveRef(ctx, target, String(v)).id))]
      if (!field.multiple && ids.length > 1) throw new ValueError(`${label}: nur ein Eintrag möglich`)
      return ids
    }
    case 'source':
      return list(raw).filter((x): x is SourceRef => !!x && typeof x === 'object' && ['mail', 'chat', 'event'].includes((x as SourceRef).kind))
    case 'microsoft': {
      if (typeof raw !== 'object' || Array.isArray(raw)) throw new ValueError(`${label}: erwartet { mri, upn }`)
      const o = raw as Record<string, unknown>
      const link = { mri: typeof o.mri === 'string' ? o.mri : undefined, upn: typeof o.upn === 'string' ? o.upn.toLowerCase() : undefined, accountId: typeof o.accountId === 'string' ? o.accountId : undefined }
      return link.mri || link.upn ? link : null
    }
  }
}

// Datum und Zahl in der Sprache der Oberfläche
export function formatNumber(n: number): string {
  return n.toLocaleString(intlLocale())
}

// Zahl aus einem Eingabefeld in der Sprache der App: „1.234,5“ auf Deutsch, „1,234.5“ auf Englisch.
// Die freie Lesart in coerceValue (für den Agenten) rät bei „1.234“, hier entscheidet die Sprache.
export function parseLocalNumber(text: string, locale = intlLocale()): number | undefined {
  const parts = new Intl.NumberFormat(locale).formatToParts(12345.6)
  const group = parts.find((p) => p.type === 'group')?.value ?? ','
  const decimal = parts.find((p) => p.type === 'decimal')?.value ?? '.'
  let t = text.trim().replace(/\s/g, '')
  const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Tausender nur in Dreiergruppen. „1.5“ auf Deutsch ist kein Tausenderpunkt, sondern das Komma
  if (t.includes(group) && !new RegExp(`^-?\\d{1,3}(${esc(group)}\\d{3})+(${esc(decimal)}\\d+)?$`).test(t)) {
    if (t.includes(decimal) || t.split(group).length > 2) return undefined
    t = t.replace(group, decimal)
  }
  const s = t.split(group).join('').replace(decimal, '.')
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return undefined
  const v = Number(s)
  return Number.isFinite(v) ? v : undefined
}

export function formatDay(iso: string): string {
  return new Date(dayStart(iso)).toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short', year: 'numeric' })
}
