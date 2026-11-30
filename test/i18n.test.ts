import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getLocale, resolveLocale, setLocale, t, tn } from '../src/shared/i18n/index.ts'
import { settingsChanges } from '../src/shared/analytics.ts'
import type { AppSettings } from '../src/shared/types.ts'

test('Systemsprache: erste unterstützte Sprache, sonst Englisch', () => {
  assert.equal(resolveLocale('system', ['de-CH', 'en-US']), 'de')
  assert.equal(resolveLocale(undefined, ['fr-FR', 'en-GB', 'de-DE']), 'en')
  assert.equal(resolveLocale('system', ['fr-FR', 'it']), 'en')
  assert.equal(resolveLocale('system', []), 'en')
  assert.equal(resolveLocale('system', ['DE_at']), 'de')
})

test('Eingestellte Sprache schlägt die Systemsprache', () => {
  assert.equal(resolveLocale('de', ['en-US']), 'de')
  assert.equal(resolveLocale('en', ['de-DE']), 'en')
})

test('Deutsch zeigt den Quelltext, Englisch die Übersetzung, beide mit Platzhaltern', () => {
  const before = getLocale()
  try {
    setLocale('de')
    assert.equal(t('Sprache'), 'Sprache')
    assert.equal(t('Gestern {time}', { time: '09:30' }), 'Gestern 09:30')
    setLocale('en')
    assert.equal(t('Sprache'), 'Language')
    assert.equal(t('Gestern {time}', { time: '9:30 AM' }), 'Yesterday 9:30 AM')
  } finally {
    setLocale(before)
  }
})

test('Einzahl und Mehrzahl', () => {
  const before = getLocale()
  try {
    setLocale('en')
    assert.equal(tn(1, 'Heute', 'Gestern'), 'Today')
    assert.equal(tn(2, 'Heute', 'Gestern'), 'Yesterday')
  } finally {
    setLocale(before)
  }
})

test('Sprachwechsel landet als Einstellung in den Nutzungsdaten', () => {
  const base = { theme: 'system', notifications: true, notificationSound: true, showMessagePreview: true, runAllAccounts: true, compactChatList: false } satisfies AppSettings
  assert.deepEqual(settingsChanges(base, { ...base, language: 'en' }), [{ event: 'setting_changed', props: { setting: 'language', value: 'en' } }])
  assert.deepEqual(settingsChanges({ ...base, language: 'system' }, base), [])
})

test('Wörterbücher: gleiche Platzhalter, keine widersprüchlichen Doppel', async () => {
  const { readdir } = await import('node:fs/promises')
  const dir = new URL('../src/shared/i18n/en/', import.meta.url)
  const seen = new Map<string, { text: string; file: string }>()
  const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',')
  for (const file of await readdir(dir)) {
    if (file === 'index.ts') continue
    const dict = (await import(new URL(file, dir).href)).default as Record<string, string>
    for (const [key, text] of Object.entries(dict)) {
      assert.equal(names(text), names(key.replace(/##.*$/s, '')), `Platzhalter in ${file}: ${key}`)
      assert.doesNotMatch(text, /—/, `Geviertstrich in ${file}: ${key}`)
      const prev = seen.get(key)
      assert.ok(!prev || prev.text === text, `„${key}“ steht in ${prev?.file} und ${file} verschieden übersetzt`)
      seen.set(key, { text, file })
    }
  }
})
