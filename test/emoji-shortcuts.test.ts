import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { shortcutAt } from '../src/renderer/src/lib/emoji-shortcuts.ts'

const catalog = JSON.parse(readFileSync(new URL('../src/renderer/src/lib/teams-emoji.json', import.meta.url), 'utf8')) as { shortcuts: Record<string, string> }
const table = new Map(Object.entries(catalog.shortcuts))

test('Katalog bringt die gängigen Kürzel mit', () => {
  assert.equal(table.get(':D'), '😄')
  assert.equal(table.get(':)'), '🙂')
  assert.equal(table.get(';)'), '😉')
  assert.equal(table.get('<3'), '❤️')
  assert.equal(table.get('(like)'), '👍')
  // Die Form mit dem Code vorn tippt niemand
  assert.ok(![...table.keys()].some((k) => /^\([0-9a-f]{4,}/.test(k)))
})

test('Kürzel am Textanfang und nach Leerraum', () => {
  assert.deepEqual(shortcutAt(':D', table), { length: 2, emoji: '😄' })
  assert.deepEqual(shortcutAt('na gut :)', table), { length: 2, emoji: '🙂' })
  assert.deepEqual(shortcutAt('na gut :-)', table), { length: 3, emoji: '🙂' })
  assert.deepEqual(shortcutAt('Danke (like)', table), { length: 6, emoji: '👍' })
})

test('Klammerformen auch groß geschrieben, Gesichter nur wie im Katalog', () => {
  assert.deepEqual(shortcutAt('(Like)', table), { length: 6, emoji: '👍' })
  assert.equal(shortcutAt(':Ö', table), null)
})

test('Mitten im Wort oder in Adressen bleibt alles, wie es ist', () => {
  assert.equal(shortcutAt('a:D', table), null)
  assert.equal(shortcutAt('https:/', table), null)
  assert.equal(shortcutAt('max(', table), null)
  assert.equal(shortcutAt('', table), null)
  assert.equal(shortcutAt('hallo ', table), null)
})
