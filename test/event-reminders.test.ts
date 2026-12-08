import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CalendarEvent } from '../src/shared/types.ts'
import { eventReminderFor } from '../src/shared/types.ts'
import { setLocale, setTimeFormat } from '../src/shared/i18n/index.ts'
import { EventReminders, joinLink, reminderBody } from '../src/main/event-reminders.ts'

const T0 = Date.UTC(2026, 11, 8, 9, 0)
const MIN = 60_000
const ev = (id: string, startMin: number, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id,
  subject: `Termin ${id}`,
  start: T0 + startMin * MIN,
  end: T0 + (startMin + 30) * MIN,
  isAllDay: false,
  isOnlineMeeting: false,
  ...extra
})
const fifteen = () => 15

test('erinnert ab der Vorlaufzeit bis zum Beginn, jeden Termin einmal', () => {
  const r = new EventReminders()
  r.setEvents('a', [ev('x', 30)])
  assert.deepEqual(r.due(T0 + 14 * MIN, fifteen), [])
  assert.deepEqual(
    r.due(T0 + 15 * MIN, fifteen).map((d) => d.event.id),
    ['x']
  )
  assert.deepEqual(r.due(T0 + 20 * MIN, fifteen), [])
})

test('startet die App kurz vor einem Termin, kommt die Erinnerung sofort, nach Beginn nicht mehr', () => {
  const r = new EventReminders()
  r.setEvents('a', [ev('bald', 5), ev('läuft', -1)])
  assert.deepEqual(
    r.due(T0, fifteen).map((d) => d.event.id),
    ['bald']
  )
})

test('bei Beginn: kommt zum Beginn und kurz danach noch', () => {
  const r = new EventReminders()
  r.setEvents('a', [ev('x', 10)])
  assert.deepEqual(r.due(T0 + 9 * MIN, () => 0), [])
  assert.equal(r.due(T0 + 11 * MIN, () => 0).length, 1)
})

test('ausgeschaltete Konten, ganztägige, abgesagte und abgelehnte Termine erinnern nicht', () => {
  const r = new EventReminders()
  r.setEvents('a', [ev('ganz', 5, { isAllDay: true }), ev('abgesagt', 5, { isCancelled: true }), ev('abgelehnt', 5, { myResponse: 'Declined' })])
  r.setEvents('b', [ev('aus', 5)])
  assert.deepEqual(
    r.due(T0, (id) => (id === 'b' ? false : 15)),
    []
  )
})

test('derselbe Termin in zwei Konten erinnert einmal, über das Konto mit der längeren Vorlaufzeit', () => {
  const r = new EventReminders()
  r.setEvents('a', [ev('a1', 20, { iCalUId: 'UID-1' })])
  r.setEvents('b', [ev('b1', 20, { iCalUId: 'uid-1' })])
  const lead = (id: string) => (id === 'a' ? 5 : 30)
  assert.deepEqual(
    r.due(T0, lead).map((d) => d.accountId),
    ['b']
  )
  assert.deepEqual(r.due(T0 + 16 * MIN, lead), [])
})

test('Blocker-Kopie ohne UID und Link gilt als derselbe Termin', () => {
  const r = new EventReminders()
  r.setEvents('a', [ev('a1', 10, { subject: 'Planung', iCalUId: 'x', joinUrl: 'https://teams.microsoft.com/l/meetup-join/1' })])
  r.setEvents('b', [ev('b1', 10, { subject: 'Planung ' })])
  assert.equal(r.due(T0, fifteen).length, 1)
})

test('ist die Blocker-Kopie zuerst fällig, kommt der Teilnahmelink aus dem Original', () => {
  const r = new EventReminders()
  const link = 'https://teams.microsoft.com/l/meetup-join/1'
  r.setEvents('a', [ev('a1', 20, { subject: 'Planung', iCalUId: 'x', joinUrl: link })])
  r.setEvents('b', [ev('b1', 20, { subject: 'Planung' })])
  const due = r.due(T0, (id) => (id === 'b' ? 30 : 15))
  assert.deepEqual(
    due.map((d) => [d.accountId, d.event.joinUrl]),
    [['a', link]]
  )
  assert.deepEqual(r.due(T0 + 6 * MIN, (id) => (id === 'b' ? 30 : 15)), [])
})

test('gleicher Titel mit verschiedenen Links sind zwei Besprechungen', () => {
  const r = new EventReminders()
  r.setEvents('a', [ev('a1', 10, { subject: 'Daily', joinUrl: 'https://teams.microsoft.com/l/meetup-join/1' })])
  r.setEvents('b', [ev('b1', 10, { subject: 'Daily', location: 'https://us02web.zoom.us/j/9' })])
  assert.equal(r.due(T0, fifteen).length, 2)
})

test('derselbe Zoom-Link im Ort gilt als derselbe Termin', () => {
  const r = new EventReminders()
  r.setEvents('a', [ev('a1', 10, { subject: 'Kunde', location: 'Zoom; https://us02web.zoom.us/j/9?pwd=a' })])
  r.setEvents('b', [ev('b1', 10, { subject: 'Kundentermin', location: 'https://us02web.zoom.us/j/9' })])
  assert.equal(r.due(T0, fifteen).length, 1)
})

test('bei Beginn: ein kurzer Termin erinnert nach seinem Ende nicht noch einmal', () => {
  const r = new EventReminders()
  r.setEvents('a', [ev('x', 0, { end: T0 + 30_000 })])
  assert.equal(r.due(T0, () => 0).length, 1)
  assert.deepEqual(r.due(T0 + 90_000, () => 0), [])
})

test('Termine ohne Titel sind keine Blocker-Kopien voneinander', () => {
  const r = new EventReminders()
  r.setEvents('a', [ev('a1', 5, { subject: '' })])
  r.setEvents('b', [ev('b1', 10, { subject: '' })])
  assert.equal(r.due(T0, fifteen).length, 2)
})

test('bei Beginn: nach dem Ende eines kurzen Termins kommt nichts mehr', () => {
  const r = new EventReminders()
  r.setEvents('a', [ev('x', 0, { end: T0 + 30_000 })])
  assert.deepEqual(r.due(T0 + 60_000, () => 0), [])
})

test('ein verschobener Termin erinnert neu', () => {
  const r = new EventReminders()
  r.setEvents('a', [ev('x', 10)])
  assert.equal(r.due(T0, fifteen).length, 1)
  r.setEvents('a', [ev('x', 40)])
  assert.equal(r.due(T0 + 30 * MIN, fifteen).length, 1)
})

test('fehlt die Einstellung, gilt eine Viertelstunde', () => {
  assert.equal(eventReminderFor({}, 'a'), 15)
  assert.equal(eventReminderFor({ eventReminders: { a: false } }, 'a'), false)
  assert.equal(eventReminderFor({ eventReminders: { a: 0 } }, 'a'), 0)
})

test('Text der Erinnerung: Zeit bis Beginn, Uhrzeit, Ort ohne reinen Link', () => {
  setLocale('de')
  setTimeFormat('24h')
  const e = ev('x', 15, { location: 'Raum 2' })
  const body = reminderBody(e, T0)
  assert.match(body, /^In 15 Minuten · \d\d:\d\d – \d\d:\d\d\nRaum 2$/)
  assert.match(reminderBody(ev('y', 60, { location: 'https://zoom.us/j/1' }), T0), /^In 1 Stunde · [^\n]+$/)
  assert.match(reminderBody(e, e.start), /^Beginnt jetzt/)
  setLocale('en')
  assert.match(reminderBody(ev('z', 1), T0), /^In 1 minute · /)
  setTimeFormat(undefined)
})

test('Teilnehmen: Teams-Link oder Besprechungslink im Ort', () => {
  assert.equal(joinLink(ev('x', 0, { joinUrl: 'https://teams.microsoft.com/l/meetup-join/1' })), 'https://teams.microsoft.com/l/meetup-join/1')
  assert.equal(joinLink(ev('x', 0, { location: 'Zoom; https://us02web.zoom.us/j/123?pwd=x' })), 'https://us02web.zoom.us/j/123?pwd=x')
  assert.equal(joinLink(ev('x', 0, { location: 'Raum 2' })), undefined)
})
