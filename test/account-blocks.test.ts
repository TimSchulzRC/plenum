import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nextOpenAccounts } from '../src/renderer/src/lib/account-blocks.ts'

const ids = ['a', 'b', 'c']
const state = (open: string[]) => (id: string) => open.includes(id)
const opened = (r: Record<string, boolean>) => ids.filter((id) => r[id])

test('Ein Klick auf ein zugeklapptes Konto zeigt nur dieses Konto', () => {
  assert.deepEqual(opened(nextOpenAccounts(ids, state(['a']), 'b', false)), ['b'])
  assert.deepEqual(opened(nextOpenAccounts(ids, state([]), 'c', false)), ['c'])
})

test('Ein Klick auf das einzige offene Konto klappt alle zu', () => {
  assert.deepEqual(opened(nextOpenAccounts(ids, state(['b']), 'b', false)), [])
})

test('Ein Klick auf eines von mehreren offenen Konten lässt nur dieses offen', () => {
  assert.deepEqual(opened(nextOpenAccounts(ids, state(['a', 'b']), 'a', false)), ['a'])
})

test('Mit Befehlstaste klappt der Klick nur dieses Konto auf oder zu', () => {
  assert.deepEqual(opened(nextOpenAccounts(ids, state(['a']), 'c', true)), ['a', 'c'])
  assert.deepEqual(opened(nextOpenAccounts(ids, state(['a', 'c']), 'a', true)), ['c'])
  assert.deepEqual(opened(nextOpenAccounts(ids, state(['a']), 'a', true)), [])
})
