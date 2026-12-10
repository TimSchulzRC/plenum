import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getLocale, getTimeFormat, setLocale, setTimeFormat, uses12Hours } from '../src/shared/i18n/index.ts'
import { callLength, fmt } from '../src/renderer/src/lib/format.ts'
import { settingsChanges } from '../src/shared/analytics.ts'
import type { AppSettings } from '../src/shared/types.ts'

const at = new Date(2026, 11, 8, 14, 30).getTime()

function withFormat(locale: 'de' | 'en', format: Parameters<typeof setTimeFormat>[0], run: () => void): void {
  const before = { locale: getLocale(), format: getTimeFormat() }
  try {
    setLocale(locale)
    setTimeFormat(format)
    run()
  } finally {
    setLocale(before.locale)
    setTimeFormat(before.format)
  }
}

test('Zeitformat folgt ohne Einstellung der Sprache', () => {
  withFormat('de', undefined, () => {
    assert.equal(uses12Hours(), false)
    assert.equal(fmt(at, 'time'), '14:30')
  })
  withFormat('en', 'auto', () => {
    assert.equal(uses12Hours(), true)
    assert.equal(fmt(at, 'time'), '2:30 PM')
    assert.equal(fmt(at, 'hour'), '2 PM')
  })
})

test('Zeitformat gilt unabhängig von der Sprache', () => {
  withFormat('en', '24h', () => {
    assert.equal(fmt(at, 'time'), '14:30')
    assert.equal(fmt(at - 30 * 60_000, 'hour'), '14:00')
    assert.equal(fmt(at, 'dateTime'), '12/8/2026 14:30')
  })
  withFormat('de', '12h', () => {
    assert.equal(fmt(at, 'time'), '2:30 PM')
    assert.equal(fmt(at, 'hour'), '2 PM')
    assert.equal(fmt(at, 'longDateTime'), 'Dienstag, 8. Dezember 2026 2:30 PM')
  })
})

test('Unbekannter Wert gilt als „wie Sprache“', () => {
  withFormat('de', 'irgendwas' as never, () => assert.equal(getTimeFormat(), 'auto'))
})

test('Wechsel des Zeitformats landet in den Nutzungsdaten', () => {
  const base = { theme: 'system' } as AppSettings
  assert.deepEqual(settingsChanges(base, { ...base, timeFormat: '24h' }), [{ event: 'setting_changed', props: { setting: 'timeFormat', value: '24h' } }])
  assert.deepEqual(settingsChanges({ ...base, timeFormat: 'auto' }, base), [])
})

test('Gesprächsdauer im Anrufverlauf auf Minuten gerundet', () => {
  withFormat('de', undefined, () => {
    assert.equal(callLength(42), '42 Sek.')
    assert.equal(callLength(44 * 60 + 31), '45 Min.')
    assert.equal(callLength(64 * 60), '1 Std. 4 Min.')
    assert.equal(callLength(59 * 60 + 50), '1 Std.')
  })
  withFormat('en', undefined, () => {
    assert.equal(callLength(30), '30 sec')
    assert.equal(callLength(2 * 3600 + 5 * 60), '2 hr 5 min')
  })
})
