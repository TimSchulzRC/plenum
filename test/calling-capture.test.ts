import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answerDirection, cameraConstraints, micConstraints, shareDirection } from '../src/shared/calling/capture.ts'

test('Mikrofon: gewähltes Gerät und Rauschunterdrückung mit exact, sonst nimmt Chromium die offene Quelle', () => {
  const [first, ...rest] = micConstraints('mic-2', false, false)
  assert.deepEqual(first.deviceId, { exact: 'mic-2' })
  assert.deepEqual(first.noiseSuppression, { exact: false })
  assert.equal(first.echoCancellation, true)
  assert.equal(first.autoGainControl, true)
  assert.equal(rest.length, 0, 'beim Wechsel im Anruf kein Rückfall, das alte Mikrofon bleibt')
})

test('Mikrofon beim Anrufstart: fehlt das gewählte Gerät, das Standardgerät', () => {
  const list = micConstraints('weg', true, true)
  assert.equal(list.length, 2)
  assert.deepEqual(list[0].deviceId, { exact: 'weg' })
  assert.equal(list[1].deviceId, undefined)
  assert.deepEqual(list[1].noiseSuppression, { exact: true })
})

test('ohne gewähltes Gerät nur ein Versuch', () => {
  assert.equal(micConstraints(undefined, true, true).length, 1)
  assert.equal(cameraConstraints(undefined, true).length, 1)
})

test('Kamera: gewähltes Gerät mit exact, Auflösung nur ideal', () => {
  const [first, second] = cameraConstraints('cam-2', true)
  assert.deepEqual(first.deviceId, { exact: 'cam-2' })
  assert.deepEqual(first.width, { ideal: 1280 })
  assert.equal(second.deviceId, undefined)
  assert.equal(cameraConstraints('cam-2', false).length, 1)
})

test('Freigabe sendet nur, auch in Besprechungen, wo die Zeile vorher empfängt (wie Teams)', () => {
  assert.equal(shareDirection(true, true), 'sendonly', 'Besprechung: nicht sendrecv')
  assert.equal(shareDirection(true, false), 'sendonly')
  assert.equal(shareDirection(false, true), 'recvonly', 'nach dem Teilen wieder fremde Freigaben empfangen')
  assert.equal(shareDirection(false, false), 'inactive')
})

test('Freigabe oder Kamera der Gegenseite kommt an, auch wenn die Zeile im eigenen Angebot inaktiv war', () => {
  assert.equal(answerDirection('inactive', 'sendonly'), 'recvonly', 'Gegenseite teilt im selbst begonnenen 1:1-Anruf')
  assert.equal(answerDirection('inactive', 'sendrecv'), 'recvonly')
  assert.equal(answerDirection('inactive', 'recvonly'), 'inactive', 'Gegenseite sendet nichts')
  assert.equal(answerDirection('inactive', 'inactive'), 'inactive')
  assert.equal(answerDirection('sendonly', 'sendrecv'), 'sendonly', 'eigene Freigabe bleibt sendonly')
  assert.equal(answerDirection('sendrecv', 'sendonly'), 'sendrecv')
})
