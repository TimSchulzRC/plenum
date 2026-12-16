import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CalendarEvent } from '../src/shared/types.ts'
import { agendaDays, type AgendaEntry } from '../apps/mobile/src/logic/calendar.ts'
import { blockRange, blocksFor, initialMinutes, isAllDayEntry, layoutDay, monthGrid, stepView, viewRange } from '../apps/mobile/src/logic/calendar-views.ts'
import { addDays, dayKey } from '../apps/mobile/src/logic/format.ts'

process.env.TZ = 'Europe/Berlin'

// Mittwoch, 16. Dezember 2026
const day = new Date(2026, 11, 16).getTime()
const at = (h: number, m = 0, d = 0) => addDays(day, d) + (h * 60 + m) * 60_000
const keys = (r: { start: number; end: number }) => `${dayKey(r.start)}..${dayKey(r.end)}`

function entry(id: string, start: number, end: number, extra: Partial<CalendarEvent> = {}): AgendaEntry {
  return { account: 'a', event: { id, subject: id, start, end, isAllDay: false, isOnlineMeeting: false, ...extra }, continued: false, continues: false }
}

test('Zeiträume der Ansichten: Tag, 3 Tage, Woche ab Montag oder Sonntag, Monat in ganzen Wochen', () => {
  assert.equal(keys(viewRange('day', at(15))), '2026-12-16..2026-12-17')
  assert.equal(keys(viewRange('threeDays', at(15))), '2026-12-16..2026-12-19')
  assert.equal(keys(viewRange('week', at(15))), '2026-12-14..2026-12-21')
  assert.equal(keys(viewRange('week', at(15), 1)), '2026-12-13..2026-12-20')
  // Dezember 2026 beginnt an einem Dienstag und endet an einem Donnerstag
  assert.equal(keys(viewRange('month', at(15))), '2026-11-30..2027-01-04')
  assert.equal(keys(viewRange('list', at(15))), '2026-12-16..2027-01-13')
})

test('Monatsraster: volle Wochen, die den Monat abdecken', () => {
  const weeks = monthGrid(day)
  assert.equal(weeks.length, 5)
  assert.ok(weeks.every((w) => w.length === 7))
  assert.equal(dayKey(weeks[0][0]), '2026-11-30')
  assert.equal(dayKey(weeks[4][6]), '2027-01-03')
  // Februar 2027 beginnt an einem Montag: vier Wochen genügen
  assert.equal(monthGrid(new Date(2027, 1, 10).getTime()).length, 4)
  // Mit Sonntag als erstem Tag beginnt der Dezember in der Woche ab 29. November
  assert.equal(dayKey(monthGrid(day, 1)[0][0]), '2026-11-29')
})

test('Blättern: ein Tag, drei Tage, eine Woche, im Monat zum Ersten', () => {
  assert.equal(dayKey(stepView('day', at(15), 1)), '2026-12-17')
  assert.equal(dayKey(stepView('threeDays', at(15), -1)), '2026-12-13')
  assert.equal(dayKey(stepView('week', at(15), 1)), '2026-12-23')
  assert.equal(dayKey(stepView('month', at(15), 1)), '2027-01-01')
  assert.equal(dayKey(stepView('month', new Date(2027, 0, 31).getTime(), 1)), '2027-02-01')
  assert.equal(dayKey(stepView('month', at(15), -1)), '2026-11-01')
})

test('Blöcke: lückenlos, fest und über die Zeitumstellung hinweg ganze Tage', () => {
  const blocks = blocksFor(viewRange('month', at(15)))
  assert.ok(blocks.length >= 2)
  for (let i = 1; i < blocks.length; i++) assert.equal(blocks[i], blocks[i - 1] + 1)
  const first = blockRange(blocks[0])
  const last = blockRange(blocks[blocks.length - 1])
  assert.ok(first.start <= viewRange('month', at(15)).start)
  assert.ok(last.end >= viewRange('month', at(15)).end)
  // Gleicher Zeitraum, gleiche Blöcke: Der Zwischenspeicher findet sie wieder
  assert.deepEqual(blocksFor(viewRange('week', at(15))), blocksFor(viewRange('week', at(9, 0, 1))))
  // Jeder Block beginnt um Mitternacht, auch nach der Umstellung im März
  for (const b of blocksFor({ start: new Date(2027, 2, 1).getTime(), end: new Date(2027, 4, 1).getTime() })) {
    const d = new Date(blockRange(b).start)
    assert.equal(d.getHours() * 60 + d.getMinutes(), 0)
  }
  // Ein Zeitraum, der genau an einer Blockgrenze endet, braucht den nächsten Block nicht
  const one = blockRange(blocks[0])
  assert.deepEqual(blocksFor(one), [blocks[0]])
})

test('Zeitleiste: überschneidende Termine nebeneinander, danach wieder volle Breite', () => {
  const blocks = layoutDay([entry('a', at(9), at(10)), entry('b', at(9, 30), at(11)), entry('c', at(10), at(10, 30)), entry('d', at(14), at(15))], day)
  const by = Object.fromEntries(blocks.map((b) => [b.entry.event.id, b]))
  assert.equal(by.a.cols, 2)
  assert.equal(by.b.cols, 2)
  assert.equal(by.a.col, 0)
  assert.equal(by.b.col, 1)
  // c beginnt, wenn a endet: nimmt dessen Spalte
  assert.equal(by.c.col, 0)
  assert.equal(by.d.cols, 1)
  assert.equal(by.a.top, 9 * 60)
  assert.equal(by.b.bottom, 11 * 60)
})

test('Zeitleiste: kurze Termine zählen mit ihrer Mindesthöhe', () => {
  const blocks = layoutDay([entry('kurz', at(9), at(9, 5)), entry('danach', at(9, 10), at(10))], day)
  assert.deepEqual(
    blocks.map((b) => [b.entry.event.id, b.col, b.cols]),
    [
      ['kurz', 0, 2],
      ['danach', 1, 2]
    ]
  )
})

test('Zeitleiste: Termine über Mitternacht auf den Tag beschnitten, ganztägige darüber', () => {
  const night = entry('nacht', at(22, 0, -1), at(2))
  const allDay = entry('frei', day, addDays(day, 1), { isAllDay: true })
  const blocks = layoutDay([night, allDay], day)
  assert.deepEqual(
    blocks.map((b) => [b.entry.event.id, b.top, b.bottom]),
    [['nacht', 0, 120]]
  )
  assert.ok(isAllDayEntry(allDay))
  // Der mittlere Tag eines Termins über drei Tage steht oben bei den ganztägigen
  const span = agendaDays([{ account: 'a', event: entry('reise', at(10, 0, -1), at(12, 0, 1)).event }], at(0, 0, -1), at(0, 0, 2))
  assert.deepEqual(
    span.map((d) => isAllDayEntry(d.entries[0])),
    [false, true, false]
  )
})

test('Zeitleiste: Tag mit Zeitumstellung passt in 24 Stunden', () => {
  // 28. März 2027: 23 Stunden
  const short = new Date(2027, 2, 28).getTime()
  const late = layoutDay([entry('abend', new Date(2027, 2, 28, 22).getTime(), new Date(2027, 2, 29).getTime())], short)
  assert.equal(late[0].top, 22 * 60)
  assert.equal(late[0].bottom, 24 * 60)
})

test('Startposition: mit heute kurz vor jetzt, sonst vor dem ersten Termin oder 8 Uhr', () => {
  assert.equal(initialMinutes([day], [], at(12)), 12 * 60 - 90)
  const later = addDays(day, 2)
  assert.equal(initialMinutes([later], [], at(12)), 8 * 60 - 30)
  const early = layoutDay([entry('früh', at(6, 0, 2), at(7, 0, 2))], later)
  assert.equal(initialMinutes([later], early, at(12)), 6 * 60 - 30)
})

test('Liste: der gewählte Tag steht auch ohne Termine da', () => {
  const days = agendaDays([], at(0, 0, 3), at(0, 0, 10), at(12), [at(0, 0, 3)])
  assert.deepEqual(
    days.map((d) => d.key),
    ['2026-12-19']
  )
})

test('Zeitleiste: Termin ohne Dauer um Mitternacht und Termin in der doppelten Stunde im Herbst', () => {
  assert.deepEqual(
    layoutDay([entry('null', day, day)], day).map((b) => [b.top, b.bottom]),
    [[0, 0]]
  )
  // 25. Oktober 2026: 02:30 Sommerzeit plus 45 Minuten endet um 02:15 Winterzeit
  const fall = new Date(2026, 9, 25).getTime()
  const startMs = Date.UTC(2026, 9, 25, 0, 30)
  const [b] = layoutDay([entry('doppelt', startMs, startMs + 45 * 60_000)], fall)
  assert.equal(b.bottom - b.top, 45)
})
