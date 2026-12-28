import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_PREFS, wantsPush } from '../src/shared/phone/push.ts'
import { accountKindOn, isConversationMuted, isPersonMuted, muteConversation, mutePerson, setAccountKind, setAccountMuted, setKind, unmuteConversation, unmutePerson } from '../apps/mobile/src/logic/prefs.ts'

test('Arten und Konten an und aus', () => {
  const p = setKind(DEFAULT_PREFS, 'mail', false)
  assert.equal(p.kinds.mail, false)
  assert.equal(DEFAULT_PREFS.kinds.mail, true)
  const q = setAccountKind(DEFAULT_PREFS, 'a', 'chat', false)
  assert.equal(accountKindOn(q, 'a', 'chat'), false)
  assert.equal(accountKindOn(setAccountKind(q, 'a', 'chat', true), 'a', 'chat'), true)
  assert.equal(wantsPush(setAccountMuted(DEFAULT_PREFS, 'a', true), { account: 'a', kind: 'chat' }), false)
})

test('Personen stumm: MRI und Mailadresse klein, ohne mailto:, nur einmal', () => {
  let p = mutePerson(DEFAULT_PREFS, 'mailto:Erika@Example.com', 'Erika')
  p = mutePerson(p, 'erika@example.com', 'Erika')
  assert.equal(p.mutedPeople.length, 1)
  assert.equal(p.mutedPeople[0].id, 'erika@example.com')
  assert.equal(isPersonMuted(p, 'ERIKA@example.com'), true)
  assert.equal(wantsPush(p, { account: 'a', kind: 'mail', sender: 'erika@example.com' }), false)
  assert.equal(unmutePerson(p, 'Erika@example.com').mutedPeople.length, 0)
})

test('Chats stumm je Konto', () => {
  const p = muteConversation(DEFAULT_PREFS, 'a', 'c1', 'Projekt')
  assert.equal(isConversationMuted(p, 'a', 'c1'), true)
  assert.equal(isConversationMuted(p, 'b', 'c1'), false)
  assert.equal(muteConversation(p, 'a', 'c1', 'Projekt'), p)
  assert.equal(unmuteConversation(p, 'a', 'c1').mutedConversations.length, 0)
})
