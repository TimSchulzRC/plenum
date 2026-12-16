import assert from 'node:assert/strict'
import { test } from 'node:test'
import { serverMismatch } from '../apps/mobile/src/logic/server-check.ts'

test('Server mit gleicher Version und Telefon-Funktionen passt', () => {
  assert.equal(serverMismatch({ apiVersion: 1, mail: true, phone: true }, 1), undefined)
})

test('Server ohne Telefon-Funktionen ist zu alt, auch bei gleicher Version', () => {
  assert.equal(serverMismatch({ apiVersion: 1, mail: true }, 1), 'server')
})

test('Versionen entscheiden vor den Funktionen', () => {
  assert.equal(serverMismatch({ apiVersion: 2, phone: true }, 1), 'app')
  assert.equal(serverMismatch({ apiVersion: 2 }, 1), 'app')
  assert.equal(serverMismatch({ apiVersion: 0, phone: true }, 1), 'server')
})
