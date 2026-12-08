import assert from 'node:assert/strict'
import { test } from 'node:test'
import { REPLY_ACTION, REPLY_TEXTS, firstWriter, graphReplyBody, outlookReplyBody } from '../src/main/engine/events.ts'
import { REPLY_RESPONSE, replySources } from '../src/shared/rsvp.ts'
import { attendeeResponse } from '../src/shared/attendees.ts'
import { t } from '../src/shared/i18n/index.ts'

const all = () => true
const upn: Record<string, string> = { a: 'me@example.com', b: 'other@example.org', c: 'me@icloud.example' }
const me = (id: string) => ({ address: upn[id], name: 'Robin Muster' })
const state = (event: Record<string, unknown>) => replySources([{ accountId: 'a', event }], all, me)[0]?.state

test('Gedrückter Knopf aus Graph, Outlook REST und mt', () => {
  const other = { organizer: 'Chris Example' }
  assert.equal(state({ myResponse: 'accepted', ...other }), 'accept')
  assert.equal(state({ myResponse: 'Accepted', ...other }), 'accept')
  assert.equal(state({ myResponse: 'tentativelyAccepted', ...other }), 'tentative')
  assert.equal(state({ myResponse: 'Tentative', ...other }), 'tentative')
  assert.equal(state({ myResponse: 'declined', ...other }), 'decline')
  assert.equal(state({ myResponse: 'notResponded', ...other }), 'none')
  // mt-v2.1 liefert weder organizerEmail noch Teilnehmer
  assert.equal(state({ myResponse: 'NotResponded', organizer: 'Chris Example' }), 'none')
  // Ein anderes eigenes Konto mit demselben Namen hat eingeladen: trotzdem antworten können
  assert.equal(state({ myResponse: 'NotResponded', organizer: 'Robin Muster' }), 'none')
})

test('Als Organisator, ohne Einladung oder ohne Angabe gibt es nichts zu antworten', () => {
  assert.equal(state({ myResponse: 'Organizer', organizer: 'Robin Muster' }), undefined)
  assert.equal(state({ myResponse: 'none' }), undefined)
  assert.equal(state({ myResponse: 'none', organizerEmail: 'me@example.com' }), undefined)
  assert.equal(state({}), undefined)
})

test('Was der Kalender nach einer Antwort zeigt, liest die Teilnehmerliste genauso', () => {
  assert.equal(attendeeResponse(REPLY_RESPONSE.accept), 'accepted')
  assert.equal(attendeeResponse(REPLY_RESPONSE.tentative), 'tentative')
  assert.equal(attendeeResponse(REPLY_RESPONSE.decline), 'declined')
  for (const r of ['accept', 'tentative', 'decline'] as const) assert.equal(state({ myResponse: REPLY_RESPONSE[r], organizer: 'Chris Example' }), r)
})

const src = (accountId: string, event: Record<string, unknown>) => ({ accountId, event: { id: `${accountId}-1`, ...event } })

test('Antworten kann nur ein eingeladenes Konto mit Schreibzugriff, das bevorzugte zuerst', () => {
  const sources = [
    src('a', { myResponse: 'notResponded', organizerEmail: 'boss@example.com' }),
    src('b', { myResponse: 'Accepted' }),
    src('c', { myResponse: 'NEEDS-ACTION' })
  ]
  const list = replySources(sources, (id) => id !== 'c', me, 'b')
  assert.deepEqual(
    list.map((s) => s.accountId),
    ['b', 'a']
  )
})

test('Keine Antwort als Organisator, bei abgesagten Terminen und in anderen Kalendern', () => {
  const of = me
  // Organisator laut Antwort (mt-v2.1 kennt keine Adresse)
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
