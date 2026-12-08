import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isForwardSubject, mapReply, markReplied, replyUrl, sentSinceUrl, splitThread } from '../src/main/engine/mail.ts'
import { laterReplies, repliedLast, unsyncedSent } from '../src/renderer/src/lib/mail-replies.ts'
import type { MailReply, MailSummary, MailThread } from '../src/shared/types.ts'

const at = (hhmm: string) => Date.parse(`2026-12-08T${hhmm}:00Z`)
const iso = (hhmm: string) => `2026-12-08T${hhmm}:00Z`
const from = (address: string) => ({ emailAddress: { name: address.split('@')[0], address } })

test('Verlauf: eigene Mails aus „Gesendete Elemente“ oder mit eigener Adresse, ohne Entwürfe', () => {
  const items = [
    { id: 'a', from: from('kim@fabrikam.de'), sentDateTime: iso('09:00'), parentFolderId: 'INBOX' },
    { id: 'b', from: from('ich@contoso.com'), sentDateTime: iso('09:30'), parentFolderId: 'SENT' },
    // Mit Alias gesendet, aber in „Gesendete Elemente“
    { id: 'c', from: from('alias@contoso.com'), sentDateTime: iso('10:00'), parentFolderId: 'SENT' },
    // Eigene Adresse, in einen anderen Ordner verschoben
    { id: 'd', from: from('ICH@contoso.com'), sentDateTime: iso('10:30'), parentFolderId: 'ARCHIV' },
    { id: 'e', from: from('ich@contoso.com'), sentDateTime: iso('11:00'), parentFolderId: 'DRAFTS', isDraft: true }
  ]
  const { mine, others } = splitThread(items, { sentFolderId: 'SENT', address: 'ich@contoso.com' })
  assert.deepEqual(
    mine.map((m) => m.id),
    ['d', 'c', 'b']
  )
  assert.deepEqual(others, [at('09:00')])
  // Höchstens max, die neuesten
  assert.deepEqual(
    splitThread(items, { sentFolderId: 'SENT', address: 'ich@contoso.com' }, 1).mine.map((m) => m.id),
    ['d']
  )
})

test('Eigene Antwort: nur der neue Teil (uniqueBody), Graph und Outlook', () => {
  const r = mapReply({
    id: 'r1',
    from: from('ich@contoso.com'),
    toRecipients: [from('kim@fabrikam.de')],
    sentDateTime: iso('09:30'),
    uniqueBody: { contentType: 'html', content: '<p>Passt, danke!</p>' }
  })
  assert.deepEqual(r, {
    id: 'r1',
    from: { name: 'ich', address: 'ich@contoso.com' },
    to: [{ name: 'kim', address: 'kim@fabrikam.de' }],
    cc: [],
    sent: at('09:30'),
    bodyType: 'html',
    body: '<p>Passt, danke!</p>'
  })
  // Leeres uniqueBody (kommt bei echten Mails vor): ganzer Text, die Ansicht nimmt den obersten Teil
  const full = '<p>Ja, gern.</p><div id="appendonsend"></div><p>Von: Kim</p>'
  assert.equal(mapReply({ id: 'r2', uniqueBody: { contentType: 'html', content: '<html><body></body></html>' }, body: { contentType: 'html', content: full } }).body, full)
  assert.equal(mapReply({ id: 'r3', uniqueBody: { contentType: 'html', content: '<img src="cid:x">' }, body: { contentType: 'html', content: full } }).body, '<img src="cid:x">')
  assert.match(replyUrl('graph', 'r1'), /\/me\/messages\/r1\?\$select=.*subject,uniqueBody,body/)
  assert.match(replyUrl('outlook', 'r1'), /\/api\/v2\.0\/me\/messages\/r1\?\$select=.*UniqueBody/)
})

test('Gesendete seit der ältesten Mail der Seite, Filterspalte gleich der Sortierung', () => {
  const g = decodeURIComponent(sentSinceUrl('graph', at('08:00')))
  assert.match(g, /\/mailFolders\/sentitems\/messages\?/)
  assert.match(g, /\$filter=receivedDateTime ge 2026-12-08T08:00:00Z/)
  assert.match(g, /\$orderby=receivedDateTime desc/)
  assert.match(g, /\$select=id,conversationId,receivedDateTime,subject/)
  const o = decodeURIComponent(sentSinceUrl('outlook', at('08:00')))
  assert.match(o, /\/MailFolders\/SentItems\/messages\?/)
  assert.match(o, /\$filter=ReceivedDateTime ge/)
})

const summary = (id: string, received: string, conversationId?: string, accountId = 'acc'): MailSummary => ({
  id,
  accountId,
  conversationId,
  subject: '',
  to: [],
  preview: '',
  received: at(received),
  isRead: true,
  isDraft: false,
  hasAttachments: false,
  importance: 'normal',
  flagged: false
})

test('Posteingang: Zeit der neuesten eigenen Antwort im Verlauf, nur wenn sie nach der Mail kam', () => {
  const items = [summary('a', '09:00', 'c1'), summary('b', '12:00', 'c1'), summary('x', '09:00', 'c2'), summary('y', '09:00')]
  const sent = [
    { conversationId: 'c1', receivedDateTime: iso('10:00') },
    { conversationId: 'c1', receivedDateTime: iso('09:30') },
    { conversationId: 'c2', receivedDateTime: iso('08:00') }
  ]
  const out = markReplied(items, sent)
  assert.equal(out[0].repliedAt, at('10:00'))
  // Mail kam nach meiner letzten Antwort
  assert.equal(out[1].repliedAt, undefined)
  // Antwort vor der Mail (auf etwas Älteres)
  assert.equal(out[2].repliedAt, undefined)
  assert.equal(out[3].repliedAt, undefined)
})

test('Hinweis nur, wenn der Verlauf mit meiner Antwort endet', () => {
  const items = [
    { ...summary('a', '09:00', 'c1'), repliedAt: at('10:00') },
    // Neuere Mail im selben Verlauf nach meiner Antwort: kein Hinweis für a
    summary('b', '11:00', 'c1'),
    { ...summary('x', '09:00', 'c2'), repliedAt: at('10:00') },
    { ...summary('y', '08:00', 'c2'), repliedAt: at('10:00') },
    // Gleicher Verlauf in einem anderen Konto zählt nicht
    summary('z', '11:00', 'c2', 'other')
  ]
  assert.deepEqual([...repliedLast(items)].sort(), ['acc|x', 'acc|y'])
})

const reply = (id: string, sent: string): MailReply => ({ id, to: [], cc: [], sent: at(sent), bodyType: 'html', body: '' })

test('Chat: eigene Antworten nach der Mail bis zur nächsten fremden Nachricht', () => {
  const thread: MailThread = {
    files: [],
    replies: [reply('r3', '13:00'), reply('r1', '09:30'), reply('r2', '10:00'), reply('r0', '08:00')],
    // Die geöffnete Mail selbst (gesendet 08:59) und eine spätere fremde Antwort um 12:00
    others: [at('08:59'), at('12:00')]
  }
  assert.deepEqual(
    laterReplies(thread, { id: 'base', received: at('09:00') }).map((r) => r.id),
    ['r1', 'r2']
  )
  // Die spätere fremde Mail zeigt die Antwort danach
  assert.deepEqual(
    laterReplies(thread, { id: 'later', received: at('12:00') }).map((r) => r.id),
    ['r3']
  )
  assert.deepEqual(laterReplies(undefined, { id: 'base', received: at('09:00') }), [])
})

test('Chat: gerade gesendete Antwort verschwindet, sobald der Server sie kennt', () => {
  const sent = [{ at: at('10:00') }, { at: at('10:05') }]
  assert.equal(unsyncedSent(sent, []).length, 2)
  // Server kennt die erste (eine Minute später gesendet, Uhren weichen ab)
  assert.deepEqual(unsyncedSent(sent, [reply('r1', '10:01')]), [{ at: at('10:05') }])
  assert.deepEqual(unsyncedSent(sent, [reply('r1', '10:01'), reply('r2', '10:05')]), [])
  // Ältere Antwort vom Server deckt keine neue ab, auch keine aus Outlook kurz davor
  assert.equal(unsyncedSent(sent, [reply('r0', '09:00')]).length, 2)
  assert.equal(unsyncedSent([{ at: at('10:01') }], [reply('outlook', '10:00')]).length, 1)
})

test('Weiterleitung am ersten Betreff-Präfix', () => {
  for (const s of ['WG: Angebot', 'FW: Offer', 'Fwd: Offer', 'fw:Offer', ' TR : Offre', 'RV: Oferta', 'WG: AW: Angebot']) assert.equal(isForwardSubject(s), true, s)
  for (const s of ['AW: Angebot', 'RE: FW: Offer', 'AW: WG: Angebot', 'Angebot WG: 3', 'Wgesamt: 3', '', undefined]) assert.equal(isForwardSubject(s), false, String(s))
  assert.equal(mapReply({ id: 'f', subject: 'WG: Angebot', body: { contentType: 'html', content: '' } }).forward, true)
  assert.equal(mapReply({ id: 'r', subject: 'AW: Angebot', body: { contentType: 'html', content: '' } }).forward, undefined)
  // Weiterleitung ohne Notiz (uniqueBody leer): kein Text, auch wenn der ganze Text mit der weitergeleiteten Mail
  // ohne erkennbaren Kopf beginnt
  const empty = { contentType: 'text', content: '' }
  const fwd = mapReply({ id: 'f', subject: 'FW: Offer', uniqueBody: empty, body: { contentType: 'text', content: 'From: Kim\nSent: Monday\nSubject: Offer\n\nHello' } })
  assert.equal(fwd.body, '')
  assert.equal(fwd.bodyType, 'text')
})

test('Posteingang: neueste eigene Mail im Verlauf war eine Weiterleitung', () => {
  const items = [summary('a', '09:00', 'c1'), summary('b', '09:00', 'c2')]
  const out = markReplied(items, [
    { conversationId: 'c1', receivedDateTime: iso('11:00'), subject: 'WG: Angebot' },
    { conversationId: 'c1', receivedDateTime: iso('10:00'), subject: 'AW: Angebot' },
    { conversationId: 'c2', receivedDateTime: iso('10:00'), subject: 'WG: Angebot' },
    { conversationId: 'c2', receivedDateTime: iso('11:00'), subject: 'AW: Angebot' }
  ])
  assert.deepEqual(
    out.map((m) => [m.repliedAt, m.repliedForward]),
    [
      [at('11:00'), true],
      [at('11:00'), undefined]
    ]
  )
})
