import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { base64ToBytes, bytesToBase64, bytesToBase64Url, utf8Decode, utf8Encode } from '../src/shared/base64.ts'
import { sha256 } from '../src/shared/sha256.ts'

test('Base64: liest und schreibt wie Buffer', () => {
  for (const n of [0, 1, 2, 3, 4, 31, 32, 33, 1000, 70_000]) {
    const bytes = new Uint8Array(randomBytes(n))
    const b64 = Buffer.from(bytes).toString('base64')
    assert.equal(bytesToBase64(bytes), b64)
    assert.equal(bytesToBase64Url(bytes), Buffer.from(bytes).toString('base64url'))
    assert.deepEqual(base64ToBytes(b64), bytes)
    assert.deepEqual(base64ToBytes(Buffer.from(bytes).toString('base64url')), bytes)
  }
})

test('Base64: Leerraum, fehlende Füllzeichen und ein überzähliges Zeichen wie Buffer', () => {
  for (const s of ['aGFs bG8=\n', 'aGFsbG8', 'aGFsbG8==', 'aGFsbG8gV2VsdA=', 'aGFsbA5', '', 'a', '-_-_']) {
    assert.deepEqual(base64ToBytes(s), new Uint8Array(Buffer.from(s, 'base64')), s)
  }
})

test('UTF-8: Umlaute, Emoji, ungültige Folgen und BOM wie Buffer', () => {
  const text = '﻿Ärger über 🍕 – Straße'
  assert.deepEqual(utf8Encode(text), new Uint8Array(Buffer.from(text, 'utf8')))
  assert.equal(utf8Decode(utf8Encode(text)), text)
  const broken = new Uint8Array([0x61, 0xc3, 0x28, 0xff, 0x62])
  assert.equal(utf8Decode(broken), Buffer.from(broken).toString('utf8'))
})

test('SHA-256: gleich wie node:crypto', () => {
  for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000]) {
    const bytes = new Uint8Array(randomBytes(n))
    assert.deepEqual(sha256(bytes), new Uint8Array(createHash('sha256').update(bytes).digest()), `${n} Bytes`)
  }
  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
  assert.equal(bytesToBase64Url(sha256(verifier)), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  assert.equal(bytesToBase64(sha256('Grüße')), createHash('sha256').update('Grüße').digest('base64'))
})
