import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setLocale, setTimeFormat } from '../src/shared/i18n/index.ts'
import { addDays, ago, callDuration, dayKey, dayTitle, daysBetween, eventTimeRange, initials, listTime, startOfDay } from '../apps/mobile/src/logic/format.ts'

process.env.TZ = 'Europe/Berlin'

test('Tage zählen über die Zeitumstellung hinweg', () => {
  const sat = new Date(2026, 2, 28, 12).getTime()
  assert.equal(daysBetween(sat, addDays(sat, 2)), 2)
  assert.equal(dayKey(addDays(sat, 1)), '2026-03-29')
  assert.equal(new Date(addDays(startOfDay(sat), 1)).getHours(), 0)
})

test('Tageskopf: Heute, Morgen, Gestern, sonst Datum', () => {
  setLocale('de')
  const now = new Date(2026, 11, 15, 9).getTime()
  assert.equal(dayTitle(now, now), 'Heute')
  assert.equal(dayTitle(addDays(now, 1), now), 'Morgen')
  assert.equal(dayTitle(addDays(now, -1), now), 'Gestern')
  assert.match(dayTitle(addDays(now, 3), now), /Freitag/)
})

test('Zeit in Listen: heute Uhrzeit, gestern, Wochentag, älter Datum', () => {
  setLocale('de')
  setTimeFormat('24h')
  const now = new Date(2026, 11, 15, 18).getTime()
  assert.equal(listTime(new Date(2026, 11, 15, 9, 5).getTime(), now), '09:05')
  assert.equal(listTime(addDays(now, -1), now), 'Gestern')
  assert.equal(listTime(addDays(now, -3), now), 'Samstag')
  assert.equal(listTime(addDays(now, -30), now), '15.11.')
})

test('Terminzeit, Dauer, Alter und Monogramme', () => {
  setLocale('de')
  setTimeFormat('24h')
  const s = new Date(2026, 11, 15, 9).getTime()
  assert.equal(eventTimeRange(s, s + 90 * 60_000, false, s), '09:00 – 10:30')
  assert.equal(eventTimeRange(startOfDay(s), addDays(startOfDay(s), 1), true, s), 'Ganztägig')
  assert.equal(callDuration(42), '42 Sek.')
  assert.equal(callDuration(65 * 60), '1 Std. 5 Min.')
  assert.equal(ago(s - 30_000, s), 'gerade eben')
  assert.equal(ago(s - 5 * 60_000, s), 'vor 5 Min.')
  assert.equal(initials('Erika Mustermann (Extern)'), 'EM')
  assert.equal(initials('erika.muster@example.com'), 'EM')
})

test('Englisch übersetzt die Texte', () => {
  setLocale('en')
  assert.equal(dayTitle(Date.now()), 'Today')
  assert.equal(callDuration(4 * 60), '4 min')
  setLocale('de')
})
