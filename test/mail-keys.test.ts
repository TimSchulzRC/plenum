import assert from 'node:assert/strict'
import { test } from 'node:test'
import { arrowBelongsElsewhere, keyBelongsElsewhere, mailKeyAction, mailStep, nextAfterRemove, stepIndex } from '../src/shared/mail-keys.ts'

test('Entfernen legt die Mail in den Papierkorb, Backspace archiviert', () => {
  assert.equal(mailKeyAction({ key: 'Delete' }), 'delete')
  assert.equal(mailKeyAction({ key: 'Backspace' }), 'archive')
  assert.equal(mailKeyAction({ key: 'a' }), null)
  assert.equal(mailKeyAction({ key: 'Enter' }), null)
})

test('Mit Sondertasten bleibt die Taste, was sie ist', () => {
  assert.equal(mailKeyAction({ key: 'Backspace', meta: true }), null)
  assert.equal(mailKeyAction({ key: 'Backspace', alt: true }), null)
  assert.equal(mailKeyAction({ key: 'Delete', control: true }), null)
  assert.equal(mailKeyAction({ key: 'Delete', shift: true }), null)
})

test('In Feldern, Editoren, Dialogen und Menüs gehört die Taste dorthin', () => {
  const el = (match: string | null, isContentEditable = false) => ({
    isContentEditable,
    closest: (sel: string) => (match && sel.split(',').some((s) => s.trim().startsWith(match)) ? {} : null)
  })
  assert.equal(keyBelongsElsewhere(null), false)
  assert.equal(keyBelongsElsewhere(el(null)), false, 'Zeile der Liste oder Knopf')
  assert.equal(keyBelongsElsewhere(el('input')), true)
  assert.equal(keyBelongsElsewhere(el('textarea')), true)
  assert.equal(keyBelongsElsewhere(el('[contenteditable]')), true)
  assert.equal(keyBelongsElsewhere(el(null, true)), true, 'Editor erbt contenteditable')
  assert.equal(keyBelongsElsewhere(el('[role="dialog"]')), true)
  assert.equal(keyBelongsElsewhere(el('[role="menu"]')), true)
})

test('Pfeil hoch und runter wechseln die Mail, mit Sondertasten nicht', () => {
  assert.equal(mailStep({ key: 'ArrowDown' }), 1)
  assert.equal(mailStep({ key: 'ArrowUp' }), -1)
  assert.equal(mailStep({ key: 'ArrowLeft' }), null)
  assert.equal(mailStep({ key: 'ArrowDown', shift: true }), null)
  assert.equal(mailStep({ key: 'ArrowUp', meta: true }), null)
})

test('Pfeile bleiben am Rand der Liste stehen, ohne offene Mail beginnt Pfeil runter oben', () => {
  assert.equal(stepIndex(3, 0, 1), 1)
  assert.equal(stepIndex(3, 1, -1), 0)
  assert.equal(stepIndex(3, 2, 1), null)
  assert.equal(stepIndex(3, 0, -1), null)
  assert.equal(stepIndex(3, -1, 1), 0)
  assert.equal(stepIndex(3, -1, -1), null)
  assert.equal(stepIndex(0, -1, 1), null)
})

test('Nach Archivieren oder Löschen öffnet die Mail darunter, an letzter Stelle die darüber', () => {
  assert.equal(nextAfterRemove(3, 0), 1)
  assert.equal(nextAfterRemove(3, 1), 2)
  assert.equal(nextAfterRemove(3, 2), 1)
  assert.equal(nextAfterRemove(1, 0), null, 'letzte Mail im Ordner')
  assert.equal(nextAfterRemove(3, -1), null, 'Mail nicht in der Liste')
})

test('Pfeile gehören Leisten, Reitern und Feldern', () => {
  const el = (match: string | null) => ({ closest: (sel: string) => (match && sel.split(',').some((s) => s.trim().startsWith(match)) ? {} : null) })
  assert.equal(arrowBelongsElsewhere(null), false)
  assert.equal(arrowBelongsElsewhere(el(null)), false)
  assert.equal(arrowBelongsElsewhere(el('input')), true)
  assert.equal(arrowBelongsElsewhere(el('[role="toolbar"]')), true)
  assert.equal(arrowBelongsElsewhere(el('[role="tablist"]')), true)
})
