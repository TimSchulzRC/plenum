import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applySuggestion, currentToken, isAddress, parseAddresses, replyRecipients } from '../apps/mobile/src/logic/compose.ts'

const mail = {
  from: { name: 'Erika', address: 'erika@example.com' },
  to: [{ address: 'me@example.com' }, { address: 'max@example.com' }],
  cc: [{ address: 'lena@example.com' }, { address: 'ME@example.com' }]
}

test('Antworten an den Absender oder Reply-To, Allen antworten ohne mich', () => {
  assert.deepEqual(replyRecipients('reply', mail, 'me@example.com'), { to: ['erika@example.com'], cc: [] })
  assert.deepEqual(replyRecipients('reply', { ...mail, replyTo: [{ address: 'list@example.com' }] }, 'me@example.com').to, ['list@example.com'])
  assert.deepEqual(replyRecipients('replyAll', mail, 'me@example.com'), { to: ['erika@example.com', 'max@example.com'], cc: ['lena@example.com'] })
  assert.deepEqual(replyRecipients('forward', mail, 'me@example.com'), { to: [], cc: [] })
})

test('Eigene Mail beantworten: Empfänger bleiben', () => {
  const own = { from: { address: 'me@example.com' }, to: [{ address: 'max@example.com' }] }
  assert.deepEqual(replyRecipients('replyAll', own, 'me@example.com').to, ['max@example.com'])
})

test('Adressen eingeben und Vorschläge übernehmen', () => {
  assert.deepEqual(parseAddresses('a@x.de, Erika <e@y.de>; a@x.de\n'), ['a@x.de', 'e@y.de'])
  assert.equal(isAddress('e@y.de'), true)
  assert.equal(isAddress('erika'), false)
  assert.equal(currentToken('a@x.de, eri'), 'eri')
  assert.equal(applySuggestion('a@x.de, eri', 'erika@example.com'), 'a@x.de, erika@example.com, ')
  assert.equal(applySuggestion('eri', 'erika@example.com'), 'erika@example.com, ')
})
