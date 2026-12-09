import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ACCENT_PALETTE, accentChoice, accentTones, contrast } from '../src/renderer/src/lib/accent.ts'

test('accentChoice nimmt Palettennamen und #rrggbb, sonst Gelb', () => {
  assert.equal(accentChoice(undefined), 'amber')
  assert.equal(accentChoice('teal'), 'teal')
  assert.equal(accentChoice('#ABCDEF'), '#abcdef')
  assert.equal(accentChoice('red; color: x'), 'amber')
  assert.equal(accentChoice('#abc'), 'amber')
})

test('accentTones: Standard ist das Gelb aus Orbis, je Modus ein Ton', () => {
  assert.equal(accentTones(undefined, false).accent, '#be780a')
  assert.equal(accentTones(undefined, true).accent, '#f0b040')
  assert.equal(accentTones('#123456', true).accent, '#123456')
})

test('accentTones: Schrift erreicht 4.5:1 für jede Palettenfarbe und eigene Farben', () => {
  const values = [...Object.keys(ACCENT_PALETTE), '#ffee00', '#000000', '#ffffff', '#7f7f7f']
  for (const v of values) {
    assert.ok(contrast(accentTones(v, false).text, '#ebe8e1') >= 4.5, `hell ${v}`)
    assert.ok(contrast(accentTones(v, true).text, '#282828') >= 4.5, `dunkel ${v}`)
  }
})

test('accentTones: Häkchen auf hellem Gelb ist dunkel, auf dunklem Blau weiß', () => {
  assert.equal(accentTones('#ffee00', false).on, '#121212')
  assert.equal(accentTones('#1f3a8a', false).on, '#ffffff')
})
