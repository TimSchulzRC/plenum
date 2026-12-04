import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getLocale, setLocale } from '../src/shared/i18n/index.ts'
import { mailGroup } from '../src/renderer/src/lib/format.ts'

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime()
const label = (ms: number, now: number) => mailGroup(ms, now).label

test('Mailgruppen wie in Outlook, Woche ab Montag', () => {
  const before = getLocale()
  try {
    setLocale('de')
    // Freitag, 18. Dezember 2026
    const now = at(2026, 12, 18)
    assert.equal(label(at(2026, 12, 18, 0), now), 'Heute')
    assert.equal(label(at(2026, 12, 19), now), 'Heute', 'Uhr des Absenders geht vor')
    assert.equal(label(at(2026, 12, 17, 23), now), 'Gestern')
    assert.equal(label(at(2026, 12, 14, 0), now), 'Diese Woche')
    assert.equal(label(at(2026, 12, 13, 23), now), 'Letzte Woche')
    assert.equal(label(at(2026, 12, 7, 0), now), 'Letzte Woche')
    assert.equal(label(at(2026, 12, 6), now), 'Früher in diesem Monat')
    assert.equal(label(at(2026, 12, 1, 0), now), 'Früher in diesem Monat')
    assert.equal(label(at(2026, 11, 30), now), 'Letzter Monat')
    assert.equal(label(at(2026, 11, 1, 0), now), 'Letzter Monat')
    assert.equal(label(at(2026, 10, 31), now), 'Oktober')
    assert.equal(label(at(2026, 1, 1, 0), now), 'Januar')
    assert.equal(label(at(2025, 12, 31), now), '2025')
    assert.equal(label(0, now), 'Ohne Datum')
    setLocale('en')
    assert.equal(label(at(2026, 12, 14), now), 'This week')
    assert.equal(label(at(2026, 12, 1), now), 'Earlier this month')
    assert.equal(label(at(2026, 10, 31), now), 'October')
  } finally {
    setLocale(before)
  }
})

test('Am Montag ist gestern nicht „Letzte Woche“, im Januar ist Dezember der letzte Monat', () => {
  const before = getLocale()
  try {
    setLocale('de')
    const monday = at(2026, 12, 14)
    assert.equal(label(at(2026, 12, 13), monday), 'Gestern')
    assert.equal(label(at(2026, 12, 12), monday), 'Letzte Woche')
    // Dienstag, 5. Januar 2027: Woche ab 4.1., letzte Woche ab 28.12.
    const jan = at(2027, 1, 5)
    assert.equal(label(at(2027, 1, 1), jan), 'Letzte Woche')
    assert.equal(label(at(2026, 12, 27), jan), 'Letzter Monat')
    assert.equal(label(at(2026, 11, 30), jan), '2026')
  } finally {
    setLocale(before)
  }
})

test('Gruppen bleiben in einer absteigenden Liste zusammen', () => {
  const now = at(2026, 12, 2)
  const keys = Array.from({ length: 800 }, (_, i) => mailGroup(now - i * 3 * 3600_000, now).key)
  const seen = new Set<string>()
  keys.forEach((k, i) => {
    if (i && keys[i - 1] !== k) assert.ok(!seen.has(k), `Gruppe ${k} taucht zweimal auf`)
    seen.add(k)
  })
})
