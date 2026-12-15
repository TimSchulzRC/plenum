import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTools, decodeCursor, encodeCursor, imageUrls, localIso as localIsoOf, ToolError, type McpAccount, type McpMail } from '../src/main/mcp/tools.ts'
import { McpProtocol } from '../src/main/mcp/protocol.ts'
import { McpServer } from '../src/main/mcp/server.ts'
import { mcpCommand, mcpJsonConfig, mcpTomlConfig } from '../src/shared/mcp.ts'
import type { AccountInfo, CalendarEvent, CallLogEntry, CallNoteInfo, ChatSummary, DriveEntry, MailFolder, Message, OutOfOffice, Team } from '../src/shared/types.ts'
import type { MailQuery } from '../src/main/engine/mail.ts'

process.env.TZ = 'Europe/Berlin'

const NOW = Date.parse('2026-11-25T12:00:00Z')
const H = 3_600_000

function msg(id: number, from: string, text: string, extra: Partial<Message> = {}): Message {
  return {
    id: String(id),
    conversationId: '',
    type: 'RichText/Html',
    kind: 'text',
    from,
    fromName: from === '8:orgid:me' ? 'Ich' : from === '8:orgid:anna' ? 'Anna Berg' : 'Bernd Klein',
    isMine: from === '8:orgid:me',
    time: NOW - id * H,
    html: `<p>${text}</p>`,
    text,
    reactions: [],
    attachments: [],
    ...extra
  }
}

interface FakeOpts {
  id: string
  upn: string
  status?: AccountInfo['status']
  chats: ChatSummary[]
  teams?: Team[]
  messages: Record<string, Message[]>
  calls?: CallLogEntry[]
  mails?: McpMail[]
  // Wie ein Exchange, das received>= in $search nicht versteht
  rejectKqlRange?: boolean
  // Folgeseiten scheitern (z. B. Drosselung)
  failNextPage?: boolean
  folders?: MailFolder[]
  parentId?: string
  ooo?: OutOfOffice
  // OneDrive und SharePoint dieses Kontos (Bibliothek b!<id>)
  drive?: boolean
}

function mail(id: string, hoursAgo: number, extra: Partial<McpMail> = {}): McpMail {
  return {
    id,
    accountId: '',
    conversationId: `t-${id}`,
    subject: `Betreff ${id}`,
    from: { name: 'Kim Fabrik', address: 'kim@fabrikam.de' },
    to: [{ name: 'Tim', address: 'tim@firma.de' }],
    cc: [],
    replyTo: [],
    preview: 'Vorschau',
    received: NOW - hoursAgo * H,
    isRead: true,
    isDraft: false,
    hasAttachments: false,
    importance: 'normal',
    flagged: false,
    folderId: 'f-inbox',
    text: 'Hallo',
    attachments: [],
    ...extra
  }
}

// Liefert Nachrichten wie der Chat-Dienst: neueste zuerst, seitenweise mit Adresse der älteren Seite
function fakeAccount(o: FakeOpts, log: string[] = [], queries: MailQuery[] = []): McpAccount {
  const pageOf = <T>(list: T[], size: number, older?: string): { items: T[]; older?: string } => {
    const start = older ? Number(new URL(older).searchParams.get('offset')) : 0
    const items = list.slice(start, start + size)
    const next = start + size < list.length ? `https://emea.ng.msg.teams.microsoft.com/v1/x?offset=${start + size}` : undefined
    return { items, older: next }
  }
  return {
    id: o.id,
    info: () => ({ id: o.id, label: o.upn, upn: o.upn, displayName: o.upn.split('@')[0], status: o.status ?? 'ready', unread: 0, teamsUnread: 0, activityUnread: 0, parentId: o.parentId }),
    chats: () => o.chats,
    teams: () => o.teams ?? [],
    name: (mri) => ({ '8:orgid:anna': 'Anna Berg', '8:orgid:bernd': 'Bernd Klein' })[mri],
    async messages(conv, size, older) {
      log.push(`${o.id}:${conv}`)
      const list = [...(o.messages[conv] ?? [])].sort((a, b) => b.time - a.time)
      return pageOf(list, size, older)
    },
    async callLog(size, older) {
      return pageOf(o.calls ?? [], size, older)
    },
    activity: async () => [],
    calendar: async () => [],
    searchPeople: async () => [],
    async download(url) {
      if (url.endsWith('.txt')) return { data: new TextEncoder().encode('Inhalt der Datei'), contentType: 'text/plain' }
      if (url.includes('asm.skype.com')) return { data: new Uint8Array([137, 80, 78, 71]), contentType: 'image/png' }
      throw new ToolError('nicht gefunden')
    },
    hasMail: () => !!o.mails,
    mailFolders: async () => o.folders ?? [],
    // Wie Exchange: Ordner, Zeitraum, ungelesen; die Suche hier nur über Betreff und Absender
    // Seitenweise wie Graph: next ist die Adresse der Folgeseite mit skip
    async mailQuery(q, next) {
      if (!next) queries.push(q)
      if (next && o.failNextPage) throw Object.assign(new Error('Zu viele Anfragen'), { status: 429 })
      if (o.rejectKqlRange && q.search && (q.since || q.until)) throw Object.assign(new Error('BadRequest'), { status: 400 })
      const words = (q.search ?? '').toLowerCase().split(' ').filter(Boolean)
      const folder = q.folder && (o.folders?.find((f) => f.kind === q.folder)?.id ?? q.folder)
      // participants: wie bei Exchange Absender und Empfänger
      const people = (m: McpMail) => [m.from, ...m.to, ...m.cc].map((x) => `${x?.name ?? ''} ${x?.address ?? ''}`).join(' ').toLowerCase()
      const list = (o.mails ?? [])
        .filter((m) => !folder || m.folderId === folder)
        .filter((m) => q.search || ((!q.since || m.received >= q.since) && (!q.until || m.received < q.until) && (!q.unreadOnly || !m.isRead)))
        .filter((m) => words.every((w) => (w.startsWith('participants:') ? people(m).includes(w.slice(13)) : `${m.subject} ${m.from?.address}`.toLowerCase().includes(w))))
        .sort((a, b) => b.received - a.received)
      const skip = next ? Number(new URL(next).searchParams.get('skip')) : 0
      const more = skip + q.top < list.length
      return { items: list.slice(skip, skip + q.top), next: more ? `https://graph.microsoft.com/v1.0/me/messages?skip=${skip + q.top}` : undefined }
    },
    async mail(id) {
      const m = o.mails?.find((x) => x.id === id)
      if (!m) throw Object.assign(new Error('ErrorItemNotFound'), { status: 404 })
      return m
    },
    async mailAttachment(id, attachmentId) {
      if (id !== 'm1' || attachmentId !== 'att1') throw Object.assign(new Error('nicht gefunden'), { status: 404 })
      return { name: 'Bestellung.csv', contentType: 'text/csv', data: new TextEncoder().encode('Pos;Menge\n1;5') }
    },
    async driveSources() {
      if (!o.drive) throw new Error('Dieses Konto hat kein OneDrive.')
      return { teams: [{ kind: 'team', id: `g-${o.id}`, name: 'Vertrieb' }], sites: [{ kind: 'site', id: `s-${o.id}`, name: 'Intranet', webUrl: 'https://firma.sharepoint.com/sites/intranet' }] }
    },
    // Wie Graph: Ordner seitenweise, Folgeseite als Graph-Adresse
    async listDrive(loc, next) {
      log.push(`drive:${o.id}:${loc.kind}${next ? ':next' : ''}`)
      if (!o.drive) throw new Error('Dieses Konto hat kein OneDrive.')
      const lib = `b!${o.id}`
      const file = (id: string, name: string, extra: Partial<DriveEntry> = {}): DriveEntry => ({ id, driveId: lib, name, folder: false, size: 10, modified: NOW - H, modifiedBy: 'Anna Berg', ...extra })
      if (loc.kind === 'my' && !next)
        return { items: [file('D1', 'Angebote', { folder: true, childCount: 1 }), file('F-txt', 'Notiz.txt')], next: 'https://graph.microsoft.com/v1.0/me/drive/root/children?$skiptoken=2', folder: { driveId: lib, itemId: 'ROOT', name: 'root' } }
      if (loc.kind === 'my') return { items: [file('F-2', 'Zweite Seite.txt')] }
      if (loc.kind === 'folder' && loc.driveId === lib) return { items: [file('F-doc', 'Angebot Nord.docx', { location: 'Angebote' })], folder: { driveId: lib, itemId: loc.itemId, name: 'Angebote' } }
      if (loc.kind === 'channel' && loc.channelId === '19:allg@thread.tacv2') return { items: [file('F-ch', 'Protokoll.docx')], folder: { driveId: lib, itemId: 'CH', name: 'Allgemein' } }
      if (loc.kind === 'group' && loc.groupId === `g-${o.id}`) return { items: [file('CH', 'Allgemein', { folder: true })] }
      if (loc.kind === 'search') return { items: [file(`S-${o.id}`, `Treffer ${o.id}.docx`, { snippet: `Liefertermin ${loc.query}`, location: 'Vertrieb › Dokumente' })], next: 'search:50' }
      throw new Error('Nicht gefunden. Vielleicht wurde es gelöscht oder verschoben.')
    },
    async driveFile(driveId, itemId, format) {
      log.push(`file:${o.id}:${itemId}:${format}`)
      const notFound = Object.assign(new Error('Nicht gefunden. Vielleicht wurde es gelöscht oder verschoben.'), { status: 404 })
      // Wie ein Mandant, der Office-Dateien nur im Browser erlaubt
      if (itemId === 'F-403' && o.id === 'a1') throw Object.assign(new Error('Die Datei ließ sich nicht laden (HTTP 403).'), { status: 403 })
      if (!o.drive || driveId !== `b!${o.id}`) throw notFound
      if (itemId === 'F-doc' && format !== 'original') return { name: 'Angebot Nord.pdf', contentType: 'application/pdf', data: new Uint8Array([37, 80, 68, 70]), convertedFrom: 'Angebot Nord.docx' }
      if (itemId === 'F-doc') return { name: 'Angebot Nord.docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: new Uint8Array([80, 75, 3, 4, 0xff, 0xfe]) }
      if (itemId === 'F-txt') return { name: 'Notiz.txt', contentType: 'text/plain', data: new TextEncoder().encode('Liefertermin 3.12.') }
      throw notFound
    },
    async outOfOffice() {
      return o.ooo ?? { status: 'disabled', internalMessage: '', externalMessage: '', externalAudience: 'none' }
    },
    async setOutOfOffice(next) {
      log.push(`ooo:${o.id}`)
      o.ooo = next
      return next
    }
  }
}

function chat(id: string, title: string, hoursAgo: number, extra: Partial<ChatSummary> = {}): ChatSummary {
  return { id, kind: 'group', title, members: ['8:orgid:anna', '8:orgid:bernd'], lastActivity: NOW - hoursAgo * H, unread: false, ...extra }
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-test-'))
  const log: string[] = []
  const work = fakeAccount({
    id: 'a1',
    upn: 'tim@firma.de',
    drive: true,
    chats: [chat('19:projekt@thread.v2', 'Projekt Nord', 1, { unread: true }), chat('19:alt@thread.v2', 'Alter Chat', 24 * 60)],
    teams: [
      {
        id: 'team1',
        displayName: 'Vertrieb',
        unread: false,
        channels: [{ id: '19:allg@thread.tacv2', teamId: 'team1', displayName: 'Allgemein', isGeneral: true, unread: false, lastActivity: NOW - 2 * H }]
      }
    ],
    messages: {
      '19:projekt@thread.v2': [
        msg(1, '8:orgid:anna', 'Das Angebot für Kunde Nord ist fertig', {
          attachments: [{ kind: 'file', name: 'Angebot Nord.pdf', url: 'https://firma.sharepoint.com/sites/x/Angebot%20Nord.pdf', fileType: 'pdf', size: 1234 }]
        }),
        msg(2, '8:orgid:bernd', 'Bild vom Whiteboard', {
          html: '<p>Bild vom Whiteboard</p><img src="https://eu-api.asm.skype.com/v1/objects/0-weu-abc/views/imgo" itemtype="http://schema.skype.com/AMSImage">'
        }),
        ...Array.from({ length: 8 }, (_, i) => msg(10 + i, '8:orgid:me', `Statusmeldung ${i}`))
      ],
      '19:allg@thread.tacv2': [msg(3, '8:orgid:bernd', 'Angebot Süd geht morgen raus', { subject: 'Kunde Süd' }), msg(4, '8:orgid:anna', 'Danke', { parentId: '3', time: NOW - 2.5 * H })],
      '19:alt@thread.v2': [msg(24 * 60, '8:orgid:anna', 'Angebot von vor zwei Monaten')]
    },
    folders: [
      { id: 'f-inbox', name: 'Posteingang', kind: 'inbox', unread: 1, total: 3 },
      { id: 'f-sent', name: 'Gesendete Elemente', kind: 'sentitems', unread: 0, total: 1 },
      { id: 'f-proj', name: 'Projekte', unread: 0, total: 1 }
    ],
    mails: [
      mail('m1', 1, {
        subject: 'Bestellung 4711',
        isRead: false,
        hasAttachments: true,
        cc: [{ address: 'einkauf@firma.de' }],
        text: 'Liefertermin: 3.12.\nBestellung ansehen (https://firma.de/bestellung/4711)',
        attachments: [{ id: 'att1', name: 'Bestellung.csv', contentType: 'text/csv', size: 14, isInline: false }]
      }),
      mail('m2', 5, { subject: 'Angebot Nord', from: { name: 'Anna Berg', address: 'anna@firma.de' } }),
      mail('m3', 30, { subject: 'Alte Rechnung', folderId: 'f-proj' }),
      mail('m4', 2, { subject: 'Re: Angebot Nord', folderId: 'f-sent', from: { address: 'tim@firma.de' } })
    ],
    calls: [
      { id: 'c1', time: NOW - 3 * H, direction: 'incoming', state: 'missed', peerMri: '8:orgid:anna' },
      { id: 'c2', time: NOW - 5 * H, direction: 'outgoing', state: 'accepted', connectedAt: NOW - 5 * H + 5000, endedAt: NOW - 5 * H + 125_000, durationSec: 120, peerMri: '8:orgid:bernd' }
    ]
  }, log)
  const priv = fakeAccount({
    id: 'b2',
    upn: 'tim@verein.org',
    drive: true,
    chats: [chat('19:verein@thread.v2', 'Vorstand', 4)],
    messages: { '19:verein@thread.v2': [msg(4, '8:orgid:anna', 'Angebot für die Halle liegt vor')] },
    calls: [{ id: 'c3', time: NOW - 4 * H, direction: 'incoming', state: 'missed', peerName: 'Kassenwart' }],
    folders: [{ id: 'f-inbox', name: 'Inbox', kind: 'inbox', unread: 0, total: 1 }],
    mails: [mail('v1', 3, { subject: 'Hallenmiete', text: 'Miete: 120 Euro' })]
  }, log)
  const guest = fakeAccount({ id: 'g3', upn: 'tim@firma.de', parentId: 'a1', drive: true, chats: [], messages: {} }, log)
  const offline = fakeAccount({ id: 'c3', upn: 'alt@firma.de', status: 'login-required', chats: [], messages: {} })
  const accounts = [work, priv, offline, guest]
  const tools = createTools({
    accounts: () => accounts,
    saveFile: async (name) => join(dir, name),
    now: () => NOW
  })
  const protocol = new McpProtocol({ name: 'plenum', title: 'Plenum', version: '0.1.0', instructions: 'x' }, tools)
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await protocol.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })) as {
      result: { content: { type: string; text?: string; data?: string }[]; isError?: boolean }
    }
    return res.result
  }
  const json = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await call(name, args)
    assert.ok(!r.isError, r.content[0].text)
    return JSON.parse(r.content[0].text!)
  }
  return { dir, log, protocol, call, json, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('Werkzeuge: alle lesen nur, außer der Abwesenheit', async () => {
  const { protocol, cleanup } = setup()
  const res = (await protocol.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as { result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] } }
  const names = res.result.tools.map((t) => t.name)
  assert.deepEqual(names, [
    'list_accounts',
    'list_conversations',
    'list_teams',
    'get_messages',
    'search_messages',
    'list_files',
    'list_drive_locations',
    'list_drive_folder',
    'search_drive',
    'read_file',
    'get_call_history',
    'get_call_notes',
    'get_activity',
    'get_calendar',
    'search_people',
    'get_person_timeline',
    'list_mail_folders',
    'list_mail',
    'search_mail',
    'get_mail',
    'read_mail_attachment',
    'get_out_of_office',
    'set_out_of_office'
  ])
  // Nur die Abwesenheit ändert etwas
  assert.deepEqual(
    res.result.tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name),
    ['set_out_of_office']
  )
  cleanup()
})

test('list_conversations: Chats und Kanäle aller verbundenen Konten, mit Hinweis auf getrennte', async () => {
  const { json, cleanup } = setup()
  const r = await json('list_conversations')
  assert.deepEqual(
    r.conversations.map((c: { title: string }) => c.title),
    ['Projekt Nord', 'Vertrieb › Allgemein', 'Vorstand', 'Alter Chat']
  )
  assert.equal(r.conversations[0].account, 'tim@firma.de')
  assert.deepEqual(r.conversations[0].members, ['Anna Berg', 'Bernd Klein'])
  assert.match(r.warnings[0], /alt@firma\.de: nicht verbunden/)
  const nur = await json('list_conversations', { account: 'verein', kind: 'chat' })
  assert.deepEqual(nur.conversations.map((c: { title: string }) => c.title), ['Vorstand'])
  const ungelesen = await json('list_conversations', { unread_only: true })
  assert.deepEqual(ungelesen.conversations.map((c: { title: string }) => c.title), ['Projekt Nord'])
  cleanup()
})

test('Konto nicht eindeutig oder unbekannt: verständlicher Fehler', async () => {
  const { call, cleanup } = setup()
  const r = await call('list_conversations', { account: 'tim' })
  assert.equal(r.isError, true)
  assert.match(r.content[0].text!, /mehrere Konten/)
  const r2 = await call('list_conversations', { account: 'niemand' })
  assert.match(r2.content[0].text!, /Kein Konto passt/)
  cleanup()
})

test('get_messages: alt nach neu, ältere Seiten über next_cursor, Konto aus der Unterhaltung', async () => {
  const { json, call, cleanup } = setup()
  const first = await json('get_messages', { conversation_id: '19:projekt@thread.v2', limit: 4 })
  assert.equal(first.conversation.account, 'tim@firma.de')
  assert.deepEqual(first.messages.map((m: { id: string }) => m.id), ['11', '10', '2', '1'])
  assert.equal(first.messages[3].files[0].name, 'Angebot Nord.pdf')
  assert.deepEqual(first.messages[2].images, ['https://eu-api.asm.skype.com/v1/objects/0-weu-abc/views/imgo'])
  assert.equal(first.messages[0].mine, true)
  assert.match(first.messages[0].time, /^2026-11-25T0\d:00:00\+01:00$/)
  const second = await json('get_messages', { conversation_id: '19:projekt@thread.v2', limit: 4, cursor: first.next_cursor })
  assert.deepEqual(second.messages.map((m: { id: string }) => m.id), ['15', '14', '13', '12'])
  // Cursor einer anderen Unterhaltung wird abgelehnt
  const wrong = await call('get_messages', { conversation_id: '19:verein@thread.v2', cursor: first.next_cursor })
  assert.equal(wrong.isError, true)
  // Kanal: Antworten tragen reply_to
  const channel = await json('get_messages', { conversation_id: '19:allg@thread.tacv2' })
  assert.deepEqual(channel.messages.map((m: { reply_to?: string; subject?: string }) => [m.reply_to, m.subject]), [
    [undefined, 'Kunde Süd'],
    ['3', undefined]
  ])
  cleanup()
})

test('get_messages: since begrenzt und beendet das Blättern', async () => {
  const { json, cleanup } = setup()
  const r = await json('get_messages', { conversation_id: '19:projekt@thread.v2', limit: 100, since: '2026-11-25T09:30:00+01:00' })
  assert.deepEqual(r.messages.map((m: { id: string }) => m.id), ['2', '1'])
  assert.equal(r.next_cursor, undefined)
  cleanup()
})

test('search_messages: durchsucht alle Konten ab since, Wörter in Text, Betreff und Dateinamen', async () => {
  const { json, cleanup } = setup()
  const r = await json('search_messages', { query: 'angebot' })
  assert.deepEqual(
    r.hits.map((h: { conversation: string; text: string }) => h.conversation),
    ['Projekt Nord', 'Vertrieb › Allgemein', 'Vorstand']
  )
  assert.equal(r.hits[2].account, 'tim@verein.org')
  // „Alter Chat“ liegt vor den letzten 30 Tagen
  assert.equal(r.searched.conversations, 3)
  const alt = await json('search_messages', { query: 'angebot', since: '2026-09-01' })
  assert.equal(alt.hits.length, 4)
  const vonBernd = await json('search_messages', { query: 'süd', from: 'bernd' })
  assert.equal(vonBernd.hits.length, 1)
  assert.equal(vonBernd.hits[0].subject, 'Kunde Süd')
  const datei = await json('search_messages', { query: 'nord.pdf' })
  assert.equal(datei.hits.length, 1)
  cleanup()
})

test('list_files: Dateien und eingefügte Bilder, filterbar nach Name', async () => {
  const { json, cleanup } = setup()
  const r = await json('list_files')
  assert.deepEqual(
    r.files.map((f: { name: string; kind: string }) => `${f.kind}:${f.name}`),
    ['file:Angebot Nord.pdf', 'image:Bild']
  )
  assert.equal(r.files[0].from, 'Anna Berg')
  assert.equal(r.files[0].conversation, 'Projekt Nord')
  const pdf = await json('list_files', { query: 'angebot' })
  assert.equal(pdf.files.length, 1)
  cleanup()
})

test('read_file: Text direkt, Bild als Bild, immer mit Pfad', async () => {
  const { call, cleanup, dir } = setup()
  const t = await call('read_file', { url: 'https://teams.microsoft.com/x/notiz.txt' })
  const info = JSON.parse(t.content[0].text!)
  assert.equal(info.text, 'Inhalt der Datei')
  assert.equal(info.saved_to, join(dir, 'notiz.txt'))
  const img = await call('read_file', { url: 'https://eu-api.asm.skype.com/v1/objects/0-weu-abc/views/imgo', conversation_id: '19:projekt@thread.v2' })
  assert.equal(img.content[1].type, 'image')
  assert.equal(JSON.parse(img.content[0].text!).name, 'bild.png')
  const bad = await call('read_file', { url: 'http://example.com/a' })
  assert.equal(bad.isError, true)
  cleanup()
})

test('get_call_history: alle Konten zusammen, neueste zuerst, nur verpasste', async () => {
  const { json, cleanup } = setup()
  const r = await json('get_call_history')
  assert.deepEqual(r.calls.map((c: { peer: string }) => c.peer), ['Anna Berg', 'Kassenwart', 'Bernd Klein'])
  const missed = await json('get_call_history', { missed_only: true })
  assert.deepEqual(missed.calls.map((c: { account: string }) => c.account), ['tim@firma.de', 'tim@verein.org'])
  cleanup()
})

test('get_call_history: Gespräch von bis und Zeitraum für die Zeiterfassung', async () => {
  const { json, cleanup } = setup()
  const r = await json('get_call_history', { since: new Date(NOW - 6 * H).toISOString(), until: new Date(NOW - 4 * H).toISOString() })
  // until schließt aus: der Anruf genau um NOW - 4 h fehlt
  assert.equal(r.calls.length, 1)
  const [c] = r.calls
  assert.equal(c.peer, 'Bernd Klein')
  assert.equal(c.from, localIsoOf(NOW - 5 * H + 5000))
  assert.equal(c.to, localIsoOf(NOW - 5 * H + 125_000))
  assert.equal(c.duration_sec, 120)
  // Verpasste Anrufe haben kein Gespräch
  const missed = await json('get_call_history', { missed_only: true })
  assert.equal(missed.calls[0].from, undefined)
  assert.equal(missed.calls[0].to, undefined)
  cleanup()
})

test('Cursor und Bild-URLs', () => {
  const c = encodeCursor('19:a@thread.v2', 'https://x/y?z=1')
  assert.equal(decodeCursor(c, '19:a@thread.v2'), 'https://x/y?z=1')
  assert.throws(() => decodeCursor(c, '19:b@thread.v2'))
  assert.throws(() => decodeCursor('kaputt', '19:a@thread.v2'))
  // Emojis und fremde Bilder sind keine geteilten Bilder
  assert.deepEqual(imageUrls('<img src="https://statics.teams.cdn.office.net/emoji.png"><img src="https://evil.example/x.png">'), [])
})

test('Befehle für Claude Code und Codex', () => {
  const url = 'http://127.0.0.1:47311/mcp/abc123'
  assert.equal(mcpCommand('claude', 'plenum', url), "claude mcp add --transport http --scope user plenum 'http://127.0.0.1:47311/mcp/abc123'")
  assert.equal(mcpCommand('codex', 'plenum', url), "codex mcp add plenum --url 'http://127.0.0.1:47311/mcp/abc123'")
  assert.deepEqual(JSON.parse(mcpJsonConfig('plenum', url)), { mcpServers: { plenum: { type: 'http', url } } })
  assert.equal(mcpTomlConfig('plenum', url), `[mcp_servers.plenum]\nurl = "${url}"\n`)
})

test('HTTP: Schlüssel, Host- und Origin-Prüfung, JSON-RPC', async () => {
  const { protocol, dir, cleanup } = setup()
  const file = join(dir, 'mcp.json')
  const srv = new McpServer({ file, defaultPort: 0, name: 'plenum', protocol })
  assert.equal(srv.info().enabled, false)
  assert.equal(srv.info().url, undefined)
  const info = await srv.setEnabled(true)
  assert.ok(info.running)
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(saved.enabled, true)
  assert.match(saved.token, /^[0-9a-f]{48}$/)
  const url = info.url!
  const base = url.replace(/\/mcp\/.*/, '')
  const post = (u: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) })

  const init = await post(url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })
  assert.equal(init.status, 200)
  const ir = (await init.json()) as { result: { protocolVersion: string; capabilities: { tools: object }; serverInfo: { name: string } } }
  assert.equal(ir.result.protocolVersion, '2025-06-18')
  assert.equal(ir.result.serverInfo.name, 'plenum')

  assert.equal((await post(url, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202)
  assert.equal((await post(`${base}/mcp/falsch`, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 404)
  assert.equal((await post(`${base}/mcp`, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401)
  assert.equal((await post(`${base}/mcp`, { jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: `Bearer ${saved.token}` })).status, 200)
  assert.equal((await post(url, { jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' })).status, 403)
  assert.equal((await fetch(url)).status, 405)

  // Ein neuer Schlüssel sperrt die alte Adresse
  const fresh = await srv.resetToken()
  assert.equal((await post(url, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 404)
  assert.equal((await post(fresh.url!, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 200)

  // Schnelles Aus und Ein und Aus lässt keinen Listener zurück
  void srv.setEnabled(false)
  void srv.setEnabled(true)
  await srv.setEnabled(false)
  assert.equal(srv.info().running, false)
  await assert.rejects(post(fresh.url!, { jsonrpc: '2.0', id: 1, method: 'ping' }))
  cleanup()
})

test('list_mail: Posteingang aller Konten, neueste zuerst, ältere über next_until', async () => {
  const { json, cleanup } = setup()
  const r = await json('list_mail')
  assert.deepEqual(r.mails.map((m: { message_id: string }) => m.message_id), ['m1', 'v1', 'm2'])
  assert.equal(r.mails[0].from, 'Kim Fabrik <kim@fabrikam.de>')
  assert.equal(r.mails[0].folder, 'Posteingang')
  assert.equal(r.mails[0].unread, true)
  assert.equal(r.mails[0].attachments, true)
  assert.equal(r.mails[1].account, 'tim@verein.org')
  assert.equal(r.more, undefined)
  assert.match(r.warnings[0], /alt@firma\.de: nicht verbunden/)
  const page = await json('list_mail', { account: 'tim@firma.de', limit: 1 })
  assert.deepEqual(page.mails.map((m: { message_id: string }) => m.message_id), ['m1'])
  assert.equal(page.more, true)
  const next = await json('list_mail', { account: 'tim@firma.de', limit: 1, until: page.next_until })
  assert.deepEqual(next.mails.map((m: { message_id: string }) => m.message_id), ['m2'])
  const unread = await json('list_mail', { unread_only: true })
  assert.deepEqual(unread.mails.map((m: { message_id: string }) => m.message_id), ['m1'])
  cleanup()
})

test('list_mail: Ordner per Name, Standardname oder all, unbekannter Ordner mit Liste', async () => {
  const { json, call, cleanup } = setup()
  const proj = await json('list_mail', { account: 'a1', folder: 'projekte' })
  assert.deepEqual(proj.mails.map((m: { message_id: string; folder: string }) => [m.message_id, m.folder]), [['m3', 'Projekte']])
  const sent = await json('list_mail', { account: 'a1', folder: 'sentitems' })
  assert.deepEqual(sent.mails.map((m: { message_id: string }) => m.message_id), ['m4'])
  const all = await json('list_mail', { account: 'a1', folder: 'all' })
  assert.deepEqual(all.mails.map((m: { folder: string }) => m.folder), ['Posteingang', 'Gesendete Elemente', 'Posteingang', 'Projekte'])
  const bad = await call('list_mail', { account: 'a1', folder: 'Gibtsnicht' })
  assert.ok(!bad.isError)
  assert.match(JSON.parse(bad.content[0].text!).errors[0], /Kein Ordner „Gibtsnicht“. Vorhanden: Posteingang, Gesendete Elemente, Projekte/)
  cleanup()
})

test('search_mail: ganzes Postfach, Zeitraum genau zugeschnitten', async () => {
  const { json, call, cleanup } = setup()
  assert.match((await call('search_mail', { query: 'subject:"Angebot Nord"' })).content[0].text!, /Feldwerte in Anführungszeichen/)
  const r = await json('search_mail', { query: 'angebot' })
  assert.deepEqual(r.mails.map((m: { message_id: string; folder: string }) => [m.message_id, m.folder]), [
    ['m4', 'Gesendete Elemente'],
    ['m2', 'Posteingang']
  ])
  const since = await json('search_mail', { query: 'angebot', since: '2026-11-25T09:30:00+01:00' })
  assert.deepEqual(since.mails.map((m: { message_id: string }) => m.message_id), ['m4'])
  cleanup()
})

test('get_mail: Text, Empfänger, Anhänge; Konto wird gefunden', async () => {
  const { json, call, cleanup } = setup()
  const m = await json('get_mail', { message_id: 'm1' })
  assert.equal(m.account, 'tim@firma.de')
  assert.deepEqual(m.to, ['Tim <tim@firma.de>'])
  assert.deepEqual(m.cc, ['einkauf@firma.de'])
  assert.match(m.text, /^Liefertermin/)
  assert.deepEqual(m.attachments, [{ attachment_id: 'att1', name: 'Bestellung.csv', type: 'text/csv', size: 14 }])
  // Liegt nur im zweiten Konto
  const v = await json('get_mail', { message_id: 'v1' })
  assert.equal(v.account, 'tim@verein.org')
  assert.equal(v.text, 'Miete: 120 Euro')
  const missing = await call('get_mail', { message_id: 'nix' })
  assert.equal(missing.isError, true)
  assert.match(missing.content[0].text!, /in keinem Konto/)
  cleanup()
})

test('read_mail_attachment: Text direkt, mit Pfad', async () => {
  const { call, dir, cleanup } = setup()
  const r = await call('read_mail_attachment', { message_id: 'm1', attachment_id: 'att1' })
  const info = JSON.parse(r.content[0].text!)
  assert.equal(info.text, 'Pos;Menge\n1;5')
  assert.equal(info.saved_to, join(dir, 'Bestellung.csv'))
  cleanup()
})

// Werkzeuge mit eigenen Konten, für Fälle, die setup() nicht abdeckt
function mailCall(accounts: McpAccount[]) {
  const tools = createTools({ accounts: () => accounts, saveFile: async (n) => n, now: () => NOW })
  const protocol = new McpProtocol({ name: 'plenum', title: 'Plenum', version: '0.1.0', instructions: 'x' }, tools)
  return async (name: string, args: Record<string, unknown>) => {
    const res = (await protocol.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })) as {
      result: { content: { text: string }[]; isError?: boolean }
    }
    assert.ok(!res.result.isError, res.result.content[0].text)
    return JSON.parse(res.result.content[0].text)
  }
}

const ids = (r: { mails: { message_id: string }[] }) => r.mails.map((m) => m.message_id)

test('search_mail: lehnt Exchange den Zeitraum ab, wird ohne gesucht und lokal zugeschnitten', async () => {
  const queries: MailQuery[] = []
  const a = fakeAccount(
    {
      id: 'a1',
      upn: 'tim@firma.de',
      chats: [],
      messages: {},
      rejectKqlRange: true,
      mails: [mail('m1', 1, { subject: 'Angebot neu' }), mail('m2', 48, { subject: 'Angebot alt' })]
    },
    [],
    queries
  )
  const r = await mailCall([a])('search_mail', { query: 'angebot', since: '2026-11-25' })
  assert.deepEqual(ids(r), ['m1'])
  assert.deepEqual(queries.map((q) => !!q.since), [true, false])
})

test('search_mail: liest weitere Seiten, wenn der Filter eine Seite leert', async () => {
  const read = Array.from({ length: 12 }, (_, i) => mail(`r${i}`, i + 1, { subject: 'Angebot' }))
  const a = fakeAccount({ id: 'a1', upn: 'tim@firma.de', chats: [], messages: {}, mails: [...read, mail('u1', 20, { subject: 'Angebot', isRead: false })] })
  const r = await mailCall([a])('search_mail', { query: 'angebot', unread_only: true, limit: 5 })
  assert.deepEqual(ids(r), ['u1'])
  assert.equal(r.more, undefined)
  // Scheitert eine Folgeseite, bleibt, was schon gefunden war
  const b = fakeAccount({ id: 'a1', upn: 'tim@firma.de', chats: [], messages: {}, failNextPage: true, mails: [mail('u0', 0.5, { subject: 'Angebot', isRead: false }), ...read] })
  const partial = await mailCall([b])('search_mail', { query: 'angebot', unread_only: true, limit: 5 })
  assert.deepEqual(ids(partial), ['u0'])
  assert.equal(partial.more, true)
  assert.match(partial.errors[0], /Zu viele Anfragen/)
  // Mehr Treffer als limit: kein next_until (Exchange sortiert die Suche nach Sendezeit), aber ein Hinweis
  const many = await mailCall([a])('search_mail', { query: 'angebot', limit: 5 })
  assert.equal(many.more, true)
  assert.equal(many.next_until, undefined)
  assert.match(many.warnings[0], /enger fassen/)
})

test('list_mail: Mails derselben Sekunde im selben Postfach gehen beim Blättern nicht verloren', async () => {
  const folders: MailFolder[] = [{ id: 'f-inbox', name: 'Posteingang', kind: 'inbox', unread: 0, total: 3 }]
  const a = fakeAccount({ id: 'a1', upn: 'tim@firma.de', chats: [], messages: {}, folders, mails: [mail('m1', 1), mail('m2', 2), mail('m3', 2), mail('m4', 4)] })
  const call = mailCall([a])
  const seen: string[] = []
  let until: string | undefined
  for (let i = 0; i < 6; i++) {
    const r = await call('list_mail', { limit: 2, until })
    seen.push(...ids(r))
    until = r.next_until
    if (!until) break
  }
  assert.deepEqual([...new Set(seen)].sort(), ['m1', 'm2', 'm3', 'm4'])
  // Mehr Mails in einer Sekunde als limit: kein next_until, das dieselbe Seite wiederholen würde
  const first = await call('list_mail', { limit: 1, until: localIsoOf(NOW - 1.5 * H) })
  assert.deepEqual(ids(first), ['m2'])
  const stuck = await call('list_mail', { limit: 1, until: first.next_until })
  assert.equal(stuck.next_until, undefined)
  assert.match(stuck.warnings[0], /until früher setzen/)
})

test('list_mail: next_until überspringt keine Mail derselben Sekunde aus einem anderen Konto', async () => {
  const inbox = { folderId: 'f-inbox' }
  const folders: MailFolder[] = [{ id: 'f-inbox', name: 'Posteingang', kind: 'inbox', unread: 0, total: 2 }]
  const a = fakeAccount({ id: 'a1', upn: 'tim@firma.de', chats: [], messages: {}, folders, mails: [mail('m1', 1, inbox), mail('m2', 3, inbox)] })
  const b = fakeAccount({ id: 'b2', upn: 'tim@verein.org', chats: [], messages: {}, folders, mails: [mail('v1', 3, inbox)] })
  const call = mailCall([a, b])
  const first = await call('list_mail', { limit: 2 })
  assert.deepEqual(ids(first), ['m1', 'm2'])
  assert.equal(first.more, true)
  const second = await call('list_mail', { limit: 2, until: first.next_until })
  assert.deepEqual(ids(second).sort(), ['m2', 'v1'])
  assert.equal(second.more, undefined)
})

test('Mail: Gastkonten mit demselben Heimatpostfach zählen einmal, ihr 404 verschwindet', async () => {
  const folders: MailFolder[] = [{ id: 'f-inbox', name: 'Posteingang', kind: 'inbox', unread: 1, total: 2 }]
  const mails = [mail('m1', 1, { subject: 'Angebot' }), mail('m2', 2, { subject: 'Angebot' })]
  const home = fakeAccount({ id: 'a1', upn: 'tim@firma.de', chats: [], messages: {}, folders, mails })
  const guest = fakeAccount({ id: 'a1-gast', upn: 'tim@firma.de', chats: [], messages: {}, folders, mails })
  // Gastmandant ohne Postfach: Exchange antwortet 404
  const broken = fakeAccount({ id: 'a1-gast2', upn: 'tim@firma.de', chats: [], messages: {}, mails: [] })
  broken.mailFolders = async () => {
    throw Object.assign(new Error('outlook 404'), { status: 404 })
  }
  broken.mailQuery = broken.mailFolders as never
  const call = mailCall([home, guest, broken])
  const f = await call('list_mail_folders', {})
  assert.equal(f.folders.length, 1)
  assert.equal(f.errors, undefined)
  const l = await call('list_mail', {})
  assert.deepEqual(ids(l), ['m1', 'm2'])
  assert.equal(l.errors, undefined)
  const s = await call('search_mail', { query: 'angebot', limit: 1 })
  assert.deepEqual(ids(s), ['m1'])
})

function oooSetup(accounts: McpAccount[]) {
  const protocol = new McpProtocol({ name: 'plenum', title: 'Plenum', version: '0.1.0', instructions: 'x' }, createTools({ accounts: () => accounts, saveFile: async (n) => n, now: () => NOW }))
  return async (name: string, args: Record<string, unknown>) => {
    const res = (await protocol.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })) as {
      result: { content: { text: string }[]; isError?: boolean }
    }
    return { error: res.result.isError ? res.result.content[0].text : undefined, data: res.result.isError ? undefined : JSON.parse(res.result.content[0].text) }
  }
}

test('set_out_of_office: halber Tag ab 15 Uhr, Text als HTML, Gastmandanten ausgelassen', async () => {
  const log: string[] = []
  const work = fakeAccount({ id: 'a1', upn: 'tim@firma.de', chats: [], messages: {} }, log)
  const guest = fakeAccount({ id: 'a1-g', upn: 'tim@firma.de', parentId: 'a1', chats: [], messages: {} }, log)
  const call = oooSetup([work, guest])
  const r = await call('set_out_of_office', { enabled: true, start: '15:00', end: '2026-11-26T08:00:00+01:00', message: 'Heute ab 15 Uhr nicht da.\nMorgen wieder.' })
  assert.equal(r.error, undefined)
  assert.deepEqual(log, ['ooo:a1'])
  const [o] = r.data.out_of_office
  assert.equal(o.account, 'tim@firma.de')
  assert.equal(o.status, 'scheduled')
  assert.equal(o.state, 'planned')
  assert.equal(o.start, '2026-11-25T15:00:00+01:00')
  assert.equal(o.end, '2026-11-26T08:00:00+01:00')
  assert.equal(o.message, 'Heute ab 15 Uhr nicht da.\nMorgen wieder.')
  const saved = await work.outOfOffice()
  assert.equal(saved.internalMessage, '<div>Heute ab 15 Uhr nicht da.</div><div>Morgen wieder.</div>')
  assert.equal(saved.externalAudience, 'none')
})

test('set_out_of_office: ohne Zeitraum dauerhaft an, aus behält die Texte, Fehler bei unklaren Zeiten', async () => {
  const ooo: OutOfOffice = { status: 'disabled', internalMessage: '<p>Urlaub</p>', externalMessage: '', externalAudience: 'none' }
  const work = fakeAccount({ id: 'a1', upn: 'tim@firma.de', chats: [], messages: {}, ooo })
  const call = oooSetup([work])
  const on = await call('set_out_of_office', { enabled: true, external_audience: 'all' })
  assert.equal(on.data.out_of_office[0].status, 'alwaysEnabled')
  assert.equal(on.data.out_of_office[0].state, 'on')
  // Nach außen neu eingeschaltet ohne eigenen Text: der vorhandene interne bleibt, extern bleibt leer
  assert.equal((await work.outOfOffice()).internalMessage, '<p>Urlaub</p>')
  const off = await call('set_out_of_office', { enabled: false })
  assert.equal(off.data.out_of_office[0].state, 'off')
  assert.equal((await work.outOfOffice()).internalMessage, '<p>Urlaub</p>')
  assert.match((await call('set_out_of_office', { enabled: true, start: '15:00' })).error!, /end/)
  assert.match((await call('set_out_of_office', { enabled: true, end: '2026-11-25T10:00:00+01:00' })).error!, /end muss nach start/)
  assert.match((await call('set_out_of_office', { enabled: false, end: '2026-11-26' })).error!, /enabled: true/)
  assert.match((await call('set_out_of_office', { enabled: true, external_audience: 'jeder' })).error!, /external_audience/)
  assert.match((await call('set_out_of_office', { enabled: true, start: '15:60', end: '2026-11-26' })).error!, /keine Uhrzeit/)
  // Ein falscher account-Wert gilt nie als „alle Konten“
  for (const account of ['', ['a1']]) assert.match((await call('set_out_of_office', { enabled: false, account })).error!, /account/)
})

test('set_out_of_office: eine gespeicherte Antwort nach außen bleibt, neue nur ohne gespeicherte', async () => {
  const ooo: OutOfOffice = { status: 'disabled', internalMessage: '', externalMessage: '<div>Extern</div>', externalAudience: 'none' }
  const work = fakeAccount({ id: 'a1', upn: 'tim@firma.de', chats: [], messages: {}, ooo })
  const call = oooSetup([work])
  await call('set_out_of_office', { enabled: true, message: 'Intern', external_audience: 'all' })
  assert.equal((await work.outOfOffice()).externalMessage, '<div>Extern</div>')
  const empty = fakeAccount({ id: 'b1', upn: 'tim@verein.org', chats: [], messages: {} })
  await oooSetup([empty])('set_out_of_office', { enabled: true, message: 'Intern', external_audience: 'all' })
  assert.equal((await empty.outOfOffice()).externalMessage, '<div>Intern</div>')
  // Schon an nach außen, aber ohne Text: bleibt leer
  const on = fakeAccount({ id: 'c1', upn: 'tim@firma.de', chats: [], messages: {}, ooo: { status: 'disabled', internalMessage: '', externalMessage: '', externalAudience: 'all' } })
  await oooSetup([on])('set_out_of_office', { enabled: true, message: 'Intern' })
  assert.equal((await on.outOfOffice()).externalMessage, '')
  // Ein Bild als einzige gespeicherte Antwort bleibt, auch wenn der Aufruf nach außen einschaltet
  const logo = fakeAccount({ id: 'd1', upn: 'tim@firma.de', chats: [], messages: {}, ooo: { status: 'disabled', internalMessage: '', externalMessage: '<img src="cid:logo">', externalAudience: 'none' } })
  await oooSetup([logo])('set_out_of_office', { enabled: true, message: 'Intern', external_audience: 'all' })
  assert.equal((await logo.outOfOffice()).externalMessage, '<img src="cid:logo">')
})

test('get_out_of_office: abgelaufener Zeitraum heißt expired', async () => {
  const ooo: OutOfOffice = { status: 'scheduled', start: NOW - 48 * H, end: NOW - 24 * H, internalMessage: '<div>Bin weg</div>', externalMessage: '', externalAudience: 'none' }
  const call = oooSetup([fakeAccount({ id: 'a1', upn: 'tim@firma.de', chats: [], messages: {}, ooo })])
  const r = await call('get_out_of_office', {})
  assert.equal(r.data.out_of_office[0].state, 'expired')
  assert.equal(r.data.out_of_office[0].message, 'Bin weg')
})

test('list_drive_locations: OneDrive, Teams und Websites je Hauptkonto, Gastmandanten nicht', async () => {
  const { json, cleanup } = setup()
  const r = await json('list_drive_locations')
  assert.deepEqual(
    r.locations.map((l: any) => l.account),
    ['tim@firma.de', 'tim@verein.org']
  )
  assert.deepEqual(r.locations[0].places, ['onedrive', 'recent', 'shared'])
  assert.deepEqual(r.locations[0].teams, [{ team_id: 'g-a1', name: 'Vertrieb' }])
  assert.deepEqual(r.locations[0].sites, [{ site_id: 's-a1', name: 'Intranet', web_url: 'https://firma.sharepoint.com/sites/intranet' }])
  assert.match(r.warnings[0], /alt@firma\.de: nicht verbunden/)
  cleanup()
})

test('list_drive_folder: Ordner seitenweise, Folgeseite nur über den cursor', async () => {
  const { json, call, log, cleanup } = setup()
  // Mehrere Hauptkonten: beim eigenen OneDrive muss das Konto genannt sein
  const ambiguous = await call('list_drive_folder')
  assert.equal(ambiguous.isError, true)
  assert.match(ambiguous.content[0].text!, /Gib account an/)

  const first = await json('list_drive_folder', { account: 'tim@firma.de' })
  assert.equal(first.account, 'tim@firma.de')
  assert.deepEqual(first.items[0], { name: 'Angebote', type: 'folder', drive_id: 'b!a1', item_id: 'D1', size: 10, items: 1, modified: localIsoOf(NOW - H), modified_by: 'Anna Berg' })
  assert.equal(first.items[1].type, 'file')
  // Der cursor verrät die Graph-Adresse nicht
  assert.ok(first.next_cursor && !first.next_cursor.includes('graph'))
  const second = await json('list_drive_folder', { cursor: first.next_cursor })
  assert.deepEqual(second.items.map((i: any) => i.name), ['Zweite Seite.txt'])
  assert.equal(second.next_cursor, undefined)
  const forged = await call('list_drive_folder', { cursor: 'https://graph.microsoft.com/v1.0/me/messages' })
  assert.equal(forged.isError, true)

  // Unterordner: ohne account wird jedes Hauptkonto probiert, bis eins den Ordner kennt
  log.length = 0
  const sub = await json('list_drive_folder', { drive_id: 'b!b2', folder_id: 'D1' })
  assert.equal(sub.account, 'tim@verein.org')
  assert.deepEqual(log, ['drive:a1:folder', 'drive:b2:folder'])
  assert.equal(sub.items[0].location, 'Angebote')

  // Kanal: das Konto kommt aus dem Kanal
  const ch = await json('list_drive_folder', { channel_id: '19:allg@thread.tacv2' })
  assert.equal(ch.account, 'tim@firma.de')
  assert.deepEqual(ch.folder, { drive_id: 'b!a1', folder_id: 'CH', name: 'Allgemein' })
  assert.equal((await json('list_drive_folder', { team_id: 'g-a1' })).items[0].name, 'Allgemein')

  const both = await call('list_drive_folder', { place: 'recent', team_id: 'g-a1' })
  assert.equal(both.isError, true)
  const missing = await call('list_drive_folder', { drive_id: 'b!fremd' })
  assert.equal(missing.isError, true)
  assert.match(missing.content[0].text!, /Nicht gefunden/)
  cleanup()
})

test('list_drive_folder: Kanal über das Hauptkonto, auch wenn ein Gast ihn kennt', async () => {
  const log: string[] = []
  const team: Team = { id: 't', displayName: 'Team', unread: false, channels: [{ id: '19:k@thread.tacv2', teamId: 't', displayName: 'K', isGeneral: true, unread: false }] }
  const guest = fakeAccount({ id: 'g3', upn: 'tim@firma.de', parentId: 'a1', drive: true, chats: [], teams: [team], messages: {} }, log)
  const main = fakeAccount({ id: 'a1', upn: 'tim@firma.de', drive: true, chats: [], teams: [team], messages: {} }, log)
  const tools = createTools({ accounts: () => [guest, main], saveFile: async (n) => n, now: () => NOW })
  const t = tools.find((x) => x.name === 'list_drive_folder')!
  await assert.rejects(t.run({ channel_id: '19:k@thread.tacv2' }), /Nicht gefunden/)
  assert.deepEqual(log, ['drive:a1:channel'])
  await assert.rejects(t.run({ channel_id: '19:unbekannt@thread.tacv2' }), /in keinem Hauptkonto/)
})

test('read_file: große Dateien als Strom direkt in die Datei', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-stream-'))
  const MB = 1024 * 1024
  const stream = async function* (count: number, part: Uint8Array) {
    for (let i = 0; i < count; i++) yield part
  }
  const a = fakeAccount({ id: 'a1', upn: 'tim@firma.de', drive: true, chats: [], messages: {} })
  a.driveFile = async (_drive, itemId) => {
    if (itemId === 'video') return { name: 'Aufnahme.mp4', contentType: 'video/mp4', data: stream(20, new Uint8Array(MB)) }
    if (itemId === 'log') return { name: 'server.log', contentType: 'text/plain', data: stream(6, new Uint8Array(MB).fill(65)) }
    return { name: 'foto.png', contentType: 'image/png', data: stream(2, new Uint8Array([137, 80, 78, 71])) }
  }
  const saveFile = async (name: string, data: Uint8Array | AsyncIterable<Uint8Array>) => {
    const path = join(dir, name)
    await writeFile(path, data)
    return path
  }
  const read = createTools({ accounts: () => [a], saveFile, now: () => NOW }).find((x) => x.name === 'read_file')!
  const run = async (item_id: string) => (await read.run({ drive_id: 'b!a1', item_id })) as { content: { type: string; text?: string; data?: string }[] }

  const video = JSON.parse((await run('video')).content[0].text!)
  assert.equal(video.size, 20 * MB)
  assert.equal(statSync(video.saved_to).size, 20 * MB)
  assert.match(video.note, /Binärdatei/)

  // Text: nur der Anfang kommt zurück, mit Hinweis auf die ganze Datei
  const log = JSON.parse((await run('log')).content[0].text!)
  assert.equal(log.size, 6 * MB)
  assert.equal(statSync(log.saved_to).size, 6 * MB)
  assert.match(log.text, /^A{200000} … \[gekürzt, die ganze Datei liegt unter saved_to\]$/)

  const img = (await run('bild')).content
  assert.equal(img[1].type, 'image')
  assert.deepEqual([...Buffer.from(img[1].data!, 'base64')], [137, 80, 78, 71, 137, 80, 78, 71])
  rmSync(dir, { recursive: true, force: true })
})

test('search_drive: ohne Microsoft Search mit Hinweis', async () => {
  const a = fakeAccount({ id: 'a1', upn: 'tim@firma.de', drive: true, chats: [], messages: {} })
  a.listDrive = async () => ({ items: [], onlyMine: true })
  const tools = createTools({ accounts: () => [a], saveFile: async (n) => n, now: () => NOW })
  const r = (await tools.find((x) => x.name === 'search_drive')!.run({ query: 'x' })) as any
  assert.match(r.warnings[0], /nur in den Dateinamen im eigenen OneDrive/)
})

test('search_drive: Treffer aller Hauptkonten mit Fundstelle', async () => {
  const { json, log, cleanup } = setup()
  const r = await json('search_drive', { query: 'Liefertermin' })
  assert.deepEqual(
    r.hits.map((h: any) => [h.account, h.name, h.snippet, h.location]),
    [
      ['tim@firma.de', 'Treffer a1.docx', 'Liefertermin Liefertermin', 'Vertrieb › Dokumente'],
      ['tim@verein.org', 'Treffer b2.docx', 'Liefertermin Liefertermin', 'Vertrieb › Dokumente']
    ]
  )
  assert.equal(r.more, true)
  // Der Gastmandant sucht nicht mit
  assert.ok(!log.some((l) => l.startsWith('drive:g3')))
  const one = await json('search_drive', { query: 'x', account: 'tim@verein.org' })
  assert.deepEqual(one.hits.map((h: any) => h.item_id), ['S-b2'])
  cleanup()
})

test('read_file: Datei aus OneDrive per drive_id, Word als PDF', async () => {
  const { call, log, dir, cleanup } = setup()
  const doc = await call('read_file', { drive_id: 'b!a1', item_id: 'F-doc' })
  const info = JSON.parse(doc.content[0].text!)
  assert.equal(info.name, 'Angebot Nord.pdf')
  assert.equal(info.converted_from, 'Angebot Nord.docx')
  assert.equal(info.type, 'application/pdf')
  assert.equal(info.saved_to, join(dir, 'Angebot Nord.pdf'))
  assert.match(info.note, /Binärdatei/)
  assert.ok(log.includes('file:a1:F-doc:auto'))

  const txt = await call('read_file', { drive_id: 'b!b2', item_id: 'F-txt', format: 'original' })
  assert.equal(JSON.parse(txt.content[0].text!).text, 'Liefertermin 3.12.')
  assert.deepEqual(log.filter((l) => l.startsWith('file:') && l.includes('F-txt')), ['file:a1:F-txt:original', 'file:b2:F-txt:original'])

  // Office im Original ist eine Binärdatei, kein Text (der MIME-Typ enthält „openxmlformats“)
  const orig = JSON.parse((await call('read_file', { drive_id: 'b!a1', item_id: 'F-doc', format: 'original' })).content[0].text!)
  assert.equal(orig.text, undefined)
  assert.match(orig.note, /Binärdatei/)

  // Der 403 des eigenen Mandanten zählt, nicht der 404 des anderen Kontos
  const denied = await call('read_file', { drive_id: 'b!a1', item_id: 'F-403' })
  assert.equal(denied.isError, true)
  assert.match(denied.content[0].text!, /HTTP 403\)\. Vielleicht erlaubt der Mandant diese Datei nur im Browser/)

  for (const args of [{ drive_id: 'b!a1' }, { drive_id: 'b!a1', item_id: 'F-doc', format: 'docx' }, {}]) {
    const bad = await call('read_file', args)
    assert.equal(bad.isError, true)
  }
  cleanup()
})

// ---------- Verlauf mit einer Person ----------

// Laut Mitschrift soll Tim Anna zurückrufen. Danach schreibt Anna im Chat, dass sich das erledigt hat.
interface TimelineExtra {
  chats?: ChatSummary[]
  messages?: Record<string, Message[]>
  calls?: CallLogEntry[]
  notes?: CallNoteInfo[]
  // people: im Speicher, profiles: erst über das Verzeichnis
  people?: Record<string, { displayName: string; email: string }>
  profiles?: Record<string, { displayName: string; email: string }>
}

function timelineSetup(extra: TimelineExtra = {}) {
  const queries: MailQuery[] = []
  const done = 'Hat sich erledigt, du musst nicht mehr zurückrufen'
  const base = fakeAccount(
    {
      id: 'a1',
      upn: 'tim@firma.de',
      chats: [
        chat('19:anna_tim@unq.gbl.spaces', 'Anna Berg', 1, {
          kind: 'oneOnOne',
          members: ['8:orgid:anna'],
          lastMessage: { id: '1', from: '8:orgid:anna', fromName: 'Anna Berg', text: done, time: NOW - H, isMine: false }
        }),
        chat('19:bernd_tim@unq.gbl.spaces', 'Bernd Klein', 1, { kind: 'oneOnOne', members: ['8:orgid:bernd'] }),
        chat('19:projekt@thread.v2', 'Projekt Nord', 3),
        chat('19:einkauf@thread.v2', 'Einkauf', 48, { members: ['8:orgid:anna2'], memberNames: { '8:orgid:anna2': 'Anna Schmidt' } }),
        chat('19:termin@thread.v2', 'Abstimmung', 200, { kind: 'meeting', members: ['8:orgid:anna'] }),
        ...(extra.chats ?? [])
      ],
      messages: {
        '19:anna_tim@unq.gbl.spaces': [msg(1, '8:orgid:anna', done), msg(31 * 24, '8:orgid:anna', 'Vor einem Monat')],
        '19:bernd_tim@unq.gbl.spaces': [msg(1, '8:orgid:bernd', 'Nur Bernd')],
        // Annas Nachricht liegt hinter 250 neueren von Bernd, also auf der zweiten Seite
        '19:projekt@thread.v2': [
          msg(3, '8:orgid:me', 'Ich melde mich bei Anna'),
          msg(4, '8:orgid:anna', 'Anna im Gruppenchat'),
          msg(5, '8:orgid:bernd', 'Bernd im Gruppenchat'),
          ...Array.from({ length: 250 }, (_, i) => msg(1000 + i, '8:orgid:bernd', `Bernd ${i}`, { time: NOW - 3.5 * H + i * 10_000 }))
        ],
        ...extra.messages
      },
      calls: [
        { id: 'c1', time: NOW - 6 * H, direction: 'incoming', state: 'accepted', connectedAt: NOW - 6 * H, endedAt: NOW - 6 * H + 600_000, durationSec: 600, peerMri: '8:orgid:anna' },
        { id: 'c2', time: NOW - 5 * H, direction: 'outgoing', state: 'missed', peerMri: '8:orgid:bernd' },
        // Gruppenanruf: Gegenüber ist Bernd, Anna war dabei
        { id: 'c3', time: NOW - 7 * H, direction: 'outgoing', state: 'accepted', durationSec: 300, peerMri: '8:orgid:bernd', participants: ['8:orgid:bernd', '8:orgid:anna'] },
        ...(extra.calls ?? [])
      ],
      folders: [{ id: 'f-inbox', name: 'Posteingang', kind: 'inbox', unread: 0, total: 2 }],
      mails: [mail('m-anna', 2, { subject: 'Angebot', from: { name: 'Anna Berg', address: 'anna@firma.de' } }), mail('m-kim', 2.5, { subject: 'Lieferung' })]
    },
    [],
    queries
  )
  const event = (id: string, start: number, extra: Partial<CalendarEvent>): CalendarEvent => ({ id, subject: id, start, end: start + H, isAllDay: false, isOnlineMeeting: true, ...extra })
  const account: McpAccount = {
    ...base,
    person: (mri) => {
      const p = { '8:orgid:anna': { displayName: 'Anna Berg', email: 'anna@firma.de' }, ...extra.people }[mri]
      return p && { mri, ...p }
    },
    profile: async (mri) => {
      const p = { '8:orgid:anna': { displayName: 'Anna Berg', email: 'anna@firma.de' }, ...extra.people, ...extra.profiles }[mri]
      return p && { mri, ...p }
    },
    // Wie der Kalenderdienst: Termine, die den Zeitraum berühren
    calendar: async (start, end) =>
      [
        event('Planung', NOW + 24 * H, { attendees: [{ name: 'Anna Berg', email: 'anna@firma.de', type: 'required', response: 'accepted' }] }),
        // Ohne Teilnehmerliste (mt-v2.1): Anna steht im Chat der Besprechung
        event('Abstimmung', NOW - 200 * H, { threadId: '19:termin@thread.v2' }),
        event('Mit Bernd', NOW + 2 * H, { organizer: 'Bernd Klein' })
      ].filter((e) => e.end > start && e.start < end)
  }
  const note = (id: string, peerMri: string, participants: string[], start: number, tasks: string[]): CallNoteInfo => ({
    id,
    accountId: 'a1',
    kind: 'call',
    title: participants[0],
    peerMri,
    start,
    end: start + 600_000,
    participants,
    status: 'done',
    summary: { overview: 'Rückruf besprochen', points: [], decisions: [], tasks },
    lines: 12
  })
  const notes = [
    note('n1', '8:orgid:anna', ['Anna Berg'], NOW - 6 * H, ['Tim ruft Anna morgen zurück']),
    note('n2', '8:orgid:bernd', ['Bernd Klein'], NOW - 5 * H, ['Bernd schickt das Angebot']),
    ...(extra.notes ?? []).map((n) => note(n.id, n.peerMri!, n.participants, n.start, n.summary?.tasks ?? []))
  ]
  const tools = createTools({ accounts: () => [account], saveFile: async (n) => n, now: () => NOW, callNotes: () => ({ list: () => notes, get: () => null }) })
  const protocol = new McpProtocol({ name: 'plenum', title: 'Plenum', version: '0.1.0', instructions: 'x' }, tools)
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    ((await protocol.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })) as { result: { content: { text?: string }[]; isError?: boolean } }).result
  const json = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await call(name, args)
    assert.ok(!r.isError, r.content[0].text)
    return JSON.parse(r.content[0].text!)
  }
  return { call, json, queries, done }
}

test('get_person_timeline: Chats, Mails, Anrufe, Mitschriften und Termine mit einer Person, das Neueste unten', async () => {
  const { json, queries, done } = timelineSetup()
  const r = await json('get_person_timeline', { person: 'Anna Berg' })
  assert.deepEqual(r.person, { name: 'Anna Berg', emails: ['anna@firma.de'], ids: ['8:orgid:anna'] })
  const rows = r.timeline.map((e: Record<string, unknown>) => [e.source, e.text ?? e.subject ?? e.title ?? e.direction])
  assert.deepEqual(rows, [
    ['meeting', 'Abstimmung'],
    ['call', 'outgoing'],
    ['call', 'incoming'],
    ['call_note', 'Anna Berg'],
    ['chat', 'Anna im Gruppenchat'],
    ['chat', 'Ich melde mich bei Anna'],
    ['mail', 'Angebot'],
    ['chat', done],
    ['meeting', 'Planung']
  ])
  // Die Aufgabe aus der Mitschrift steht vor der Nachricht, die sie erledigt
  assert.deepEqual(r.timeline[3].summary.tasks, ['Tim ruft Anna morgen zurück'])
  assert.equal(r.timeline[7].conversation_id, '19:anna_tim@unq.gbl.spaces')
  assert.deepEqual(r.timeline[1].participants, ['Bernd Klein', 'Anna Berg'])
  assert.equal(r.timeline.at(-1).upcoming, true)
  assert.deepEqual(r.searched.chats, ['Anna Berg', 'Projekt Nord', 'Abstimmung'])
  assert.equal(r.searched.mail, true)
  assert.equal(r.searched.call_notes, true)
  assert.equal(queries.at(-1)?.search, 'participants:anna@firma.de')
  assert.equal(r.warnings, undefined)

  // Ab dem Ende des Anrufs, und nur die neuesten Einträge
  const after = await json('get_person_timeline', { person: '8:orgid:anna', since: new Date(NOW - 5 * H).toISOString(), limit: 2 })
  assert.deepEqual(after.timeline.map((e: { source: string }) => e.source), ['chat', 'meeting'])
  assert.equal(after.older_omitted, 3)
})

test('get_person_timeline: mehrdeutiger Name, unbekannte Person nur über den Namen', async () => {
  const { call, json, queries } = timelineSetup()
  const both = await call('get_person_timeline', { person: 'Anna' })
  assert.equal(both.isError, true)
  assert.match(both.content[0].text!, /passt auf mehrere Personen: .*Anna Berg <anna@firma\.de> \(id 8:orgid:anna\).*Anna Schmidt/)

  const kim = await json('get_person_timeline', { person: 'Kim Fabrik' })
  assert.match(kim.warnings[0], /nur nach dem Namen/)
  assert.equal(queries.at(-1)?.search, 'participants:kim participants:fabrik')
  assert.deepEqual(kim.timeline.map((e: { source: string; subject?: string }) => [e.source, e.subject]), [['mail', 'Lieferung']])
})

test('Anrufe und Mitschriften zeigen einen Chat, in dem danach noch geschrieben wurde', async () => {
  const { json, done } = timelineSetup()
  const calls = await json('get_call_history')
  const anna = calls.calls.find((c: { peer_id: string }) => c.peer_id === '8:orgid:anna')
  assert.equal(anna.later_chat.conversation_id, '19:anna_tim@unq.gbl.spaces')
  assert.equal(anna.later_chat.last_message.text, done)
  const notes = await json('get_call_notes')
  assert.equal(notes.notes.find((n: { note_id: string }) => n.note_id === 'n1').later_chat.last_message.from, 'Anna Berg')
  // Bernds Chat hat keine letzte Nachricht, nur eine späte Aktivität
  assert.equal(calls.calls.find((c: { peer_id: string }) => c.peer_id === '8:orgid:bernd' && c.state === 'missed').later_chat, undefined)
})

// Nach einem Anruf zählt Teams lastActivity ab der Anlage des Chats, die letzte Nachricht ist das Anrufereignis
test('get_person_timeline liest den 1:1-Chat auch, wenn der Anruf seine Aktivität verdeckt', async () => {
  const carla = '8:orgid:carla'
  const from = { fromName: 'Carla Weiss' }
  const { json } = timelineSetup({
    chats: [
      chat('19:carla_tim@unq.gbl.spaces', 'Carla Weiss', 40 * 24, {
        kind: 'oneOnOne',
        members: [carla],
        memberNames: { [carla]: 'Carla Weiss' },
        lastMessage: { id: 'e', from: carla, fromName: 'Carla Weiss', text: '', time: NOW - 2 * H, isMine: false, event: true }
      })
    ],
    messages: { '19:carla_tim@unq.gbl.spaces': [msg(2, carla, '', { ...from, kind: 'call', type: 'Event/Call' }), msg(3, carla, 'Kurze Frage zum Angebot', from)] },
    calls: [{ id: 'c4', time: NOW - 4 * H, direction: 'incoming', state: 'accepted', durationSec: 60, peerMri: carla }]
  })
  const r = await json('get_person_timeline', { person: 'Carla Weiss' })
  assert.deepEqual(
    r.timeline.map((e: { source: string; text?: string }) => [e.source, e.text]),
    [
      ['call', undefined],
      ['chat', 'Kurze Frage zum Angebot']
    ]
  )
  // Das Anrufereignis ist keine spätere Nachricht
  const calls = await json('get_call_history')
  assert.equal(calls.calls.find((c: { peer_id: string }) => c.peer_id === carla).later_chat, undefined)
})

test('get_person_timeline: Namensvettern mit eigener Adresse bleiben getrennt, dieselbe Adresse ist dieselbe Person', async () => {
  const other = '8:orgid:anna-andere'
  // Anna als Gast in einem anderen Mandanten: eigene id, gleiche Adresse
  const guest = '8:orgid:anna-gast'
  const { call, json, queries } = timelineSetup({
    chats: [
      chat('19:andere@unq.gbl.spaces', 'Anna Berg (Andere)', 2, { kind: 'oneOnOne', members: [other], memberNames: { [other]: 'Anna Berg' } }),
      chat('19:gast@thread.v2', 'Gastchat', 2, { members: [guest, '8:orgid:bernd'] })
    ],
    messages: {
      '19:andere@unq.gbl.spaces': [msg(2, other, 'Andere Anna', { fromName: 'Anna Berg' })],
      '19:gast@thread.v2': [msg(2, guest, 'Anna als Gast', { fromName: 'Anna Berg' }), msg(2.5, '8:orgid:bernd', 'Bernd als Gast')]
    },
    notes: [
      { ...({} as CallNoteInfo), id: 'n3', peerMri: other, participants: ['Anna Berg'], start: NOW - 3 * H },
      // Begann als 1:1 mit Bernd, dann kam Anna dazu
      { ...({} as CallNoteInfo), id: 'n4', peerMri: '8:orgid:bernd', participants: ['Bernd Klein', 'Anna Berg'], start: NOW - 2 * H }
    ],
    people: { [other]: { displayName: 'Anna Berg', email: 'a.berg@andere.de' }, [guest]: { displayName: 'Anna Berg', email: 'anna@firma.de' } },
    profiles: { '8:orgid:dora': { displayName: 'Dora Lang', email: 'dora@firma.de' } }
  })
  const texts = (r: { timeline: { text?: string }[] }) => r.timeline.map((e) => e.text).filter(Boolean)
  const byId = await json('get_person_timeline', { person: '8:orgid:anna' })
  assert.ok(!texts(byId).includes('Andere Anna'))
  assert.ok(!byId.searched.chats.includes('Anna Berg (Andere)'))
  assert.ok(texts(byId).includes('Anna als Gast'))
  assert.ok(!texts(byId).includes('Bernd als Gast'))
  assert.deepEqual(
    byId.timeline.filter((e: { source: string }) => e.source === 'call_note').map((e: { note_id: string }) => e.note_id),
    ['n1', 'n4']
  )
  const byMail = await json('get_person_timeline', { person: 'a.berg@andere.de' })
  assert.deepEqual(texts(byMail), ['Andere Anna'])
  const byName = await call('get_person_timeline', { person: 'Anna Berg' })
  assert.equal(byName.isError, true)
  assert.match(byName.content[0].text!, /Anna Berg <anna@firma\.de>.*Anna Berg <a\.berg@andere\.de>/)

  // Gleicher Name ohne bekannte Adresse: Ob es dieselbe Person ist, bleibt offen, also nachfragen
  const unsure = timelineSetup({ chats: [chat('19:ohne@unq.gbl.spaces', 'Anna Berg', 2, { kind: 'oneOnOne', members: ['8:orgid:anna-ohne'], memberNames: { '8:orgid:anna-ohne': 'Anna Berg' } })] })
  const both = await unsure.call('get_person_timeline', { person: 'Anna Berg' })
  assert.equal(both.isError, true)
  assert.match(both.content[0].text!, /id 8:orgid:anna\).*id 8:orgid:anna-ohne\)|id 8:orgid:anna-ohne\).*id 8:orgid:anna\)/)

  // id aus dem Verzeichnis, Profil noch nicht im Speicher: Die Adresse kommt nachgeladen
  const dora = await json('get_person_timeline', { person: '8:orgid:dora' })
  assert.equal(dora.person.name, 'Dora Lang')
  assert.equal(queries.at(-1)?.search, 'participants:dora@firma.de')
})
