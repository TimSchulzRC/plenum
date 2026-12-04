import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanTranscript, mergeTranscript, transcriptText } from '../src/shared/transcript.ts'

test('Zeilen aus der Web-App: nur gültige, ohne fremde Felder', () => {
  const list = cleanTranscript([
    { id: 'c/4', text: 'Hendel, Sebastian hat die Transkription gestartet', event: true },
    { id: 'c/5', speaker: ' Hendel, Sebastian ', time: '15:57', text: ' nicht beitreten. ', html: '<b>x</b>' },
    { id: 'c/6', text: '   ' },
    { text: 'ohne id' },
    'kaputt',
    { id: 'c/7', speaker: 42, text: 'Ja.', event: 'true' }
  ])
  assert.deepEqual(list, [
    { id: 'c/4', text: 'Hendel, Sebastian hat die Transkription gestartet', event: true },
    { id: 'c/5', speaker: 'Hendel, Sebastian', time: '15:57', text: 'nicht beitreten.' },
    { id: 'c/7', text: 'Ja.' }
  ])
  assert.deepEqual(cleanTranscript(null), [])
})

test('Gewachsene Zeilen ersetzen, neue anhängen, Reihenfolge bleibt', () => {
  const a = [
    { id: '1', speaker: 'Anna', text: 'Hallo' },
    { id: '2', speaker: 'Ben', text: 'Moin' }
  ]
  const next = mergeTranscript(a, [
    { id: '2', speaker: 'Ben', text: 'Moin, alle da?' },
    { id: '3', speaker: 'Anna', text: 'Ja.' }
  ])
  assert.deepEqual(
    next.map((e) => e.text),
    ['Hallo', 'Moin, alle da?', 'Ja.']
  )
  assert.equal(a[1].text, 'Moin')
  assert.equal(mergeTranscript(a, []), a)
})

test('Als Text: Name und Zeit nur beim Wechsel der Person', () => {
  const text = transcriptText([
    { id: '0', text: 'Anna hat die Transkription gestartet', event: true },
    { id: '1', speaker: 'Anna', time: '15:57', text: 'Hallo.' },
    { id: '2', speaker: 'Anna', time: '15:57', text: 'Alle da?' },
    { id: '3', speaker: 'Ben', time: '15:58', text: 'Ja.' }
  ])
  assert.equal(text, '[Anna hat die Transkription gestartet]\n\nAnna (15:57)\nHallo.\nAlle da?\n\nBen (15:58)\nJa.')
})

test('Später gelieferte ältere Zeile rückt nach ihrer Nummer ein', () => {
  const list = mergeTranscript([], [
    { id: 'call/5', speaker: 'Anna', text: 'Hallo' },
    { id: 'call/7', speaker: 'Anna', text: 'Alle da?' }
  ])
  const next = mergeTranscript(list, [{ id: 'call/4', text: 'Anna hat die Transkription gestartet', event: true }])
  assert.deepEqual(
    next.map((e) => e.id),
    ['call/4', 'call/5', 'call/7']
  )
})
