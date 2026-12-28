import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CalendarEvent } from '../src/shared/types.ts'
import { agendaDays, eventColor, isDeclined, mergeEvents, nowIndex, reminderPlan, weekOf, windowAround } from '../apps/mobile/src/logic/calendar.ts'
import { addDays, dayKey, startOfDay } from '../apps/mobile/src/logic/format.ts'

process.env.TZ = 'Europe/Berlin'

const day = new Date(2026, 11, 15).getTime()
const at = (h: number, m = 0, d = 0) => addDays(day, d) + (h * 60 + m) * 60_000

function ev(id: string, start: number, end: number, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return { id, subject: id, start, end, isAllDay: false, isOnlineMeeting: false, ...extra }
}

test('Zeitraum: eine Woche zurück, fünf Wochen voraus', () => {
  const w = windowAround(at(15))
  assert.equal(dayKey(w.start), '2026-12-08')
  assert.equal(dayKey(w.end), '2027-01-19')
})

test('Dieselbe Besprechung aus zwei Konten steht einmal da, ganztägige zuerst', () => {
  const shared = { iCalUId: 'uid-1' }
  const merged = mergeEvents([
    { account: 'a', events: [ev('x', at(10), at(11), shared), ev('late', at(14), at(15))] },
    { account: 'b', events: [ev('y', at(10), at(11), shared), ev('all', day, addDays(day, 1), { isAllDay: true })] }
  ])
  assert.deepEqual(
    merged.map((e) => `${e.account}:${e.event.id}`),
    ['b:all', 'a:x', 'a:late']
  )
})

test('Ohne iCalUId: gleicher Betreff und gleiche Zeit aus zwei Konten einmal, im selben Konto beide', () => {
  const merged = mergeEvents([
    { account: 'a', events: [ev('Abstimmung', at(10), at(11), { id: 'a1' }), ev('Abstimmung', at(10), at(11), { id: 'a2' })] },
    { account: 'b', events: [ev('Abstimmung', at(10), at(11), { id: 'b1' })] }
  ])
  assert.deepEqual(
    merged.map((e) => e.event.id),
    ['a1', 'a2']
  )
})

test('Mehrtägige Termine stehen an jedem Tag, heute auch ohne Termine', () => {
  const events = mergeEvents([{ account: 'a', events: [ev('trip', at(18, 0, 1), at(9, 0, 3))] }])
  const days = agendaDays(events, day, addDays(day, 7), at(8))
  assert.deepEqual(
    days.map((d) => d.key),
    ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']
  )
  assert.equal(days[0].entries.length, 0)
  const mid = days[2].entries[0]
  assert.equal(mid.continued, true)
  assert.equal(mid.continues, true)
  assert.equal(days[3].entries[0].continues, false)
})

test('Termin bis Mitternacht gehört nicht zum nächsten Tag', () => {
  const events = mergeEvents([{ account: 'a', events: [ev('late', at(22), at(0, 0, 1))] }])
  const days = agendaDays(events, day, addDays(day, 3), at(8))
  assert.deepEqual(
    days.map((d) => d.key),
    ['2026-12-15']
  )
})

test('Linie „jetzt“ vor dem ersten Termin, der noch nicht begonnen hat', () => {
  const events = mergeEvents([{ account: 'a', events: [ev('a', at(8), at(9)), ev('b', at(11), at(12)), ev('all', day, addDays(day, 1), { isAllDay: true })] }])
  const [today] = agendaDays(events, day, addDays(day, 1), at(10))
  assert.equal(nowIndex(today.entries, at(10)), 2)
})

test('Farbe: Kalender vor Konto, abgelehnte und ganztägige ohne Erinnerung', () => {
  assert.equal(eventColor(ev('a', 0, 1, { calendarId: 'c1' }), [{ id: 'c1', name: 'Team', color: '#112233' }], '#000000'), '#112233')
  assert.equal(eventColor(ev('a', 0, 1), [{ id: 'other', name: 'X' }], '#000000'), '#000000')
  assert.equal(isDeclined(ev('a', 0, 1, { myResponse: 'declined' })), true)
  const plan = reminderPlan(
    [
      { account: 'a', event: ev('soon', at(10), at(11)) },
      { account: 'a', event: ev('past', at(7), at(8)) },
      { account: 'a', event: ev('no', at(12), at(13), { myResponse: 'declined' }) },
      { account: 'a', event: ev('all', day, addDays(day, 1), { isAllDay: true }) }
    ],
    15,
    at(9)
  )
  assert.deepEqual(
    plan.map((r) => [r.eventId, r.at]),
    [['soon', at(9, 45)]]
  )
  assert.deepEqual(reminderPlan([{ account: 'a', event: ev('soon', at(10), at(11)) }], null, at(9)), [])
})

test('Woche beginnt am Montag oder Sonntag', () => {
  assert.equal(dayKey(weekOf(at(12), 2)[0]), '2026-12-14')
  assert.equal(dayKey(weekOf(at(12), 1)[0]), '2026-12-13')
  assert.equal(weekOf(at(12)).length, 7)
  assert.equal(startOfDay(weekOf(at(12))[6]), addDays(startOfDay(day), 5))
})
