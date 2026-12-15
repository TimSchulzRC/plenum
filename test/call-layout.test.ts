import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shownStreams, stageModel, streamSpeaking } from '../src/renderer/src/call/layout.ts'
import type { BridgeStream } from '../src/renderer/src/call/bridge.ts'
import type { CallParticipant, CallState } from '../src/shared/types.ts'

function call(participants: CallParticipant[], extra: Partial<CallState> = {}): CallState {
  return { accountId: 'a', phase: 'in-call', title: 'Sync', muted: false, cameraOn: true, sharing: false, handRaised: false, soundMuted: false, volume: 100, participants, available: {}, ...extra }
}
function cam(id: string, label: string, kind: BridgeStream['kind'] = 'camera'): BridgeStream {
  return { streamId: id, label, kind, media: null }
}

test('Teilnehmer ohne Video bekommen eine Kachel, auch wenn Teams sie nicht als stumm meldet', () => {
  const state = call([
    { id: 'Müller, Anna', name: 'Müller, Anna', hasVideo: true },
    { id: 'Wolf, Hanna', name: 'Wolf, Hanna' },
    { id: 'Neumann, Ida', name: 'Neumann, Ida' },
    { id: '__self', name: 'Schulz, Tim', isMe: true }
  ])
  const m = stageModel(state, [cam('t1', 'Müller, Anna'), cam('s', 'Du', 'self')], 'gallery', null)
  assert.deepEqual(
    m.tiles.map((t) => t.label),
    ['Müller, Anna', 'Wolf, Hanna', 'Neumann, Ida']
  )
})

test('Wer laut Teams Video hat, aber keinen Stream liefert, erscheint als Avatar', () => {
  const state = call([
    { id: 'Müller, Anna', name: 'Müller, Anna', hasVideo: true },
    { id: 'Weber, Clara', name: 'Weber, Clara', hasVideo: true }
  ])
  const m = stageModel(state, [cam('t1', 'Müller, Anna')], 'gallery', null)
  assert.deepEqual(
    m.tiles.map((t) => t.label),
    ['Müller, Anna', 'Weber, Clara']
  )
})

test('Kein doppelter Avatar, solange ein Video keinem Namen zugeordnet ist', () => {
  const state = call([{ id: 'Weber, Clara', name: 'Weber, Clara', hasVideo: true }, { id: 'Wolf, Hanna', name: 'Wolf, Hanna' }])
  const m = stageModel(state, [cam('t1', 'Teilnehmer')], 'gallery', null)
  assert.deepEqual(
    m.tiles.map((t) => t.label),
    ['Teilnehmer', 'Wolf, Hanna']
  )
})

test('Kompaktansicht überträgt nur das eine sichtbare Video', () => {
  const streams = [cam('t1', 'Müller, Anna'), cam('t2', 'Schmidt, Ben'), cam('s', 'Du', 'self')]
  const state = call([])
  assert.deepEqual(shownStreams(state, streams, 'gallery', null, true), ['t1'])
  assert.deepEqual(shownStreams(state, streams, 'gallery', null, false).sort(), ['s', 't1', 't2'])
})

test('Eigene Kamera wird nur übertragen, wenn sie an ist', () => {
  const streams = [cam('t1', 'Müller, Anna'), cam('s', 'Du', 'self')]
  assert.deepEqual(shownStreams(call([], { cameraOn: false }), streams, 'gallery', null, false), ['t1'])
  assert.deepEqual(shownStreams(call([], { phase: 'prejoin', cameraOn: true }), streams, 'gallery', null, false), ['s'])
  assert.deepEqual(shownStreams(call([], { phase: 'lobby' }), streams, 'gallery', null, false), [])
})

test('Bei Bildschirmfreigabe: Freigabe plus höchstens acht Videos im Streifen', () => {
  const streams = [cam('screen', 'Müller, Anna (Bildschirm)', 'screen'), ...Array.from({ length: 10 }, (_, i) => cam(`t${i}`, `Person ${i}`))]
  const shown = shownStreams(call([], { cameraOn: false }), streams, 'gallery', null, false)
  assert.equal(shown.length, 9)
  assert.ok(shown.includes('screen'))
})

test('Sprechanzeige folgt der Teilnehmerliste, nicht dem zuletzt dominanten Stream', () => {
  const state = call([
    { id: 'me', name: 'Schulz, Tim', isMe: true, speaking: true },
    { id: 'a', name: 'Müller, Anna', hasVideo: true, speaking: false },
    { id: 'b', name: 'Wolf, Hanna', speaking: true }
  ])
  // In Besprechungen heißt speaking am Stream „zuletzt dominant“, auch wenn gerade Stille ist
  const anna = { ...cam('t1', 'Müller, Anna'), speaking: true }
  const self = cam('s', 'Du', 'self')
  const m = stageModel(state, [anna, self], 'gallery', null)
  assert.deepEqual(
    m.tiles.map((t) => [t.label, t.speaking]),
    [
      ['Müller, Anna', false],
      ['Wolf, Hanna', true]
    ]
  )
  assert.equal(streamSpeaking(self, state.participants), true)
  assert.equal(streamSpeaking(anna, state.participants), false)
  assert.equal(streamSpeaking(cam('sc', 'Müller, Anna (Bildschirm)', 'screen'), state.participants), false)
  // Ohne passenden Teilnehmer bleibt der Rahmen aus, auch wenn der Stream zuletzt dominant war
  assert.equal(streamSpeaking({ ...cam('t9', 'Teilnehmer'), speaking: true }, state.participants), false)
})

test('Sprechanzeige ordnet Kameras über die Stream-ID zu, auch bei gleichen Namen', () => {
  const state = call([
    { id: 'a1', name: 'Kim Muster', hasVideo: true, streamId: 'r1', speaking: false },
    { id: 'a2', name: 'Kim Muster', hasVideo: true, streamId: 'r2', speaking: true }
  ])
  const m = stageModel(state, [cam('r1', 'Kim Muster'), cam('r2', 'Kim Muster')], 'gallery', null)
  assert.deepEqual(
    m.tiles.map((t) => [t.key, t.participant?.id, t.speaking]),
    [
      ['r1', 'a1', false],
      ['r2', 'a2', true]
    ]
  )
})

test('Wer den Bildschirm teilt, steht im Streifen neben der Freigabe, auch in großen Besprechungen', () => {
  const others = Array.from({ length: 10 }, (_, i): CallParticipant => ({ id: `p${i}`, name: `Person ${i}` }))
  const state = call([{ id: 'me', name: 'Schulz, Tim', isMe: true }, ...others, { id: 'anna', name: 'Müller, Anna', sharing: true, speaking: true }], { cameraOn: false })
  const streams = [cam('screen', 'Müller, Anna (Bildschirm)', 'screen'), cam('t1', 'Person 0')]
  const m = stageModel(state, streams, 'gallery', null)
  assert.equal(m.main?.streamId, 'screen')
  assert.equal(m.strip.length, 8)
  assert.deepEqual([m.strip[0].label, m.strip[0].speaking], ['Müller, Anna', true])
})
