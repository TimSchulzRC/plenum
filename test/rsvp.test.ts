import assert from 'node:assert/strict'
import { test } from 'node:test'
import { REPLY_ACTION, REPLY_TEXTS, firstWriter, graphReplyBody, outlookReplyBody } from '../src/main/engine/events.ts'
import { REPLY_RESPONSE, replySources, replyState } from '../src/shared/rsvp.ts'
import { attendeeResponse } from '../src/shared/attendees.ts'
import { t } from '../src/shared/i18n/index.ts'

test('Eigene Antwort aus Graph, Outlook REST und mt', () => {
  assert.equal(replyState('accepted'), 'accept')
  assert.equal(replyState('Accepted'), 'accept')
  assert.equal(replyState('tentativelyAccepted'), 'tentative')
  assert.equal(replyState('TentativelyAccepted'), 'tentative')
  assert.equal(replyState('Tentative'), 'tentative')
  assert.equal(replyState('declined'), 'decline')
  assert.equal(replyState('notResponded'), 'none')
  assert.equal(replyState('NotResponded'), 'none')
})

test('Als Organisator, ohne Einladung oder ohne Angabe gibt es nichts zu antworten', () => {
  assert.equal(replyState('organizer'), undefined)
  assert.equal(replyState('Organizer'), undefined)
  assert.equal(replyState('none'), undefined)
  assert.equal(replyState(undefined), undefined)
  // iCloud (PARTSTAT) antwortet nicht über diesen Weg
  assert.equal(replyState('NEEDS-ACTION'), undefined)
})

test('Was der Kalender nach einer Antwort zeigt, liest die Teilnehmerliste genauso', () => {
  assert.equal(attendeeResponse(REPLY_RESPONSE.accept), 'accepted')
  assert.equal(attendeeResponse(REPLY_RESPONSE.tentative), 'tentative')
  assert.equal(attendeeResponse(REPLY_RESPONSE.decline), 'declined')
  for (const r of ['accept', 'tentative', 'decline'] as const) assert.equal(replyState(REPLY_RESPONSE[r]), r)
})

const src = (accountId: string, event: Record<string, unknown>) => ({ accountId, event: { id: `${accountId}-1`, ...event } })
const upn: Record<string, string> = { a: 'me@example.com', b: 'other@example.org', c: 'me@icloud.example' }

test('Antworten kann nur ein eingeladenes Konto mit Schreibzugriff, das bevorzugte zuerst', () => {
  const sources = [
    src('a', { myResponse: 'notResponded', organizerEmail: 'boss@example.com' }),
    src('b', { myResponse: 'Accepted' }),
    src('c', { myResponse: 'NEEDS-ACTION' })
  ]
  const list = replySources(sources, (id) => id !== 'c', (id) => upn[id], 'b')
  assert.deepEqual(
    list.map((s) => s.accountId),
    ['b', 'a']
  )
})

test('Keine Antwort als Organisator, bei abgesagten Terminen und in anderen Kalendern', () => {
  const all = () => true
  const of = (id: string) => upn[id]
  // Organisator laut Antwort (mt-v2.1 kennt keine Adresse) oder laut Adresse
  assert.equal(replySources([src('a', { myResponse: 'Organizer' })], all, of).length, 0)
  assert.equal(replySources([src('a', { myResponse: 'accepted', organizerEmail: 'ME@example.com' })], all, of).length, 0)
  assert.equal(replySources([src('a', { myResponse: 'notResponded', isCancelled: true })], all, of).length, 0)
  // Ein geteilter Kalender gehört jemand anderem, Einladungen stehen nur im Hauptkalender
  assert.equal(replySources([src('a', { myResponse: 'notResponded', calendarId: 'AAMk-shared' })], all, of).length, 0)
  assert.equal(replySources([src('a', { myResponse: 'notResponded', calendarId: 'default' })], all, of).length, 1)
  // Eigener Termin ohne Einladung
  assert.equal(replySources([src('a', { myResponse: 'none', organizerEmail: 'me@example.com' })], all, of).length, 0)
})

test('Antwort an Graph und Outlook: Nachricht nur, wenn der Organisator eine Mail bekommt', () => {
  assert.deepEqual(graphReplyBody({ reply: 'accept', sendResponse: true, comment: '  Bis dann  ' }), { sendResponse: true, comment: 'Bis dann' })
  assert.deepEqual(graphReplyBody({ reply: 'decline', sendResponse: false, comment: 'geht nicht' }), { sendResponse: false })
  assert.deepEqual(graphReplyBody({ reply: 'tentative', sendResponse: true, comment: '   ' }), { sendResponse: true })
  assert.deepEqual(outlookReplyBody({ reply: 'accept', sendResponse: true, comment: 'Bis dann' }), { SendResponse: true, Comment: 'Bis dann' })
  assert.deepEqual(outlookReplyBody({ reply: 'accept', sendResponse: false, comment: 'x' }), { SendResponse: false })
  assert.deepEqual(REPLY_ACTION, { accept: 'accept', tentative: 'tentativelyAccept', decline: 'decline' })
})

test('Ohne Kalenderzugriff und bei unklarem Ausgang sagt die Meldung, dass es um die Antwort geht', async () => {
  await assert.rejects(firstWriter([], REPLY_TEXTS), { message: t(REPLY_TEXTS.noToken) })
  const fail = (status: number) => () => Promise.reject(Object.assign(new Error(`graph ${status}`), { status }))
  // 403 bei Graph: Outlook darf es versuchen, 500 bei Outlook ist unklar
  await assert.rejects(
    firstWriter(
      [
        ['graph', fail(403)],
        ['outlook', fail(500)]
      ],
      REPLY_TEXTS
    ),
    (e: Error) => e.message.startsWith(t(REPLY_TEXTS.unclear, { errors: '' }).split('(')[0])
  )
  // 400 (etwa als Organisator) bricht ab, Outlook kommt nicht dran
  let outlook = 0
  await assert.rejects(
    firstWriter(
      [
        ['graph', fail(400)],
        ['outlook', () => Promise.resolve(outlook++)]
      ],
      REPLY_TEXTS
    ),
    (e: Error) => e.message.startsWith(t(REPLY_TEXTS.failed))
  )
  assert.equal(outlook, 0)
})
