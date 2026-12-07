import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cameraConstraints, micConstraints, SHARE_CONSTRAINTS } from '../src/shared/calling/capture.ts'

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

test('Teilen: höchstens 1920 × 1080 wie Teams, nur max, damit das Seitenverhältnis bleibt', () => {
  assert.deepEqual(SHARE_CONSTRAINTS.width, { max: 1920 })
  assert.deepEqual(SHARE_CONSTRAINTS.height, { max: 1080 })
  // max-fs 8160 Makroblöcke, die Grenze, die Teams beim Teilen empfängt
  assert.ok(Math.ceil(1920 / 16) * Math.ceil(1080 / 16) <= 8160)
  // max-fps 1500 (Hundertstel) beim Empfang, Teams sendet höchstens 15
  assert.equal((SHARE_CONSTRAINTS.frameRate as ConstrainDoubleRange).max, 15)
})
