import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setLocale } from '../src/shared/i18n/index.ts'
import { asList, asSources, type Item } from '../src/shared/items/model.ts'
import { F, PERSON, TASK } from '../src/shared/items/system.ts'
import { PLENUM_AGENT } from '../src/shared/items/origin.ts'
import { agentLink, parseAgentLink, plenumAllowedTools, toolNeedsPermission } from '../src/shared/agent.ts'
import { FileItemsStore } from '../src/main/items/store.ts'
import { ItemService } from '../src/main/items/service.ts'
import { createItemTools, callOrigin, ITEM_TOOL_NAMES } from '../src/main/items/tools.ts'
import { PersonContacts, lastContactOf } from '../src/main/items/contacts.ts'
import { McpProtocol, type CallContext } from '../src/main/mcp/protocol.ts'
import { McpServer, clientName } from '../src/main/mcp/server.ts'
import type { McpAccount, McpMail } from '../src/main/mcp/tools.ts'
import type { CalendarEvent, ChatSummary, MailSummary, Person } from '../src/shared/types.ts'

process.env.TZ = 'Europe/Berlin'
setLocale('de')

// Mittwoch, 9. Dezember 2026, 10 Uhr
const NOW = new Date(2026, 11, 9, 10, 0).getTime()
const H = 3_600_000
const DAY = 24 * H

const MAIL: McpMail = {
  id: 'mail-1',
  accountId: 'a1',
  conversationId: 'conv-mail-1',
  subject: 'Angebot bis Freitag',
  from: { name: 'Anna Berg', address: 'anna@example.com' },
  to: [{ name: 'Ich', address: 'me@example.org' }],
  cc: [],
  replyTo: [],
  preview: 'Kannst du bis Freitag …',
  received: NOW - 2 * H,
  isRead: true,
  isDraft: false,
  hasAttachments: false,
  importance: 'normal',
  flagged: false,
  text: 'Kannst du bis Freitag das Angebot schicken?',
  attachments: []
}

const CHATS: ChatSummary[] = [
  { id: '19:anna-me', kind: 'oneOnOne', title: 'Anna Berg', members: ['8:orgid:me', '8:orgid:anna'], lastActivity: NOW - 5 * H, unread: false, lastMessage: { id: 'c1', from: '8:orgid:anna', fromName: 'Anna Berg', text: 'Danke!', time: NOW - 5 * H, isMine: false } },
  { id: '19:group', kind: 'group', title: 'Projektgruppe', members: ['8:orgid:me', '8:orgid:anna', '8:orgid:bernd'], lastActivity: NOW - 1 * H, unread: false },
  // Kanäle stehen auch unter den Chats
  { id: '19:general@thread.tacv2', kind: 'channel', title: 'Allgemein', members: [], lastActivity: NOW - 1 * H, unread: false }
]

const EVENTS: CalendarEvent[] = [
  { id: 'ev-past', subject: 'Abstimmung Angebot', start: NOW - 3 * DAY, end: NOW - 3 * DAY + H, isAllDay: false, isOnlineMeeting: true, attendees: [{ email: 'anna@example.com', type: 'required', response: 'accepted' }] },
  { id: 'ev-next', subject: 'Workshop', start: NOW + 2 * DAY, end: NOW + 2 * DAY + H, isAllDay: false, isOnlineMeeting: true, organizerEmail: 'anna@example.com' }
]

function fakeAccount(): McpAccount {
  const people: Person[] = [{ mri: '8:orgid:anna', displayName: 'Anna Berg', email: 'anna@example.com' }]
  const a = {
    id: 'a1',
    info: () => ({ id: 'a1', upn: 'me@example.org', displayName: 'Ich', status: 'ready' }),
    chats: () => CHATS,
    teams: () => [{ id: 'team1', displayName: 'Relaunch', unread: false, channels: [{ id: '19:general@thread.tacv2', teamId: 'team1', displayName: 'Allgemein', isGeneral: true, unread: false }] }],
    name: (mri: string) => people.find((p) => p.mri === mri)?.displayName,
    messages: async (conv: string) => conv === '19:general@thread.tacv2;messageid=t1' ? { items: [{ id: 'r7', conversationId: '19:general@thread.tacv2', type: 'Text', kind: 'text', from: '8:orgid:anna', fromName: 'Anna Berg', isMine: false, time: NOW - H, html: '', text: 'Hosting klären wir Donnerstag', reactions: [], attachments: [], parentId: 't1' }] } : ({ items: [{ id: 'c1', conversationId: '19:anna-me', type: 'Text', kind: 'text', from: '8:orgid:anna', fromName: 'Anna Berg', isMine: false, time: NOW - 5 * H, html: '', text: 'Bitte die Folien bis Montag', reactions: [], attachments: [] }] }),
    calendar: async () => EVENTS,
    hasMail: () => true,
    mail: async (id: string) => {
      if (id !== MAIL.id) throw Object.assign(new Error('nicht gefunden'), { status: 404 })
      return MAIL
    },
    mailQuery: async (q: { search?: string }) => ({ items: q.search === 'participants:anna@example.com' ? [MAIL as MailSummary] : [] }),
    findPerson: (email: string) => people.find((p) => p.email === email)
  }
  return a as unknown as McpAccount
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'plenum-item-tools-'))
  const items = new ItemService({ backend: new FileItemsStore(dir), now: () => NOW, snapshotDelay: 10_000 })
  const account = fakeAccount()
  let contacts: PersonContacts | undefined
  const tools = createItemTools({ items, accounts: () => [account], myEmails: () => ['me@example.org'], lastContact: (id) => contacts?.get(id), now: () => NOW })
  contacts = new PersonContacts({ accounts: () => [account], now: () => NOW })
  const call = async (name: string, args: Record<string, unknown> = {}, ctx: CallContext = { inApp: true }) => {
    const tool = tools.find((t) => t.name === name)
    if (!tool) throw new Error(`kein Werkzeug ${name}`)
    return (await tool.run(args, ctx)) as any
  }
  return { dir, items, tools, call, contacts, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('Werkzeuge: Namen, lokale Schreibwerkzeuge und Freigaben im Agenten', () => {
  const { tools, cleanup } = setup()
  assert.deepEqual(tools.map((t) => t.name), [...ITEM_TOOL_NAMES])
  const writes = tools.filter((t) => t.writes).map((t) => t.name)
  assert.deepEqual(writes, ['create_item', 'update_item', 'delete_item', 'restore_item', 'create_database', 'update_database'])
  assert.ok(tools.filter((t) => t.writes).every((t) => t.local))
  // Lesen läuft ohne Rückfrage, Schreiben nicht: auto prüft der Klassifikator, ask fragt
  const allowed = plenumAllowedTools(tools.map((t) => t.name))
  assert.ok(allowed.includes('mcp__plenum__search_items'))
  assert.ok(!allowed.includes('mcp__plenum__create_item'))
  assert.equal(toolNeedsPermission('mcp__plenum__get_item'), false)
  assert.equal(toolNeedsPermission('mcp__plenum__update_item'), true)
  // Links auf Einträge
  assert.deepEqual(parseAgentLink('plenum://item/task_abc'), { kind: 'item', id: 'task_abc' })
  assert.equal(agentLink({ kind: 'item', id: 'a b' }), 'plenum://item/a%20b')
  assert.deepEqual(parseAgentLink('plenum://mail/me%40example.org/m1'), { kind: 'mail', account: 'me@example.org', id: 'm1' })
  cleanup()
})

test('Herkunft: Agent in der App, MCP-Client mit Namen, Client ohne Namen', () => {
  assert.equal(callOrigin({ inApp: true }), PLENUM_AGENT)
  assert.equal(callOrigin({ client: 'claude-code' }), 'agent:claude-code')
  assert.equal(callOrigin({}), 'agent:mcp')
  assert.equal(clientName({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'Codex CLI' } } }), 'Codex CLI')
  assert.equal(clientName([{ jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { clientInfo: { name: 'cursor' } } }]), 'cursor')
  assert.equal(clientName({ jsonrpc: '2.0', id: 1, method: 'ping' }), undefined)
})

test('create_item: Aufgabe aus einer Mail mit Quelle, Feldern per Name und neuer Person', async () => {
  const { call, items, cleanup } = setup()
  const r = await call('create_item', {
    database: 'Aufgaben',
    title: 'Angebot schicken',
    values: { Fällig: 'Freitag', Priorität: 'hoch', 'Wartet auf': 'Anna Berg <anna@example.com>' },
    source: { mail_id: 'mail-1' }
  })
  assert.equal(r.created.title, 'Angebot schicken')
  assert.equal(r.created.status, 'Offen')
  assert.equal(r.created.values['Fällig'], '2026-12-11')
  assert.equal(r.created.values['Priorität'], 'Hoch')
  assert.equal(r.created.link, `plenum://item/${r.created.id}`)
  const task = items.item(r.created.id)!
  assert.equal(task.createdBy, PLENUM_AGENT)
  const [src] = asSources(task.values[F.source])
  assert.equal(src.kind, 'mail')
  assert.equal(src.kind === 'mail' && src.subject, 'Angebot bis Freitag')
  // Die unbekannte Adresse wurde zur Person, im selben Schritt
  const anna = items.liveItems().find((x) => x.type === PERSON)!
  assert.equal(anna.title, 'Anna Berg')
  assert.deepEqual(asList(task.values[F.waitingFor]), [anna.id])
  assert.equal(anna.createdBy, PLENUM_AGENT)

  const full = await call('get_item', { id: `plenum://item/${task.id}` })
  assert.deepEqual(full.values['Wartet auf'], [{ id: anna.id, title: 'Anna Berg' }])
  assert.equal(full.values.Quelle[0].message_id, 'mail-1')
  assert.match(full.values.Quelle[0].link, /^plenum:\/\/mail\/me%40example\.org\/mail-1$/)
  assert.equal(full.created.by, 'Agent in Plenum')
  assert.equal(full.history[0].action, 'angelegt')

  // Unbekannte Felder und Datenbanken nennen, was es gibt
  await assert.rejects(call('create_item', { database: 'Aufgaben', title: 'x', values: { Farbe: 'rot' } }), /kein Feld „Farbe“.*Status/)
  await assert.rejects(call('create_item', { database: 'Bücher', title: 'x' }), /Vorhanden: Aufgaben, Projekte, Personen/)
  await assert.rejects(call('create_item', { database: 'Aufgaben', title: 'x', values: { Fällig: 'irgendwann' } }), /Fällig/)
  cleanup()
})

test('create_item: Quelle aus einer Chat-Nachricht', async () => {
  const { call, items, cleanup } = setup()
  const r = await call('create_item', { database: 'task', title: 'Folien', source: { conversation_id: '19:anna-me', message_id: 'c1' } })
  const [src] = asSources(items.item(r.created.id)!.values[F.source])
  assert.equal(src.kind, 'chat')
  assert.ok(src.kind === 'chat')
  assert.equal(src.title, 'Anna Berg')
  assert.equal(src.text, 'Bitte die Folien bis Montag')
  assert.equal(src.from, 'Anna Berg')
  // Antwort im Kanal mit thread_id wie bei get_messages: Der Beitrag bleibt für den Sprung zurück
  const reply = await call('create_item', { database: 'task', title: 'Hosting', source: { conversation_id: '19:general@thread.tacv2', message_id: 'r7', thread_id: 't1' } })
  const [ch] = asSources(items.item(reply.created.id)!.values[F.source])
  assert.ok(ch.kind === 'chat')
  assert.equal(ch.threadId, 't1')
  assert.equal(ch.channel, true)
  assert.equal(ch.text, 'Hosting klären wir Donnerstag')
  assert.equal((await call('get_item', { id: reply.created.id })).values.Quelle[0].thread_id, 't1')
  cleanup()
})

test('search_items und update_item: Status, Felder, meine Aufgaben, Abhaken, Notiz anhängen', async () => {
  const { call, items, cleanup } = setup()
  const me = items.create({ type: PERSON, title: 'Ich', values: { [F.emails]: ['me@example.org'] } }, 'user')
  const other = items.create({ type: PERSON, title: 'Bernd Klein', values: { [F.emails]: ['bernd@example.com'] } }, 'user')
  const project = (await call('create_item', { database: 'Projekte', title: 'Website' })).created
  const a = (await call('create_item', { database: 'Aufgaben', title: 'Texte schreiben', values: { Projekt: 'Website', Zuständig: me.id, Fällig: 'heute' } })).created
  const b = (await call('create_item', { database: 'Aufgaben', title: 'Bilder aussuchen', values: { Projekt: project.id, Zuständig: 'Bernd' } })).created
  await call('create_item', { database: 'Aufgaben', title: 'Offene Frage klären' })

  const open = await call('search_items', { database: 'Aufgaben' })
  assert.equal(open.total, 3)
  const byProject = await call('search_items', { database: 'Aufgaben', where: { Projekt: 'Website' }, sort: 'title' })
  assert.deepEqual(byProject.items.map((x: { title: string }) => x.title), ['Bilder aussuchen', 'Texte schreiben'])
  const mine = await call('search_items', { database: 'Aufgaben', mine: true, sort: 'title' })
  assert.deepEqual(mine.items.map((x: { title: string }) => x.title), ['Offene Frage klären', 'Texte schreiben'])
  const due = await call('search_items', { due_before: 'heute' })
  assert.deepEqual(due.items.map((x: { title: string }) => x.title), ['Texte schreiben'])
  assert.equal((await call('search_items', { query: 'bilder' })).items[0].id, b.id)
  assert.deepEqual(asList(items.item(b.id)!.values[F.assignee]), [other.id])

  const done = await call('update_item', { id: a.id, values: { Status: 'erledigt' }, append_body: 'Mit Anna abgestimmt.' }, { client: 'claude-code' })
  assert.equal(done.updated.status, 'Erledigt')
  assert.equal(items.item(a.id)!.body, 'Mit Anna abgestimmt.')
  assert.equal(items.item(a.id)!.updatedBy, 'agent:claude-code')
  assert.equal((await call('search_items', { database: 'Aufgaben' })).total, 2)
  assert.equal((await call('search_items', { database: 'Aufgaben', status: 'done' })).items[0].id, a.id)
  // Fortschritt des Projekts zählt Erledigtes
  const p = await call('get_item', { id: project.id })
  assert.equal(p.values.Fortschritt, '1/2 (50 %)')
  assert.deepEqual(p.values.Aufgaben.map((x: { title: string }) => x.title).sort(), ['Bilder aussuchen', 'Texte schreiben'])
  // Leeren mit null
  await call('update_item', { id: b.id, values: { Zuständig: null } })
  assert.deepEqual(asList(items.item(b.id)!.values[F.assignee]), [])
  await assert.rejects(call('search_items', { where: { Projekt: 'x' } }), /nur zusammen mit database/)
  cleanup()
})

test('delete_item, restore_item und get_changes mit Herkunft und Cursor', async () => {
  const { call, items, cleanup } = setup()
  const start = items.lastSeq
  const t = (await call('create_item', { database: 'Aufgaben', title: 'Rechnung prüfen' }, { client: 'claude-code' })).created
  await call('update_item', { id: t.id, title: 'Rechnung prüfen und freigeben' }, { client: 'claude-code' })
  items.update(t.id, { values: { [F.priority]: 'high' } }, 'user')
  await call('delete_item', { id: t.id })
  await assert.rejects(call('get_item', { id: 'task_gibtsnicht' }), /gibt es nicht/)
  await assert.rejects(call('update_item', { id: t.id, title: 'x' }), /gelöscht, restore_item/)
  const r = await call('restore_item', { id: t.id })
  assert.equal(r.restored.title, 'Rechnung prüfen und freigeben')

  const ch = await call('get_changes', { since: String(start) })
  assert.deepEqual(ch.changes.map((c: { action: string }) => c.action), ['angelegt', 'geändert', 'geändert', 'gelöscht', 'wiederhergestellt'])
  assert.deepEqual(ch.changes.map((c: { by: string }) => c.by), ['Claude Code', 'Claude Code', 'Du', 'Agent in Plenum', 'Agent in Plenum'])
  assert.deepEqual(ch.changes[1].fields.Titel, { before: 'Rechnung prüfen', after: 'Rechnung prüfen und freigeben' })
  assert.deepEqual(ch.changes[2].fields['Priorität'], { before: null, after: 'Hoch' })
  const page = await call('get_changes', { since: String(start), limit: 2 })
  assert.equal(page.changes.length, 2)
  assert.equal(page.more, true)
  const rest = await call('get_changes', { since: String(page.next_cursor) })
  assert.equal(rest.changes.length, 3)
  assert.equal((await call('get_changes', { since: String(rest.next_cursor) })).changes.length, 0)
  assert.equal((await call('get_changes', { since: 'heute' })).changes.length >= 5, true)
  cleanup()
})

test('create_database und update_database: Relation mit Gegenseite, Optionen, Kernfelder bleiben', async () => {
  const { call, cleanup } = setup()
  const db = await call('create_database', {
    name: 'Verträge',
    singular: 'Vertrag',
    fields: [
      { name: 'Branche', kind: 'select', options: ['Handel', 'Industrie'] },
      { name: 'Ansprechpartner', kind: 'relation', target: 'Personen', multiple: true, inverse_name: 'Verträge' },
      { name: 'Webseite', kind: 'url' }
    ]
  })
  assert.deepEqual(db.created.fields, ['Branche', 'Ansprechpartner', 'Webseite'])
  const anna = (await call('create_item', { database: 'Personen', title: 'Anna Berg', values: { 'E-Mail': 'anna@example.com' } })).created
  const firm = (await call('create_item', { database: 'Verträge', title: 'Beispiel GmbH', values: { Branche: 'Handel', Ansprechpartner: ['anna@example.com'], Webseite: 'example.com' } })).created
  assert.equal(firm.values['Webseite'], 'https://example.com')
  // Die Gegenseite zeigt die Firma bei der Person
  const p = await call('get_item', { id: anna.id })
  assert.deepEqual(p.values.Verträge, [{ id: firm.id, title: 'Beispiel GmbH' }])

  const up = await call('update_database', {
    database: 'Verträge',
    update_fields: [{ field: 'Branche', add_options: [{ name: 'Dienstleistung' }], rename_options: { Handel: 'Einzelhandel' }, remove_options: ['Industrie'] }],
    remove_fields: ['Webseite']
  })
  const branche = up.updated.fields.find((f: { name: string }) => f.name === 'Branche')
  assert.deepEqual(branche.options, ['Einzelhandel', 'Dienstleistung'])
  assert.equal((await call('get_item', { id: firm.id })).values.Branche, 'Einzelhandel')
  // Status bei Aufgaben um eine Option ergänzen, Kernfelder nicht löschbar
  await call('update_database', { database: 'Aufgaben', update_fields: [{ field: 'Status', add_options: [{ name: 'Im Review', group: 'active' }] }] })
  const t = (await call('create_item', { database: 'Aufgaben', title: 'Entwurf', values: { Status: 'Im Review' } })).created
  assert.equal(t.status, 'Im Review')
  await assert.rejects(call('update_database', { database: 'Aufgaben', remove_fields: ['Fällig'] }), /Kernfeld|nicht/)
  await assert.rejects(call('update_database', { database: 'Verträge', update_fields: [{ field: 'Branche', remove_options: ['Gibtsnicht'] }] }), /Gibtsnicht/)
  const list = await call('list_databases')
  assert.deepEqual(list.databases.map((d: { name: string }) => d.name), ['Aufgaben', 'Projekte', 'Personen', 'Firmen', 'Verträge'])
  const personen = list.databases.find((d: { name: string }) => d.name === 'Personen')
  assert.equal(personen.fields.find((f: { name: string }) => f.name === 'Verträge').other_side_of, 'Ansprechpartner')
  cleanup()
})

test('update_database ganz oder gar nicht, Feld „title“ überdeckt nichts, where auf Zahl und Häkchen', async () => {
  const { call, cleanup } = setup()
  // Der zweite Schritt scheitert: Auch das erste Feld kommt nicht an
  await assert.rejects(call('update_database', { database: 'Aufgaben', add_fields: [{ name: 'Aufwand', kind: 'number' }, { name: 'aufwand', kind: 'text' }] }), /schon ein Feld/)
  await assert.rejects(call('update_database', { database: 'Aufgaben', add_fields: [{ name: 'Aufwand', kind: 'number' }], update_fields: [{ field: 'Priorität', remove_options: ['Gibtsnicht'] }] }), /Gibtsnicht/)
  const before = (await call('list_databases')).databases.find((d: { name: string }) => d.name === 'Aufgaben')
  assert.equal(before.fields.some((f: { name: string }) => f.name === 'Aufwand'), false)

  await call('update_database', { database: 'Aufgaben', add_fields: [{ name: 'Aufwand', kind: 'number' }, { name: 'Extern', kind: 'checkbox' }, { name: 'title', kind: 'text' }] })
  const a = (await call('create_item', { database: 'Aufgaben', title: 'Angebot', values: { Aufwand: 3, Extern: true, title: 'Feldwert' } })).created
  await call('create_item', { database: 'Aufgaben', title: 'Rechnung', values: { Aufwand: '12', Extern: false } })
  assert.equal(a.title, 'Angebot')
  assert.equal(a.values.title, 'Feldwert')
  assert.equal(a.values.Aufwand, 3)
  const byNumber = await call('search_items', { database: 'Aufgaben', where: { Aufwand: 3 } })
  assert.deepEqual(byNumber.items.map((x: { id: string }) => x.id), [a.id])
  assert.equal((await call('search_items', { database: 'Aufgaben', where: { Aufwand: '12' } })).items[0].title, 'Rechnung')
  const byCheck = await call('search_items', { database: 'Aufgaben', where: { Extern: true } })
  assert.deepEqual(byCheck.items.map((x: { id: string }) => x.id), [a.id])
  assert.equal((await call('search_items', { database: 'Aufgaben', where: { Extern: 'nein' } })).items[0].title, 'Rechnung')
  assert.equal((await call('search_items', { database: 'Aufgaben', where: { Extern: null } })).items[0].title, 'Rechnung')
  cleanup()
})

test('MCP über HTTP: Sitzung trägt den Namen des Clients als Herkunft', async () => {
  const { items, tools, dir, cleanup } = setup()
  const protocol = new McpProtocol({ name: 'plenum', title: 'Plenum', version: '0.1.0', instructions: () => 'x' }, () => tools)
  const srv = new McpServer({ file: join(dir, 'mcp.json'), defaultPort: 0, name: 'plenum', protocol })
  const info = await srv.setEnabled(true)
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(info.url!, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) })
  try {
    const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '2' } } })
    const sid = init.headers.get('mcp-session-id')
    assert.match(sid ?? '', /^[0-9a-f-]{20,}$/)
    const list = (await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { 'mcp-session-id': sid! })).json()) as { result: { tools: { name: string; annotations: Record<string, boolean> }[] } }
    const create = list.result.tools.find((t) => t.name === 'create_item')!
    assert.equal(create.annotations.readOnlyHint, false)
    assert.equal(create.annotations.destructiveHint, false)
    assert.equal(create.annotations.openWorldHint, false)
    const res = (await (await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'create_item', arguments: { database: 'Aufgaben', title: 'Von Claude Code' } } }, { 'mcp-session-id': sid! })).json()) as { result: { content: { text: string }[] } }
    const id = JSON.parse(res.result.content[0].text).created.id
    assert.equal(items.item(id)!.createdBy, 'agent:claude-code')
    // Ohne Sitzung: ein MCP-Client ohne Namen
    const anon = (await (await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'create_item', arguments: { database: 'Aufgaben', title: 'Ohne Sitzung' } } })).json()) as { result: { content: { text: string }[] } }
    assert.equal(items.item(JSON.parse(anon.result.content[0].text).created.id)!.createdBy, 'agent:mcp')
  } finally {
    await srv.setEnabled(false)
    cleanup()
  }
})

test('Personenseite: Mails, Einzelchats, Termine und Letzter Kontakt aus den Konten', async () => {
  const { items, contacts, call, cleanup } = setup()
  const anna = items.create({ type: PERSON, title: 'Anna Berg', values: { [F.emails]: ['anna@example.com'] } }, 'user')
  const act = await contacts.activity(anna)
  assert.deepEqual(act.mails.map((m) => m.id), ['mail-1'])
  // Auch der Gruppenchat steht in der Liste, zählt aber nicht als Kontakt
  assert.deepEqual(act.chats.map((c) => c.conversationId), ['19:group', '19:anna-me'])
  assert.deepEqual(act.events.map((e) => e.id), ['ev-next', 'ev-past'])
  // Neueste Mail vor zwei Stunden schlägt den Einzelchat und den vergangenen Termin, der Workshop liegt in der Zukunft
  assert.equal(act.lastContact?.kind, 'mail')
  assert.equal(act.lastContact?.at, NOW - 2 * H)
  assert.equal(contacts.get(anna.id)?.title, 'Angebot bis Freitag')
  // Das berechnete Feld zeigt ihn an
  const p = await call('get_item', { id: anna.id })
  assert.equal(p.values['Letzter Kontakt'].via, 'mail')

  const last = lastContactOf({ mails: [], chats: [{ accountId: 'a1', conversationId: 'g', title: 'Gruppe', at: NOW - H, kind: 'group' }], events: [{ accountId: 'a1', id: 'e', subject: 'Groß', start: NOW - DAY, end: NOW - DAY + H }] }, NOW, new Set())
  assert.equal(last, undefined)

  // Experiment geht aus, während der Kalender lädt: keine Mailabfrage mehr, nichts gemerkt
  let on = true
  let queries = 0
  const base = fakeAccount()
  const slow = Object.assign(Object.create(base), {
    calendar: async () => {
      on = false
      return EVENTS
    },
    mailQuery: async (q: { search?: string }) => {
      queries++
      return base.mailQuery(q as never)
    }
  }) as McpAccount
  const off = new PersonContacts({ accounts: () => [slow], now: () => NOW, active: () => on })
  await off.refresh([anna])
  assert.equal(queries, 0)
  assert.equal(off.get(anna.id), undefined)
  cleanup()
})

test('Einträge bleiben in der Reihenfolge des Protokolls nach einem Neustart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plenum-item-tools-'))
  try {
    const items = new ItemService({ backend: new FileItemsStore(dir), now: () => NOW, snapshotDelay: 10_000 })
    const tools = createItemTools({ items, accounts: () => [], myEmails: () => [], now: () => NOW })
    const run = (name: string, args: Record<string, unknown>) => tools.find((t) => t.name === name)!.run(args, { client: 'codex' }) as Promise<any>
    const a = (await run('create_item', { database: 'Aufgaben', title: 'Eins' })).created
    await run('update_item', { id: a.id, values: { Status: 'in Arbeit' } })
    // Ohne flush: alles steht im Protokoll und wird beim Laden nachgespielt
    const again = new ItemService({ backend: new FileItemsStore(dir), now: () => NOW })
    const item = again.item(a.id) as Item
    assert.equal(item.values[F.status], 'doing')
    assert.equal(item.updatedBy, 'agent:codex')
    assert.equal(item.type, TASK)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Firmen über die Werkzeuge: Beziehung, Zuordnung per Maildomain, Kunde und Beteiligte am Projekt', async () => {
  const { call, items, contacts, cleanup } = setup()
  const list = await call('list_databases')
  const firmen = list.databases.find((d: { name: string }) => d.name === 'Firmen')
  assert.ok(firmen.fields.some((f: { name: string; options?: string[] }) => f.name === 'Beziehung' && f.options?.includes('Dienstleister')))
  const firm = (await call('create_item', { database: 'Firmen', title: 'Beispiel GmbH', values: { Beziehung: ['Kunde', 'Partner'], Webseite: 'example.com' } })).created
  assert.deepEqual(firm.values.Beziehung, ['Kunde', 'Partner'])
  // Anna bekommt die Firma über ihre Adresse, ohne dass der Agent sie nennt
  const anna = (await call('create_item', { database: 'Personen', title: 'Anna Berg', values: { 'E-Mail': 'anna@example.com', Position: 'IT-Leitung' } })).created
  assert.deepEqual(anna.values.Firma, { id: firm.id, title: 'Beispiel GmbH' })
  const provider = (await call('create_item', { database: 'Companies', title: 'Muster Service', values: { Relationship: 'Service provider' } })).created
  const project = (
    await call('create_item', { database: 'Projekte', title: 'Portal', values: { Kunde: 'Beispiel GmbH', 'Beteiligte Firmen': ['Muster Service'], Beteiligte: ['anna@example.com', 'ben@muster.example'] } })
  ).created
  assert.deepEqual(project.values.Kunde, { id: firm.id, title: 'Beispiel GmbH' })
  assert.deepEqual(project.values['Beteiligte Firmen'], [{ id: provider.id, title: 'Muster Service' }])
  assert.equal(project.values.Beteiligte.length, 2)
  // Die Firma zeigt ihre Personen und Projekte
  const f = await call('get_item', { id: firm.id })
  assert.deepEqual(f.values.Personen, [{ id: anna.id, title: 'Anna Berg' }])
  assert.deepEqual(f.values['Projekte als Kunde'], [{ id: project.id, title: 'Portal' }])
  // Suchen nach Beziehung
  const customers = await call('search_items', { database: 'Firmen', where: { Beziehung: 'Kunde' } })
  assert.deepEqual(customers.items.map((x: { id: string }) => x.id), [firm.id])
  // Mails mit den Personen einer Firma, zusammengeführt
  const activity = await contacts!.companyActivity([items.item(anna.id)!, items.item(anna.id)!])
  assert.deepEqual(activity.mails.map((m) => m.id), [MAIL.id])
  assert.equal(activity.lastContact?.kind, 'mail')
  // Der Letzte Kontakt der Firma kommt von Anna
  assert.equal((await call('get_item', { id: firm.id })).values['Letzter Kontakt'].via, 'mail')
  cleanup()
})

test('Firmenseite: Mails von bis zu 25 Personen, Termine von allen, nächste und letzte getrennt gekürzt', async () => {
  const people = Array.from({ length: 27 }, (_, i) => ({ id: `p${i}`, type: PERSON, title: `P${i}`, body: '', values: { [F.emails]: [`p${i}@muster.example`] }, createdAt: 0, createdBy: 'user', updatedAt: 0, updatedBy: 'user' }) as Item)
  const ev = (id: string, start: number, who = 'p0') => ({ id, subject: id, start, end: start + H, attendees: [{ email: `${who}@muster.example` }] }) as unknown as CalendarEvent
  const searched: string[] = []
  const account = {
    ...fakeAccount(),
    chats: () => [],
    // Viele künftige Termine mit p0, ein vergangener mit p0 und einer mit der letzten Person
    calendar: async () => [...Array.from({ length: 14 }, (_, i) => ev(`next${i}`, NOW + (i + 1) * 24 * H)), ev('gestern', NOW - 24 * H), ev('vorgestern', NOW - 48 * H, 'p26')],
    // Nur die achte Person hat eine Mail
    mailQuery: async (q: { search?: string }) => {
      searched.push(q.search ?? '')
      return { items: q.search === 'participants:p7@muster.example' ? [MAIL as MailSummary] : [] }
    },
    findPerson: () => undefined
  } as unknown as McpAccount
  const contacts = new PersonContacts({ accounts: () => [account], now: () => NOW })
  const a = await contacts.companyActivity(people)
  assert.deepEqual(a.mails.map((m) => m.id), [MAIL.id])
  assert.equal(searched.length, 25)
  assert.ok(a.events.some((e) => e.id === 'gestern'))
  assert.ok(a.events.some((e) => e.id === 'vorgestern'))
  assert.equal(a.events.filter((e) => e.start > NOW).length, 6)
  assert.ok(a.events.some((e) => e.id === 'next0'))
  // Ohne Mailsuche merkt sich Plenum keinen Letzten Kontakt
  assert.equal(contacts.get('p26'), undefined)
  assert.ok(contacts.get('p7'))
})
