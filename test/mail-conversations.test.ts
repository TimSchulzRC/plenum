import assert from 'node:assert/strict'
import { test } from 'node:test'
import { conversationMails, conversationMailsUrl, mapSummary } from '../src/main/engine/mail.ts'
import { conversationChildren, conversationKey, conversationRows, mayExpand } from '../src/renderer/src/lib/mail-conversations.ts'
import type { MailFolderKind, MailSummary } from '../src/shared/types.ts'

const at = (hhmm: string) => Date.parse(`2026-12-08T${hhmm}:00Z`)
const mail = (id: string, conversationId: string | undefined, hhmm: string, extra: Partial<MailSummary> = {}): MailSummary => ({
  id,
  accountId: 'a1',
  conversationId,
  subject: 'Angebot',
  to: [],
  preview: '',
  received: at(hhmm),
  isRead: true,
  isDraft: false,
  hasAttachments: false,
  importance: 'normal',
  flagged: false,
  ...extra
})

test('Liste: je Unterhaltung die neueste Mail als Zeile, die übrigen darin', () => {
  const items = [mail('m4', 'c1', '12:00'), mail('m3', 'c2', '11:00'), mail('m2', 'c1', '10:00'), mail('m1', undefined, '09:00'), mail('m0', 'c1', '08:00')]
  const { groups, hidden } = conversationRows(items)
  assert.deepEqual(
    [...groups].map(([k, list]) => [k, list.map((m) => m.id)]),
    [
      ['a1|m4', ['m4', 'm2', 'm0']],
      ['a1|m3', ['m3']]
    ]
  )
  assert.deepEqual([...hidden], ['a1|m2', 'a1|m0'])
  // Ohne Verlaufs-ID (iCloud) keine Gruppe, die Mail bleibt sichtbar
  assert.equal(groups.has('a1|m1'), false)
  assert.equal(hidden.has('a1|m1'), false)
})

test('Liste: gleiche Verlaufs-ID in zwei Konten sind zwei Unterhaltungen', () => {
  const items = [mail('x', 'c1', '12:00'), { ...mail('y', 'c1', '11:00'), accountId: 'a2' }]
  const { groups, hidden } = conversationRows(items)
  assert.equal(groups.size, 2)
  assert.equal(hidden.size, 0)
  assert.equal(conversationKey(items[1]), 'a2|c1')
})

test('Pfeil: mehrere geladene Mails, eigene Antwort oder Antwort-Betreff', () => {
  assert.equal(mayExpand([mail('a', 'c', '10:00'), mail('b', 'c', '09:00')]), true)
  assert.equal(mayExpand([mail('a', 'c', '10:00')]), false)
  assert.equal(mayExpand([mail('a', 'c', '10:00', { repliedAt: at('11:00') })]), true)
  for (const subject of ['AW: Angebot', 'RE: Angebot', 'Re:Angebot', 'WG: Angebot', 'Fwd: Angebot', 'SV: Angebot']) {
    assert.equal(mayExpand([mail('a', 'c', '10:00', { subject })]), true, subject)
  }
  assert.equal(mayExpand([mail('a', 'c', '10:00', { subject: 'Rechnung' })]), false)
  // Weiß der Server es besser, zählt seine Antwort
  assert.equal(mayExpand([mail('a', 'c', '10:00', { subject: 'AW: Angebot' })], [mail('a', 'c', '10:00')]), false)
  assert.equal(mayExpand([mail('a', 'c', '10:00')], [mail('a', 'c', '10:00'), mail('s', 'c', '09:30')]), true)
})

test('Aufgeklappt: alle anderen Mails, neueste zuerst, vom Server sonst aus der Liste', () => {
  const row = mail('m4', 'c1', '12:00')
  const group = [row, mail('m2', 'c1', '10:00')]
  assert.deepEqual(
    conversationChildren(row, group).map((m) => m.id),
    ['m2']
  )
  // Der Server kennt auch die eigene gesendete Antwort, die neuer sein kann als die Zeile
  const loaded = [mail('m2', 'c1', '10:00'), mail('s1', 'c1', '13:00', { folderId: 'SENT' }), row, mail('m0', 'c1', '08:00')]
  assert.deepEqual(
    conversationChildren(row, group, loaded).map((m) => m.id),
    ['s1', 'm2', 'm0']
  )
  // Mails aus der Liste bleiben, auch wenn der Server sie weglässt (Papierkorb), mit ihrem Stand in der Liste
  const trash = [row, mail('d1', 'c1', '09:00', { isRead: false })]
  assert.deepEqual(
    conversationChildren(row, trash, [row, mail('d1', 'c1', '09:00', { isRead: true }), mail('s1', 'c1', '13:00')]).map((m) => [m.id, m.isRead]),
    [
      ['s1', true],
      ['d1', false]
    ]
  )
  assert.deepEqual(
    conversationChildren(row, trash, [row]).map((m) => m.id),
    ['d1']
  )
})

test('Server: Mails der Unterhaltung über alle Ordner, ohne Papierkorb und Junk, neueste zuerst', () => {
  const kinds: Record<string, MailFolderKind> = { INBOX: 'inbox', SENT: 'sentitems', DEL: 'deleteditems', JUNK: 'junkemail' }
  const raw = [
    { id: 'a', conversationId: 'c1', subject: 'Angebot', receivedDateTime: '2026-12-08T09:00:00Z', parentFolderId: 'INBOX' },
    { id: 'b', conversationId: 'c1', subject: 'AW: Angebot', receivedDateTime: '2026-12-08T10:00:00Z', parentFolderId: 'SENT' },
    { id: 'c', conversationId: 'c1', subject: 'AW: Angebot', receivedDateTime: '2026-12-08T11:00:00Z', parentFolderId: 'DEL' },
    { id: 'd', conversationId: 'c1', subject: 'AW: Angebot', receivedDateTime: '2026-12-08T12:00:00Z', parentFolderId: 'JUNK' },
    // Unterordner: unbekannte Art, bleibt
    { id: 'e', conversationId: 'c1', subject: 'AW: Angebot', receivedDateTime: '2026-12-08T08:00:00Z', parentFolderId: 'PROJEKT' }
  ]
  const list = conversationMails(
    raw.map((m) => mapSummary(m, 'a1')),
    (id) => kinds[id]
  )
  assert.deepEqual(
    list.map((m) => [m.id, m.folderId]),
    [
      ['b', 'SENT'],
      ['a', 'INBOX'],
      ['e', 'PROJEKT']
    ]
  )
})

test('Server: Abfrage nach Verlaufs-ID mit Ordner, ohne Sortierung', () => {
  const graph = new URL(conversationMailsUrl('graph', "AAQ='x"))
  assert.equal(graph.pathname, '/v1.0/me/messages')
  assert.equal(graph.searchParams.get('$filter'), "conversationId eq 'AAQ=''x'")
  assert.match(graph.searchParams.get('$select') ?? '', /parentFolderId/)
  assert.match(graph.searchParams.get('$select') ?? '', /bodyPreview/)
  assert.equal(graph.searchParams.get('$orderby'), null)
  const outlook = new URL(conversationMailsUrl('outlook', 'AAQ='))
  assert.equal(outlook.searchParams.get('$filter'), "ConversationId eq 'AAQ='")
  assert.match(outlook.searchParams.get('$select') ?? '', /ParentFolderId/)
})
