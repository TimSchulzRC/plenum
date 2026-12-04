import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SwipeGesture, swipeThreshold } from '../src/renderer/src/lib/mail-swipe.ts'

// Trackpad: viele kleine Schritte, danach Nachlaufen mit kleiner werdenden Werten
const swipe = (g: SwipeGesture, steps: [number, number][]) => steps.map(([x, y]) => g.wheel(x, y))

test('Wischen nach links: Zeile folgt den Fingern und löst ab der Schwelle aus', () => {
  const g = new SwipeGesture(360)
  assert.equal(swipeThreshold(360), 108)
  // Finger nach links: deltaX positiv, wie beim Scrollen nach rechts
  assert.deepEqual(swipe(g, [[10, 1], [20, 0], [30, 2]]), [true, true, true])
  assert.equal(g.dx, -60)
  assert.equal(g.armed, false)
  assert.deepEqual(g.end(), { side: 'left', commit: false })
  swipe(g, [[30, 0], [25, 0]])
  assert.equal(g.armed, true)
  assert.deepEqual(g.end(), { side: 'left', commit: true })
})

test('Wischen nach rechts und zurück: Richtung zählt am Ende', () => {
  const g = new SwipeGesture(360)
  swipe(g, [[-40, 0], [-90, 0]])
  assert.deepEqual(g.end(), { side: 'right', commit: true })
  swipe(g, [[100, 0]])
  assert.deepEqual(g.end(), { side: 'right', commit: false })
  swipe(g, [[30, 0]])
  assert.equal(g.end(), undefined, 'genau in der Mitte: nichts')
})

test('Senkrecht begonnen: Liste scrollt, waagrechte Anteile zählen nicht', () => {
  const g = new SwipeGesture(360)
  assert.deepEqual(swipe(g, [[2, 12], [200, 3]]), [false, false])
  assert.equal(g.dx, 0)
  assert.equal(g.end(), undefined)
})

test('Senkrechtes Rad während des Wischens: Liste scrollt, Zeile bleibt stehen', () => {
  const g = new SwipeGesture(360)
  swipe(g, [[-40, 0]])
  assert.equal(g.wheel(0, 30), false)
  assert.equal(g.dx, 40)
  assert.equal(g.wheel(-10, 2), true)
  assert.equal(g.dx, 50)
})

test('Nicht weiter als die Zeile breit ist', () => {
  const g = new SwipeGesture(300)
  swipe(g, [[250, 0], [250, 0]])
  assert.equal(g.dx, -300)
})

test('Seitliches Mausrad in Zeilen: eine Zeile sind 16 px', () => {
  const g = new SwipeGesture(360)
  g.wheel(-3, 0, 1)
  g.wheel(-3, 0, 1)
  assert.equal(g.dx, 96)
  g.wheel(-1, 0, 1)
  assert.deepEqual(g.end(), { side: 'right', commit: true })
})

test('Leeres Ereignis legt die Richtung nicht fest', () => {
  const g = new SwipeGesture(360)
  assert.equal(g.wheel(0, 0), false)
  assert.equal(g.axis, undefined)
  assert.equal(g.wheel(-20, 0), true)
})

test('Richtung mit „Keine“: Die Zeile bleibt auf dieser Seite stehen', () => {
  const g = new SwipeGesture(360, { left: false, right: true })
  assert.equal(g.wheel(50, 0), true, 'waagrecht bleibt die Geste trotzdem, die Liste scrollt nicht')
  assert.equal(g.dx, 0)
  assert.equal(g.end(), undefined)
  g.wheel(-150, 0)
  assert.deepEqual(g.end(), { side: 'right', commit: true })
})
