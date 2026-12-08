import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clampWidth, COLUMNS, dragLimit, parseWidth } from '../src/renderer/src/lib/pane-width.ts'

const list = COLUMNS.list

test('Spaltenbreite bleibt zwischen Minimum und Maximum', () => {
  assert.equal(clampWidth(list, 100), list.min)
  assert.equal(clampWidth(list, 400.4), 400)
  assert.equal(clampWidth(list, 2000), list.max)
})

test('Beim Ziehen wächst die Spalte nur so weit, wie der Inhalt rechts Platz abgibt', () => {
  assert.equal(dragLimit(list, 312, 100), 412)
  assert.equal(dragLimit(list, 312, 10_000), list.max)
  // Inhalt schon schmaler als sein Minimum: Spalte bleibt, wie sie ist
  assert.equal(dragLimit(list, 312, -50), 312)
  assert.equal(clampWidth(list, 500, dragLimit(list, 312, 100)), 412)
})

test('Gespeicherte Breite gilt nur, wenn sie eine gültige Zahl im Rahmen ist', () => {
  assert.equal(parseWidth(list, '400'), 400)
  assert.equal(parseWidth(list, null), null)
  assert.equal(parseWidth(list, ''), null)
  assert.equal(parseWidth(list, 'abc'), null)
  assert.equal(parseWidth(list, '10'), null)
  assert.equal(parseWidth(list, '99999'), null)
})
