import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isSpeaking, LevelHold, meetingSpeaker } from '../src/shared/calling/speaking.ts'

test('Leise Sprache zählt, Rauschen nicht', () => {
  assert.equal(isSpeaking(0), false)
  assert.equal(isSpeaking(0.01), false)
  assert.equal(isSpeaking(0.05), true)
  assert.equal(isSpeaking(0.3), true)
})

test('Der Pegel hält über kurze Pausen zwischen Wörtern und fällt danach ab', () => {
  const h = new LevelHold(3)
  assert.equal(h.push(0.3), 0.3)
  assert.equal(h.push(0), 0.3)
  assert.equal(h.push(0), 0.3)
  assert.equal(h.push(0), 0)
  h.push(0.2)
  h.reset()
  assert.equal(h.push(0), 0)
})

test('Besprechung: der dominante Sprecher spricht nur, solange Ton kommt', () => {
  assert.equal(meetingSpeaker([42, 7], 0.2), 42)
  // Stille: Teams behält den letzten Sprecher im Verlauf, die Anzeige geht trotzdem aus
  assert.equal(meetingSpeaker([42, 7], 0), undefined)
  assert.equal(meetingSpeaker([], 0.2), undefined)
})
