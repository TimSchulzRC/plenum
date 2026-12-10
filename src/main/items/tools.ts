// Werkzeuge für Aufgaben, Projekte, Personen, Firmen und eigene Datenbanken, für den Agenten in der App und den
// lokalen MCP-Server. Lesen, anlegen, ändern, löschen (Papierkorb) und wiederherstellen. Jede Änderung
// trägt die Herkunft des Aufrufers. Nach außen wird nichts gesendet.
// Ohne Electron-Abhängigkeiten, damit `pnpm test` die Werkzeuge mit Testkonten prüft.
import {
  STATUS_GROUPS,
  USER_FIELD_KINDS,
  asList,
  asMicrosoft,
  asRange,
  asSources,
  optionById,
  statusField,
  type Change,
  type FieldDef,
  type FieldKind,
  type Item,
  type LastContact,
  type SourceRef,
  type StatusGroup,
  type TypeDef,
  type Value
} from '@shared/items/model'
import { readValue, type NewField } from '@shared/items/ops'
import { itemLastContact, itemSource, matches, myPersonIds, progress, sortItems, type ItemFilter } from '@shared/items/query'
import { F, TASK, fieldName, findField, findType, groupName, optionName, titleName, typeName, typeSingular } from '@shared/items/system'
import { t } from '@shared/i18n'
import { coerceValue, findOption, findStatus, parseDay, ValueError } from '@shared/items/values'
import { PLENUM_AGENT, agentOrigin, originLabel } from '@shared/items/origin'
import type { CallContext, ToolDef } from '../mcp/protocol'
import { accountFor, findMail, localIso, ToolError, type McpAccount, type ToolDeps } from '../mcp/tools'
import type { ItemService } from './service'

export interface ItemToolDeps {
  items: ItemService
  accounts(): McpAccount[]
  // Mailadressen der eigenen Konten (für „mir zugewiesen“)
  myEmails(): string[]
  lastContact?(personId: string): LastContact | undefined
  now?(): number
}

export const ITEM_TOOL_NAMES = ['list_databases', 'search_items', 'get_item', 'create_item', 'update_item', 'delete_item', 'restore_item', 'create_database', 'update_database', 'get_changes'] as const

// Herkunft einer Änderung aus dem Aufruf
export function callOrigin(ctx: CallContext | undefined): string {
  return ctx?.inApp ? PLENUM_AGENT : agentOrigin(ctx?.client)
}

export const itemLink = (id: string) => `plenum://item/${encodeURIComponent(id)}`

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

function schema(props: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties: props, required, additionalProperties: false }
}

// Ein Agent gibt Fehler aus dem Datenkern so weiter, wie sie sind
function wrap<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof ValueError) throw new ToolError(e.message)
    throw e
  }
}

// ---------- Ausgabe ----------

function sourceOut(s: SourceRef): Record<string, unknown> {
  if (s.kind === 'mail') return { kind: 'mail', account: s.mailbox ?? s.accountId, message_id: s.id, subject: s.subject, from: s.from, at: localIso(s.at), link: `plenum://mail/${encodeURIComponent(s.mailbox ?? s.accountId)}/${encodeURIComponent(s.id)}` }
  if (s.kind === 'chat') return { kind: 'chat', account: s.mailbox ?? s.accountId, conversation_id: s.conversationId, message_id: s.messageId, thread_id: s.threadId, title: s.title, from: s.from, text: s.text, at: localIso(s.at), link: `plenum://chat/${encodeURIComponent(s.mailbox ?? s.accountId)}/${encodeURIComponent(s.conversationId)}` }
  return { kind: 'event', account: s.mailbox ?? s.accountId, event_id: s.id, subject: s.subject, start: localIso(s.at) }
}

function valueOut(deps: ItemToolDeps, type: TypeDef, field: FieldDef, item: Item): unknown {
  const src = itemSource(deps.items.liveTypes(), deps.items.liveItems())
  if (field.kind === 'computed') {
    if (field.computed?.fn === 'progress') {
      const p = progress(src, type, item, field)
      return p.total ? `${p.done}/${p.total} (${Math.round((p.done / p.total) * 100)} %)` : undefined
    }
    if (field.computed?.fn === 'lastContact') {
      // Bei Firmen der neueste Kontakt ihrer Personen. at 0: nachgesehen, nichts gefunden.
      const c = itemLastContact(src, item, (id) => deps.lastContact?.(id))
      return c?.at ? { at: localIso(c.at), via: c.kind, title: c.title } : undefined
    }
    return undefined
  }
  const v = readValue(src, item, field)
  if (v == null || (Array.isArray(v) && !v.length)) return undefined
  switch (field.kind) {
    case 'status':
    case 'select': {
      const names = asList(v).map((id) => {
        const o = optionById(field, id)
        return o ? optionName(type, field, o) : id
      })
      return field.multiple ? names : names[0]
    }
    case 'relation': {
      const refs = asList(v)
        .map((id) => src.item(id))
        .filter((x): x is Item => !!x)
        .map((x) => ({ id: x.id, title: x.title }))
      return field.multiple ? refs : refs[0]
    }
    case 'source':
      return asSources(v).map(sourceOut)
    case 'range':
      return asRange(v)
    case 'microsoft': {
      const m = asMicrosoft(v)
      return m ? { mri: m.mri, upn: m.upn } : undefined
    }
    default:
      return v
  }
}

// Kurzfassung für Listen
function itemSummary(deps: ItemToolDeps, item: Item): Record<string, unknown> {
  const type = deps.items.type(item.type)!
  const out: Record<string, unknown> = { id: item.id, database: typeName(type), title: item.title }
  const sf = statusField(type)
  if (sf) out.status = valueOut(deps, type, sf, item)
  // Unter values, damit ein Feld namens „title“ oder „id“ nichts überdeckt
  const values: Record<string, unknown> = {}
  for (const f of type.fields) {
    if (f.kind === 'status' || f.mirror || f.kind === 'source' || f.kind === 'microsoft' || f.kind === 'computed') continue
    const v = valueOut(deps, type, f, item)
    if (v !== undefined) values[fieldName(type, f)] = v
  }
  if (Object.keys(values).length) out.values = values
  out.link = itemLink(item.id)
  return out
}

function itemFull(deps: ItemToolDeps, item: Item): Record<string, unknown> {
  const type = deps.items.type(item.type)!
  const values: Record<string, unknown> = {}
  for (const f of type.fields) {
    const v = valueOut(deps, type, f, item)
    if (v !== undefined) values[fieldName(type, f)] = v
  }
  const history = deps.items
    .history(item.id)
    .slice(-10)
    .map((c) => changeOut(deps, c))
  return {
    id: item.id,
    database: typeName(type),
    title: item.title,
    body: item.body || undefined,
    values,
    created: { at: localIso(item.createdAt), by: originLabel(item.createdBy) },
    updated: { at: localIso(item.updatedAt), by: originLabel(item.updatedBy) },
    deleted: item.deletedAt ? localIso(item.deletedAt) : undefined,
    link: itemLink(item.id),
    history
  }
}

function diffValue(deps: ItemToolDeps, type: TypeDef | undefined, key: string, v: unknown): unknown {
  if (v == null) return null
  const field = type?.fields.find((f) => f.id === key)
  if (!field) return key === 'body' && typeof v === 'string' ? (v.length > 200 ? `${v.slice(0, 200)} …` : v) : v
  if (field.kind === 'status' || field.kind === 'select') return asList(v as Value).map((id) => { const o = optionById(field, id); return o ? optionName(type, field, o) : id }).join(', ')
  if (field.kind === 'relation') return asList(v as Value).map((id) => deps.items.item(id)?.title ?? id)
  if (field.kind === 'source') return asSources(v as Value).map((s) => (s.kind === 'chat' ? s.title : s.subject))
  return v
}

const ACTIONS: Record<Change['op'], string> = {
  'item.create': 'angelegt',
  'item.update': 'geändert',
  'item.delete': 'gelöscht',
  'item.restore': 'wiederhergestellt',
  'type.create': 'Datenbank angelegt',
  'type.update': 'Datenbank geändert',
  'type.delete': 'Datenbank gelöscht'
}

function changeOut(deps: ItemToolDeps, c: Change): Record<string, unknown> {
  const isType = c.op.startsWith('type.')
  const item = isType ? undefined : deps.items.item(c.id)
  const type = isType ? deps.items.type(c.id) : item ? deps.items.type(item.type) : undefined
  const fields: Record<string, unknown> = {}
  for (const [key, [before, after]] of Object.entries(c.diff ?? {})) {
    const f = type?.fields.find((x) => x.id === key)
    const name = f ? fieldName(type, f) : key === 'title' ? titleName(type) : key === 'body' ? t('Beschreibung') : key
    fields[name] = c.op === 'item.create' ? diffValue(deps, type, key, after) : { before: diffValue(deps, type, key, before), after: diffValue(deps, type, key, after) }
  }
  return {
    cursor: c.seq,
    at: localIso(c.at),
    by: originLabel(c.by),
    action: ACTIONS[c.op],
    database: type ? typeName(type) : undefined,
    item: item ? { id: item.id, title: item.title } : undefined,
    fields: Object.keys(fields).length && !isType ? fields : undefined
  }
}

// ---------- Eingabe ----------

function typeArg(deps: ItemToolDeps, v: unknown): TypeDef {
  const key = str(v)
  if (!key) throw new ToolError('database fehlt (z. B. Aufgaben, Projekte, Personen, Firmen oder eine eigene Datenbank aus list_databases)')
  const type = findType(deps.items.liveTypes(), key)
  if (!type) throw new ToolError(`Datenbank „${key}“ gibt es nicht. Vorhanden: ${deps.items.liveTypes().map((x) => typeName(x)).join(', ')}`)
  return type
}

function itemArg(deps: ItemToolDeps, v: unknown, deleted = false): Item {
  const raw = str(v)
  if (!raw) throw new ToolError('id fehlt')
  const id = decodeURIComponent(raw.replace(/^plenum:\/\/item\//, ''))
  const item = deps.items.item(id)
  if (!item || (!deleted && item.deletedAt)) throw new ToolError(`Eintrag ${id} gibt es nicht${item?.deletedAt ? ' mehr (gelöscht, restore_item holt ihn zurück)' : ''}`)
  return item
}

// values: Feldname oder ID → freier Wert. Unbekannte Felder werden mit den vorhandenen abgelehnt.
function valuesArg(type: TypeDef, v: unknown): Record<string, unknown> {
  if (v == null) return {}
  if (typeof v !== 'object' || Array.isArray(v)) throw new ToolError('values muss ein Objekt sein: { "Feldname": Wert }')
  const out: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(v as Record<string, unknown>)) {
    const field = findField(type, key)
    if (!field) throw new ToolError(`${typeName(type)} hat kein Feld „${key}“. Felder: ${type.fields.map((f) => fieldName(type, f)).join(', ')}`)
    out[field.id] = raw
  }
  return out
}

async function sourceArg(deps: ItemToolDeps, v: unknown): Promise<SourceRef | undefined> {
  if (v == null) return undefined
  if (typeof v !== 'object' || Array.isArray(v)) throw new ToolError('source muss ein Objekt sein: { mail_id } oder { conversation_id, message_id } oder { event_id }')
  const o = v as Record<string, unknown>
  const toolDeps: ToolDeps = { accounts: deps.accounts, saveFile: () => Promise.reject(new Error('nicht verfügbar')) }
  const mailId = str(o.mail_id) ?? str(o.message_id && !o.conversation_id ? o.message_id : undefined)
  if (mailId) {
    const { a, value: m } = await findMail(toolDeps, o.account, (x) => x.mail(mailId))
    return { kind: 'mail', accountId: a.id, mailbox: a.info().upn, id: m.id, conversationId: m.conversationId, subject: m.subject, from: m.from?.name || m.from?.address, at: m.received }
  }
  const conv = str(o.conversation_id)
  if (conv) {
    const a = accountFor(toolDeps, conv, o.account)
    // Kanäle können auch unter den Chats stehen: zuerst in den Teams suchen
    const team = a.teams().find((t) => t.channels.some((c) => c.id === conv))
    const channel = team?.channels.find((c) => c.id === conv)
    const chat = channel ? undefined : a.chats().find((c) => c.id === conv)
    const ref: SourceRef = { kind: 'chat', accountId: a.id, mailbox: a.info().upn, conversationId: conv, title: chat?.title ?? (channel ? `${team!.displayName} › ${channel.displayName}` : undefined), channel: !!channel || undefined, teamId: team?.id }
    const messageId = str(o.message_id)
    // Antwort im Kanal: der Beitrag, wie get_messages ihn als thread_id nimmt
    const threadId = channel ? str(o.thread_id) : undefined
    if (threadId && threadId !== messageId) ref.threadId = threadId
    if (messageId) {
      ref.messageId = messageId
      try {
        const page = await a.messages(threadId ? `${conv};messageid=${threadId}` : conv, 50)
        const m = page.items.find((x) => x.id === messageId)
        if (m) Object.assign(ref, { from: m.fromName, text: m.text.slice(0, 280), at: m.time }, channel && !ref.threadId && m.parentId && m.parentId !== m.id ? { threadId: m.parentId } : {})
      } catch {
        // Ohne Text geht es auch
      }
    }
    return ref
  }
  const eventId = str(o.event_id)
  if (eventId) {
    const now = deps.now?.() ?? Date.now()
    for (const a of deps.accounts()) {
      if (str(o.account) && ![a.id, a.info().upn?.toLowerCase()].includes(String(o.account).toLowerCase())) continue
      try {
        const ev = (await a.calendar(now - 90 * 86_400_000, now + 180 * 86_400_000)).find((e) => e.id === eventId)
        if (ev) return { kind: 'event', accountId: a.id, mailbox: a.info().upn, id: ev.id, subject: ev.subject, at: ev.start }
      } catch {
        // nächstes Konto
      }
    }
    throw new ToolError(`Termin ${eventId} nicht gefunden (gesucht 90 Tage zurück und 180 Tage voraus)`)
  }
  throw new ToolError('source braucht mail_id, conversation_id oder event_id')
}

const STATUS_ARG: Record<string, StatusGroup[]> = { open: ['todo', 'active'], todo: ['todo'], active: ['active'], done: ['done'], all: [] }

function fieldNewArg(raw: unknown): NewField {
  if (!raw || typeof raw !== 'object') throw new ToolError('Ein Feld braucht mindestens name und kind')
  const o = raw as Record<string, unknown>
  const kind = str(o.kind) as FieldKind | undefined
  if (!kind || !FIELD_KINDS.includes(kind)) throw new ToolError(`kind: erlaubt sind ${FIELD_KINDS.join(', ')}`)
  const options = Array.isArray(o.options) ? o.options.map((x) => (typeof x === 'string' ? { name: x } : { name: String((x as Record<string, unknown>).name ?? ''), group: (x as Record<string, unknown>).group as StatusGroup | undefined })) : undefined
  return { name: String(o.name ?? ''), kind, options, multiple: o.multiple === true, target: str(o.target), inverseName: str(o.inverse_name), description: str(o.description) }
}

// status geht einmal je Datenbank (ops.ts prüft das)
const FIELD_KINDS: FieldKind[] = [...USER_FIELD_KINDS, 'status']

const FIELD_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    kind: { type: 'string', enum: FIELD_KINDS, description: 'status: höchstens einer je Datenbank, macht Einträge erledigbar' },
    options: {
      type: 'array',
      items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { name: { type: 'string' }, group: { type: 'string', enum: ['todo', 'active', 'done'] } }, required: ['name', 'group'], additionalProperties: false }] },
      description: 'select: Namen der Optionen. status: {name, group} mit group todo, active oder done; ohne Angabe Offen, In Arbeit, Erledigt'
    },
    multiple: { type: 'boolean', description: 'select, relation, email, phone, url, text: mehrere Werte' },
    target: { type: 'string', description: 'Nur relation: Ziel-Datenbank (Name oder id)' },
    inverse_name: { type: 'string', description: 'Nur relation: Gegenseite im Ziel mit diesem Namen anlegen (zeigt die verknüpften Einträge)' },
    description: { type: 'string' }
  },
  required: ['name', 'kind'],
  additionalProperties: false
}

// ---------- Werkzeuge ----------

export function createItemTools(deps: ItemToolDeps): ToolDef[] {
  const now = () => deps.now?.() ?? Date.now()
  const src = () => itemSource(deps.items.liveTypes(), deps.items.liveItems())

  return [
    {
      name: 'list_databases',
      title: 'Datenbanken',
      description:
        'Listet Plenums eigene Datenbanken: Aufgaben, Projekte, Personen, Firmen (fest eingebaut) und die vom Nutzer angelegten, mit Feldern, Feldarten, Optionen und Zahl der Einträge. Zuerst aufrufen, um Feldnamen und Status-Optionen zu kennen. Ein Projekt hat einen Kunden (Firma), beteiligte Firmen (Partner, Dienstleister des Kunden) und beteiligte Personen; eine Person gehört zu einer Firma, ihre Position steht bei der Person.',
      inputSchema: schema({}),
      run: async () => ({
        databases: deps.items.liveTypes().map((type) => ({
          id: type.id,
          name: typeName(type),
          singular: typeSingular(type),
          role: type.system,
          entries: deps.items.liveItems().filter((x) => x.type === type.id).length,
          fields: type.fields.map((f) => ({
            id: f.id,
            name: fieldName(type, f),
            kind: f.kind,
            core: f.core || undefined,
            multiple: f.multiple || undefined,
            target: f.target ? typeName(deps.items.type(f.target)) : undefined,
            other_side_of: f.mirror ? fieldName(deps.items.type(f.target!), deps.items.type(f.target!)?.fields.find((x) => x.id === f.mirror) ?? f) : undefined,
            computed: f.computed?.fn,
            options: f.options?.map((o) => (f.kind === 'status' ? { name: optionName(type, f, o), group: o.group } : optionName(type, f, o)))
          }))
        })),
        notes: [
          'Status-Gruppen: todo (offen), active (in Arbeit), done (erledigt oder verworfen). Neue Einträge beginnen mit der ersten todo-Option.',
          'Werte frei schreiben: Datum als 2026-12-24, 24.12., heute, morgen oder Freitag; Status als Name oder Gruppe; Relationen als id oder Titel, Personen auch als Mailadresse (unbekannte werden angelegt).',
          'Gegenseiten (other_side_of) speichern nichts selbst: Setzen schreibt auf der anderen Seite.'
        ]
      })
    },
    {
      name: 'search_items',
      title: 'Einträge suchen',
      description:
        'Sucht Einträge in Plenums eigenen Datenbanken (Aufgaben, Projekte, Personen, Firmen, eigene). Ohne database über alle. status: open (Standard, offen und in Arbeit), todo, active, done, all. where filtert nach Feldern ({ "Projekt": "Website", "Zuständig": "Anna" }). mine: nur Aufgaben ohne Zuständige oder dem Nutzer zugewiesen.',
      inputSchema: schema({
        database: { type: 'string', description: 'Name oder id aus list_databases' },
        query: { type: 'string', description: 'Wörter in Titel, Text und Werten' },
        status: { type: 'string', enum: Object.keys(STATUS_ARG) },
        where: { type: 'object', description: 'Feldname → Wert oder Liste von Werten. null oder "" sucht leere.', additionalProperties: true },
        mine: { type: 'boolean' },
        due_before: { type: 'string', description: 'Fällig bis einschließlich (Datum oder Wort wie heute, Freitag)' },
        due_after: { type: 'string' },
        sort: { type: 'string', description: 'due, priority, title, created, updated oder ein Feldname. Standard: zuletzt geändert' },
        desc: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Standard 30' }
      }),
      run: async (args) =>
        wrap(() => {
          const s = src()
          const type = args.database != null ? typeArg(deps, args.database) : undefined
          const statusKey = str(args.status) ?? 'open'
          if (!(statusKey in STATUS_ARG)) throw new ToolError(`status: erlaubt sind ${Object.keys(STATUS_ARG).join(', ')}`)
          const filter: ItemFilter = { type: type?.id, text: str(args.query), groups: STATUS_ARG[statusKey], fields: {} }
          if (args.where != null) {
            if (!type) throw new ToolError('where geht nur zusammen mit database')
            if (typeof args.where !== 'object' || Array.isArray(args.where)) throw new ToolError('where muss ein Objekt sein')
            for (const [key, raw] of Object.entries(args.where as Record<string, unknown>)) {
              const field = findField(type, key)
              if (!field) throw new ToolError(`${typeName(type)} hat kein Feld „${key}“`)
              const values = (Array.isArray(raw) ? raw : [raw]).map((x) => (x == null || x === '' ? '' : x))
              filter.fields![field.id] = values.map((x) => {
                // Ein leeres Häkchen ist ein nicht gesetztes
                if (x === '') return field.kind === 'checkbox' ? 'false' : ''
                if (field.kind === 'status') return findStatus(type, field, String(x))?.id ?? `?${String(x)}`
                if (field.kind === 'select') return findOption(type, field, String(x))?.id ?? `?${String(x)}`
                const resolve = () => coerceValue({ types: deps.items.liveTypes(), items: deps.items.liveItems(), now: now() }, type, field, x)
                if (field.kind === 'relation') return asList(resolve() ?? undefined)[0] ?? ''
                // Zahlen, Häkchen und Daten so, wie sie gespeichert sind (matches vergleicht als Text)
                if (field.kind === 'number' || field.kind === 'checkbox' || field.kind === 'date') return String(resolve() ?? '')
                return String(x)
              })
            }
          }
          if (args.due_before) filter.dueBefore = parseDay(String(args.due_before), now()) ?? (() => { throw new ToolError(`due_before: „${String(args.due_before)}“ ist kein Datum`) })()
          if (args.due_after) filter.dueAfter = parseDay(String(args.due_after), now()) ?? (() => { throw new ToolError(`due_after: „${String(args.due_after)}“ ist kein Datum`) })()
          let list = deps.items.liveItems().filter((x) => matches(s, x, filter))
          if (args.mine === true) {
            const me = myPersonIds(s, deps.myEmails())
            list = list.filter((x) => x.type === TASK && (asList(x.values[F.assignee]).length === 0 || asList(x.values[F.assignee]).some((id) => me.includes(id))))
          }
          const sortKey = str(args.sort)
          const key = !sortKey || sortKey === 'updated' ? 'updated' : sortKey === 'created' || sortKey === 'title' ? sortKey : sortKey === 'due' ? F.due : sortKey === 'priority' ? F.priority : type ? (findField(type, sortKey)?.id ?? sortKey) : sortKey
          list = sortItems(s, list, { key, desc: args.desc === true || (key === 'updated' && args.desc !== false) || (key === 'created' && args.desc !== false) })
          const limit = Math.min(200, Math.max(1, Number(args.limit) || 30))
          return { total: list.length, items: list.slice(0, limit).map((x) => itemSummary(deps, x)), more: list.length > limit || undefined }
        })
    },
    {
      name: 'get_item',
      title: 'Eintrag lesen',
      description: 'Liest einen Eintrag mit Text, allen Feldern (Relationen mit id und Titel, Quellen mit Mail- oder Chat-IDs für get_mail und get_messages) und den letzten Änderungen mit Herkunft.',
      inputSchema: schema({ id: { type: 'string', description: 'id oder plenum://item/<id>' } }, ['id']),
      run: async (args) => itemFull(deps, itemArg(deps, args.id, true))
    },
    {
      name: 'create_item',
      title: 'Eintrag anlegen',
      writes: true,
      local: true,
      description:
        'Legt einen Eintrag in Plenum an, etwa eine Aufgabe, ein Projekt, eine Person, eine Firma oder einen Eintrag einer eigenen Datenbank. Bleibt lokal in Plenum. Eine neue Person ohne Firma bekommt die Firma, zu deren Webseite oder Personen ihre Maildomain passt. source verknüpft die Mail, Chat-Nachricht oder den Termin, aus dem die Aufgabe kommt (der Nutzer springt von der Aufgabe dorthin). Personen in Feldern als Name oder Mailadresse; unbekannte Mailadressen werden als Person angelegt.',
      inputSchema: schema(
        {
          database: { type: 'string', description: 'Aufgaben, Projekte, Personen, Firmen oder eine eigene Datenbank' },
          title: { type: 'string', description: 'Titel (bei Personen der Name)' },
          body: { type: 'string', description: 'Beschreibung als Markdown' },
          values: { type: 'object', description: 'Feldname → Wert, z. B. { "Fällig": "Freitag", "Priorität": "Hoch", "Projekt": "Website", "Zuständig": "anna@example.com" }', additionalProperties: true },
          source: {
            type: 'object',
            description: 'Herkunft: { "mail_id": "…" } oder { "conversation_id": "…", "message_id": "…" } (bei einer Antwort im Kanal dazu thread_id wie bei get_messages) oder { "event_id": "…" }, dazu optional account',
            properties: { mail_id: { type: 'string' }, conversation_id: { type: 'string' }, message_id: { type: 'string' }, thread_id: { type: 'string' }, event_id: { type: 'string' }, account: { type: 'string' } },
            additionalProperties: false
          }
        },
        ['database', 'title']
      ),
      run: async (args, ctx) => {
        const type = typeArg(deps, args.database)
        const values = valuesArg(type, args.values)
        const source = await sourceArg(deps, args.source)
        if (source) {
          const sf = type.fields.find((f) => f.kind === 'source')
          if (!sf) throw new ToolError(`${typeName(type)} hat kein Feld für eine Quelle. Mit update_database ein Feld der Art source anlegen.`)
          values[sf.id] = [...asSources(values[sf.id] as Value), source]
        }
        const item = wrap(() => deps.items.create({ type: type.id, title: String(args.title ?? ''), body: typeof args.body === 'string' ? args.body : undefined, values: values as Record<string, Value> }, callOrigin(ctx), { createPeople: true }))
        return { created: itemSummary(deps, item) }
      }
    },
    {
      name: 'update_item',
      title: 'Eintrag ändern',
      writes: true,
      local: true,
      description:
        'Ändert einen Eintrag: Titel, Text (body ersetzt, append_body hängt einen Absatz an), Felder in values (null leert ein Feld). Zum Abhaken einer Aufgabe values { "Status": "done" }. add_source verknüpft eine weitere Mail oder Nachricht.',
      inputSchema: schema(
        {
          id: { type: 'string' },
          title: { type: 'string' },
          body: { type: 'string' },
          append_body: { type: 'string', description: 'Markdown, das unten angehängt wird (Notiz, Gesprächsergebnis)' },
          values: { type: 'object', additionalProperties: true },
          add_source: { type: 'object', properties: { mail_id: { type: 'string' }, conversation_id: { type: 'string' }, message_id: { type: 'string' }, thread_id: { type: 'string' }, event_id: { type: 'string' }, account: { type: 'string' } }, additionalProperties: false }
        },
        ['id']
      ),
      run: async (args, ctx) => {
        itemArg(deps, args.id)
        // Erst die Quelle nachschlagen (wartet auf Microsoft), dann den aktuellen Stand lesen und ohne Pause
        // schreiben: Zwei gleichzeitige Ergänzungen überschreiben sich so nicht
        const source = await sourceArg(deps, args.add_source)
        const item = itemArg(deps, args.id)
        const type = deps.items.type(item.type)!
        const values = valuesArg(type, args.values)
        if (source) {
          const sf = type.fields.find((f) => f.kind === 'source')
          if (!sf) throw new ToolError(`${typeName(type)} hat kein Feld für eine Quelle`)
          values[sf.id] = [...asSources(item.values[sf.id]), source]
        }
        let body = typeof args.body === 'string' ? args.body : undefined
        if (typeof args.append_body === 'string' && args.append_body.trim()) body = [(body ?? item.body).trimEnd(), args.append_body.trim()].filter(Boolean).join('\n\n')
        const next = wrap(() => deps.items.update(item.id, { title: typeof args.title === 'string' ? args.title : undefined, body, values: values as Record<string, Value | null> }, callOrigin(ctx), { createPeople: true }))
        return { updated: itemSummary(deps, next) }
      }
    },
    {
      name: 'delete_item',
      title: 'Eintrag löschen',
      writes: true,
      local: true,
      description: 'Legt einen Eintrag in den Papierkorb. restore_item holt ihn zurück, Verweise anderer Einträge bleiben erhalten.',
      inputSchema: schema({ id: { type: 'string' } }, ['id']),
      run: async (args, ctx) => {
        const item = itemArg(deps, args.id)
        wrap(() => deps.items.remove(item.id, callOrigin(ctx)))
        return { deleted: { id: item.id, title: item.title }, note: 'Mit restore_item wiederherstellbar.' }
      }
    },
    {
      name: 'restore_item',
      title: 'Eintrag wiederherstellen',
      writes: true,
      local: true,
      description: 'Holt einen gelöschten Eintrag aus dem Papierkorb zurück.',
      inputSchema: schema({ id: { type: 'string' } }, ['id']),
      run: async (args, ctx) => {
        const item = itemArg(deps, args.id, true)
        const next = wrap(() => deps.items.restore(item.id, callOrigin(ctx)))
        return { restored: itemSummary(deps, next) }
      }
    },
    {
      name: 'create_database',
      title: 'Datenbank anlegen',
      writes: true,
      local: true,
      description:
        'Legt eine eigene Datenbank in Plenum an, etwa Angebote, Verträge oder Bücher, mit Feldern. Firmen gibt es schon eingebaut. Relationen können auf Aufgaben, Projekte, Personen, Firmen oder andere Datenbanken zeigen, mit inverse_name auch mit Gegenseite. Ein Status-Feld (höchstens eins) macht Einträge erledigbar.',
      inputSchema: schema(
        {
          name: { type: 'string', description: 'Mehrzahl, Name der Datenbank (Angebote)' },
          singular: { type: 'string', description: 'Ein Eintrag (Angebot)' },
          fields: { type: 'array', items: FIELD_SCHEMA }
        },
        ['name']
      ),
      run: async (args, ctx) => {
        const fields = Array.isArray(args.fields) ? args.fields.map(fieldNewArg) : []
        const [type] = wrap(() => deps.items.typeOp({ op: 'createType', type: { name: String(args.name ?? ''), singular: str(args.singular), fields } }, callOrigin(ctx)))
        return { created: { id: type.id, name: typeName(type), fields: type.fields.map((f) => fieldName(type, f)) } }
      }
    },
    {
      name: 'update_database',
      title: 'Datenbank ändern',
      writes: true,
      local: true,
      description:
        'Ändert eine Datenbank, auch Aufgaben, Projekte, Personen und Firmen: umbenennen (nur eigene), Felder anlegen, umbenennen oder löschen (Kernfelder bleiben), Optionen ergänzen, umbenennen oder entfernen. Status-Optionen brauchen eine Gruppe (todo, active, done).',
      inputSchema: schema(
        {
          database: { type: 'string' },
          name: { type: 'string' },
          singular: { type: 'string' },
          add_fields: { type: 'array', items: FIELD_SCHEMA },
          update_fields: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                field: { type: 'string', description: 'Name oder id des Feldes' },
                name: { type: 'string' },
                add_options: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, group: { type: 'string', enum: STATUS_GROUPS } }, required: ['name'] } },
                rename_options: { type: 'object', additionalProperties: { type: 'string' }, description: 'alter Name → neuer Name' },
                remove_options: { type: 'array', items: { type: 'string' }, description: 'Einträge mit dieser Option bekommen die erste derselben Gruppe (Status) oder keinen Wert' }
              },
              required: ['field'],
              additionalProperties: false
            }
          },
          remove_fields: { type: 'array', items: { type: 'string' } }
        },
        ['database']
      ),
      run: async (args, ctx) => {
        const by = callOrigin(ctx)
        const type = typeArg(deps, args.database)
        // Alles in einem Schritt: Scheitert ein Teil, ändert sich nichts
        wrap(() => deps.items.typeBatch(by, (apply, view) => {
          if (args.name !== undefined || args.singular !== undefined) apply({ op: 'updateType', id: type.id, name: str(args.name), singular: str(args.singular) })
          for (const f of Array.isArray(args.add_fields) ? args.add_fields : []) apply({ op: 'addField', type: type.id, field: fieldNewArg(f) })
          for (const raw of Array.isArray(args.update_fields) ? (args.update_fields as Record<string, unknown>[]) : []) {
            const current = view.type(type.id)!
            const field = findField(current, String(raw.field ?? ''))
            if (!field) throw new ToolError(`${typeName(current)} hat kein Feld „${String(raw.field)}“`)
            const rename = (raw.rename_options ?? {}) as Record<string, string>
            const remove = new Set((Array.isArray(raw.remove_options) ? raw.remove_options : []).map((x) => findOption(current, field, String(x))?.id ?? `?${String(x)}`))
            for (const r of remove) if (r.startsWith('?')) throw new ToolError(`Option „${r.slice(1)}“ gibt es nicht`)
            let options: NewField['options']
            if (raw.add_options || raw.rename_options || raw.remove_options) {
              const renamed = new Map<string, string>()
              for (const [from, to] of Object.entries(rename)) {
                const o = findOption(current, field, from)
                if (!o) throw new ToolError(`Option „${from}“ gibt es nicht`)
                renamed.set(o.id, String(to))
              }
              options = (field.options ?? []).filter((o) => !remove.has(o.id)).map((o) => ({ id: o.id, name: renamed.get(o.id) ?? optionName(current, field, o), group: o.group }))
              for (const add of Array.isArray(raw.add_options) ? (raw.add_options as Record<string, unknown>[]) : []) options.push({ name: String(add.name ?? ''), group: add.group as StatusGroup | undefined })
            }
            apply({ op: 'updateField', type: type.id, field: field.id, patch: { name: str(raw.name), options } })
          }
          for (const name of Array.isArray(args.remove_fields) ? args.remove_fields : []) {
            const current = view.type(type.id)!
            const field = findField(current, String(name))
            if (!field) throw new ToolError(`${typeName(current)} hat kein Feld „${String(name)}“`)
            apply({ op: 'removeField', type: type.id, field: field.id })
          }
        }))
        const after = deps.items.type(type.id)!
        return {
          updated: {
            id: after.id,
            name: typeName(after),
            fields: after.fields.map((f) => ({ name: fieldName(after, f), kind: f.kind, options: f.options?.map((o) => (f.kind === 'status' ? `${optionName(after, f, o)} (${groupName(o.group ?? 'todo')})` : optionName(after, f, o))) }))
          }
        }
      }
    },
    {
      name: 'get_changes',
      title: 'Änderungen',
      description:
        'Zeigt, was sich in Plenums eigenen Daten geändert hat, mit Herkunft (Du = der Nutzer von Hand, Agent in Plenum, Claude Code …) und den geänderten Feldern. since: cursor aus dem letzten Aufruf oder ein Datum. Gut zum Weitermachen in einer neuen Sitzung.',
      inputSchema: schema({
        since: { type: 'string', description: 'cursor (Zahl) oder Datum/Zeit (ISO 8601, heute, gestern)' },
        database: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Standard 50' }
      }),
      run: async (args) => {
        const raw = str(args.since)
        const limit = Math.min(200, Math.max(1, Number(args.limit) || 50))
        const type = args.database != null ? typeArg(deps, args.database) : undefined
        let cursor = 0
        let fromTime: number | undefined
        if (raw && /^\d+$/.test(raw)) cursor = Number(raw)
        else if (raw) {
          const day = parseDay(raw, now())
          const t = day ? new Date(`${day}T00:00:00`).getTime() : Date.parse(raw)
          if (!Number.isFinite(t)) throw new ToolError(`since: „${raw}“ ist weder cursor noch Datum`)
          fromTime = t
        }
        // Erst alles ab dem Cursor lesen, dann nach Zeit und Datenbank filtern
        const { changes, seq } = deps.items.changes(cursor, 100_000)
        const typeOf = (c: Change) => (c.op.startsWith('type.') ? c.id : deps.items.item(c.id)?.type)
        const picked = changes.filter((c) => (fromTime == null || c.at >= fromTime) && (!type || typeOf(c) === type.id))
        const page = picked.slice(0, limit)
        return {
          changes: page.map((c) => changeOut(deps, c)),
          next_cursor: page.length < picked.length ? page[page.length - 1].seq : seq,
          more: page.length < picked.length || undefined
        }
      }
    }
  ]
}

// Zusatz zu den Anweisungen des Servers, solange die Werkzeuge an sind
export const ITEM_INSTRUCTIONS = [
  'Dazu Plenums eigene Daten: Aufgaben, Projekte, Personen, Firmen und eigene Datenbanken (list_databases, search_items, get_item, get_changes). Anlegen und ändern geht mit create_item, update_item, delete_item, restore_item, create_database und update_database; das bleibt lokal in Plenum und trägt den Agenten als Herkunft.',
  'Eine Aufgabe aus einer Mail oder Nachricht bekommt source mit mail_id oder conversation_id und message_id, damit der Nutzer zurückspringen kann. Links auf Einträge: plenum://item/<id>.'
].join(' ')
