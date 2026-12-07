import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeTranscript, transcriptText } from '../src/shared/transcript.ts'

test('Zeilen übernehmen und als Text kopieren', () => {
  const list = mergeTranscript([], [
    { id: '0', text: 'Anna hat die Transkription gestartet.', event: true },
    { id: '1', speaker: 'Anna', at: 1, text: 'Hallo' },
    { id: '2', speaker: 'Ben', at: 3, text: 'Ja.' }
  ])
  const next = mergeTranscript(list, [
    { id: '1', speaker: 'Anna', at: 1, text: 'Hallo.' },
    { id: '3', speaker: 'Ben', at: 4, text: 'Alle da.' }
  ])
  assert.equal(list[1].text, 'Hallo')
  assert.equal(transcriptText(next, (ms) => `0${ms}:00`), '[Anna hat die Transkription gestartet.]\n\nAnna (01:00)\nHallo.\n\nBen (03:00)\nJa.\nAlle da.')
})
