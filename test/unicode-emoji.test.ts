import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseUnicodeEmoji, withSkinTone, type UnicodeEmojiData } from '../src/renderer/src/lib/unicode-emoji.ts'

const data = JSON.parse(readFileSync(new URL('../src/renderer/src/lib/unicode-emoji.json', import.meta.url), 'utf8')) as UnicodeEmojiData
const all = parseUnicodeEmoji(data)
const items = all.flatMap((c) => c.items)
const find = (emoji: string) => items.find((e) => e.emoji === emoji)

test('Katalog enthält alle Gruppen, auch Flaggen, und keine Hautton-Bausteine', () => {
  assert.deepEqual(
    all.map((c) => c.titleEn),
    ['Smileys & emotion', 'People & body', 'Animals & nature', 'Food & drink', 'Travel & places', 'Activities', 'Objects', 'Symbols', 'Flags']
  )
  assert.ok(items.length > 1900, `nur ${items.length} Emojis`)
  for (const e of ['😀', '🫠', '🫶', '🇩🇪', '🏳️‍🌈', '🏴‍☠️', '❤️‍🔥', '🧑‍💻', '🪿', '🫎']) assert.ok(find(e), `${e} fehlt`)
  assert.equal(find('🏻'), undefined)
  assert.equal(new Set(items.map((e) => e.id)).size, items.length)
})

test('Namen und Suchwörter auf Deutsch und Englisch', () => {
  const flag = find('🇩🇪')!
  assert.equal(flag.name, 'Flagge: Deutschland')
  assert.equal(flag.nameEn, 'Flag: Germany')
  assert.ok(flag.search.includes('deutschland') && flag.search.includes('germany'))
  // GitHub-Kurzcodes helfen beim Suchen
  assert.ok(find('👍')!.search.split(' ').includes('+1'))
})

test('Hauttöne: fünf Varianten, bei zwei Personen beide gleich', () => {
  const thumb = find('👍')!
  assert.deepEqual(thumb.tones, ['👍🏻', '👍🏼', '👍🏽', '👍🏾', '👍🏿'])
  assert.equal(withSkinTone(thumb, 0), '👍')
  assert.equal(withSkinTone(thumb, 3), '👍🏽')
  assert.equal(withSkinTone(find('😀')!, 3), '😀')
  assert.equal(withSkinTone(find('🧑‍🤝‍🧑')!, 5), '🧑🏿‍🤝‍🧑🏿')
})

test('Was das System nicht zeichnen kann, fehlt, auch einzelne Hauttöne', () => {
  const asked = new Map<string, number>()
  const old = parseUnicodeEmoji(data, (emoji, v) => {
    asked.set(emoji, v)
    return v <= 16
  })
  const left = old.flatMap((c) => c.items)
  assert.ok(left.some((e) => e.emoji === '🫠'), 'Emoji 14 bleibt')
  assert.ok(!left.some((e) => e.emoji === '🫪'), 'Emoji 17 fehlt')
  assert.ok(left.length < items.length)
  // Jedes Emoji einzeln, auch ZWJ-Folgen
  assert.equal(asked.get('🐦‍⬛'), 15)
  // 👯 gibt es seit 0.6, seine Hauttöne erst seit 17: Emoji ja, Töne nein
  assert.equal(asked.get('👯🏻'), 17)
  const dancers = left.find((e) => e.emoji === '👯')!
  assert.equal(dancers.tones, undefined)
  assert.equal(withSkinTone(dancers, 3), '👯')
  assert.ok(left.find((e) => e.emoji === '👍')!.tones)
})
