import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ACCENTS, accentChoice, accentTones } from '../src/renderer/src/lib/accent.ts'

const rgb = (h: string) => {
  const n = parseInt(h.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
const lum = (h: string) => {
  const [r, g, b] = rgb(h).map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}
// Wie color-mix(in srgb, fill t%, bg) in styles.css
const mix = (bg: string, fill: string, t: number) =>
  '#' + rgb(bg).map((v, i) => Math.round(v + (rgb(fill)[i] - v) * t).toString(16).padStart(2, '0')).join('')

// Flächen aus styles.css ([data-design='orbis']): Karte, Seite, Liste, Auswahl, Seitenleiste
const BG = {
  light: ['#ffffff', '#f7f6f3', '#f0eee9', '#ebe8e1'],
  dark: ['#1c1c1c', '#121212', '#161616', '#282828', '#0c0c0c']
}

test('accentChoice nimmt nur Namen aus der Auswahl, sonst Gelb', () => {
  assert.equal(accentChoice(undefined), 'amber')
  assert.equal(accentChoice('blue'), 'blue')
  assert.equal(accentChoice('#12ab34'), 'amber')
  assert.equal(accentChoice('toString'), 'amber')
})

test('Standard ist das Gelb aus Orbis', () => {
  assert.equal(accentTones(undefined, true).fill, '#f0b040')
})

for (const [name, modes] of Object.entries(ACCENTS)) {
  for (const mode of ['light', 'dark'] as const) {
    test(`Kontraste ${name} ${mode}`, () => {
      const t = modes[mode]
      assert.ok(contrast(t.fill, t.on) >= 4.5, 'Schrift auf der Fläche')
      for (const bg of BG[mode]) {
        assert.ok(contrast(t.text, bg) >= 4.5, `Schrift auf ${bg}`)
        assert.ok(contrast(t.mark, bg) >= 3, `Symbol auf ${bg}`)
      }
      // Hinterlegung mit 16–18 % Akzent: Seitenleiste, Chat-Tab, gezeigte Woche
      for (const bg of BG[mode]) {
        assert.ok(contrast(t.text, mix(bg, t.fill, 0.16)) >= 4.5, `Schrift auf Hinterlegung über ${bg}`)
        assert.ok(contrast(t.mark, mix(bg, t.fill, 0.18)) >= 3, `Symbol auf Hinterlegung über ${bg}`)
      }
    })
  }
}
