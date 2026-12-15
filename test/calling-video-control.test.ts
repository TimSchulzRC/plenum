import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseVideoControl, scaleFor, sendHeight } from '../src/shared/calling/video-control.ts'

const body = (info: unknown, sequenceNumber = 7) => ({ controlVideoStreaming: { sequenceNumber, controlInfo: [info] } })

test('parseVideoControl: Grenzen aus fmtParams, Schlüsselbild ohne KeyFrame-Angabe', () => {
  const c = parseVideoControl(body({ sourceId: 1234, fmtParams: 'max-fs=920;max-mbps=27600;max-fps=1500;max-br=575' }))
  assert.deepEqual(c, { sourceId: 1234, sequence: 7, maxFs: 920, maxFps: 15, maxBitrate: 690_000, keyFrame: true })
})

test('parseVideoControl: KeyFrame=0 verlangt kein Schlüsselbild, sequence-number geht vor', () => {
  const c = parseVideoControl(body({ sourceId: 1, fmtParams: 'max-fs=3600;KeyFrame=0;sequence-number=42' }))
  assert.equal(c?.keyFrame, false)
  assert.equal(c?.sequence, 42)
  assert.equal(c?.maxFps, undefined)
  assert.equal(c?.maxBitrate, undefined)
})

test('parseVideoControl: bei mehreren Stufen gilt die größte, Schlüsselbild wenn eine es will', () => {
  const c = parseVideoControl(body({ sourceId: 1, fmtParamsList: ['rid=1;max-fs=240;KeyFrame=1', 'rid=3;max-fs=3600;max-fps=3000;KeyFrame=0'] }))
  assert.equal(c?.maxFs, 3600)
  assert.equal(c?.maxFps, 30)
  assert.equal(c?.keyFrame, true)
})

test('parseVideoControl: controlInfo als Objekt, ohne Inhalt null', () => {
  assert.equal(parseVideoControl({ controlVideoStreaming: { controlInfo: { sourceId: 5, fmtParams: 'max-fs=2040' } } })?.maxFs, 2040)
  assert.equal(parseVideoControl({}), null)
  assert.equal(parseVideoControl({ controlVideoStreaming: { controlInfo: [] } }), null)
  // Ohne fmtParams bleibt die Anforderung eines Schlüsselbilds
  assert.deepEqual(parseVideoControl(body({ sourceId: 9 })), { sourceId: 9, sequence: 7, maxFs: undefined, maxFps: undefined, maxBitrate: undefined, keyFrame: true })
})

test('sendHeight und scaleFor folgen Teams\' Sendestufen', () => {
  assert.equal(sendHeight(8160), 1080)
  assert.equal(sendHeight(3600), 720)
  assert.equal(sendHeight(3599), 540)
  assert.equal(sendHeight(920), 360)
  assert.equal(sendHeight(0), 180)
  assert.equal(scaleFor(920, 1280, 720), 2)
  assert.equal(scaleFor(3600, 1280, 720), 1)
  // Nie hochskalieren
  assert.equal(scaleFor(8160, 640, 480), 1)
  assert.equal(scaleFor(240, 1280, 720), 4)
  assert.equal(scaleFor(920, undefined, undefined), 1)
})
