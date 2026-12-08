import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accentFill } from '../src/main/accent-fill.ts'

const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const contrast = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => linear(parseInt(hex.slice(i, i + 2), 16) / 255))
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05)
}

test('Knopffläche hält 4.5:1 für weiße Schrift, auch bei hellen Akzenten', () => {
  // Blau, Lila, Rosa, Rot, Orange, Gelb, Grün, Graphit wie in den Systemeinstellungen von macOS
  for (const accent of ['007aff', '0a84ff', 'a550a7', 'f74f9e', 'ff5257', 'f7821b', 'ffc600', '62ba46', '8c8c8c']) {
    const fill = accentFill(accent)
    assert.ok(contrast(fill) >= 4.5, `${accent} → ${fill}: ${contrast(fill).toFixed(2)}`)
  }
})

test('Dunkle Akzente bleiben unverändert', () => {
  assert.equal(accentFill('1d4ed8'), '#1d4ed8')
})

test('Gelb wird deutlich dunkler, Blau nur wenig', () => {
  assert.notEqual(accentFill('ffc600'), '#ffc600')
  assert.ok(contrast(accentFill('ffc600')) < 5)
  const blue = accentFill('007aff')
  assert.ok(parseInt(blue.slice(5, 7), 16) >= 0xe0, blue)
})
