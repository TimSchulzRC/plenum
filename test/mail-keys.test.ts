import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keyBelongsElsewhere, mailKeyAction } from '../src/shared/mail-keys.ts'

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
