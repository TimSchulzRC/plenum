import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatPath, eventPath, linkPath, mailPath, pushTarget, routePath, TAB_PATHS } from '../apps/mobile/src/logic/routes.ts'

test('Pfade kodieren Konto und ID', () => {
  assert.equal(chatPath('acc|1', '19:abc@thread.v2'), '/(tabs)/(chats)/chat/acc%7C1/19%3Aabc%40thread.v2')
  assert.equal(mailPath('a', 'm/1', 'search'), '/(tabs)/(search)/message/a/m%2F1')
  assert.equal(eventPath('a', 'e1'), '/(tabs)/(calendar)/event/a/e1')
})

test('Mitteilungen: Ziel aus route, sonst der Bereich zur Art', () => {
  assert.equal(pushTarget({ plenum: { kind: 'chat', account: 'a', route: { screen: 'chat', account: 'a', conversationId: 'c' } } }), chatPath('a', 'c'))
  assert.equal(pushTarget({ plenum: { kind: 'mail', account: 'a' } }), TAB_PATHS.mail)
  assert.equal(pushTarget({ plenum: { kind: 'call', account: 'a' } }), `${TAB_PATHS.activity}?view=calls`)
  assert.equal(pushTarget({ plenum: { kind: 'meeting', account: 'a', route: { screen: 'event', account: 'a' } } }), TAB_PATHS.calendar)
  assert.equal(pushTarget({ aps: {} }), null)
  assert.equal(pushTarget(null), null)
  assert.equal(routePath({ screen: 'calls', account: 'a' }), `${TAB_PATHS.activity}?view=calls`)
})

test('plenum://-Links für jeden Bereich', () => {
  assert.equal(linkPath('plenum://'), TAB_PATHS.calendar)
  assert.equal(linkPath('plenum://calendar'), TAB_PATHS.calendar)
  assert.equal(linkPath('plenum://chats'), TAB_PATHS.chats)
  assert.equal(linkPath('plenum://chat/a/c%3A1'), chatPath('a', 'c:1'))
  assert.equal(linkPath('plenum://mail/a/m1'), mailPath('a', 'm1'))
  assert.equal(linkPath('plenum://inbox'), TAB_PATHS.mail)
  assert.equal(linkPath('plenum://event/a/e1'), eventPath('a', 'e1'))
  assert.equal(linkPath('plenum://calls'), `${TAB_PATHS.activity}?view=calls`)
  assert.equal(linkPath('plenum://activity?view=calls'), `${TAB_PATHS.activity}?view=calls`)
  assert.equal(linkPath('plenum://search'), TAB_PATHS.search)
  assert.equal(linkPath('/settings/devices'), '/settings/devices')
})
