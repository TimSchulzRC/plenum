import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Message } from '../src/shared/types.ts'
import { chatItems, lastReadable, mergeMessages } from '../apps/mobile/src/logic/chat-view.ts'
import { reactionEmoji, reactionPills, toggleReaction } from '../apps/mobile/src/logic/reactions.ts'

process.env.TZ = 'Europe/Berlin'

const base = new Date(2026, 11, 15, 9).getTime()
function msg(id: string, min: number, from = 'x', extra: Partial<Message> = {}): Message {
  return { id, conversationId: 'c', type: 'Message', kind: 'text', from, fromName: from, isMine: from === 'me', time: base + min * 60_000, html: '', text: id, reactions: [], attachments: [], ...extra }
}

test('Eigene Nachricht ersetzt den Platzhalter, sobald das Gerät sie bestätigt', () => {
  const pending = msg('pending:1', 5, 'me', { pending: true, clientMessageId: 'k1' })
  const failed = msg('pending:2', 6, 'me', { failed: true, clientMessageId: 'k2' })
  assert.deepEqual(
    mergeMessages([msg('a', 0)], [pending, failed]).map((m) => m.id),
    ['a', 'pending:1', 'pending:2']
  )
  const sent = msg('srv', 5, 'me', { clientMessageId: 'k1' })
  assert.deepEqual(
    mergeMessages([msg('a', 0)], [msg('old', -60)], [sent], [pending]).map((m) => m.id),
    ['old', 'a', 'srv']
  )
})

test('Gruppen je Absender, Tageszeilen, Ereignisse in der Mitte, von alt nach neu', () => {
  const items = chatItems(
    [
      msg('y1', -24 * 60, 'y'),
      msg('a1', 0, 'a'),
      msg('a2', 1, 'a'),
      msg('a3', 10, 'a'),
      msg('call', 11, 'a', { kind: 'call' }),
      msg('m1', 12, 'me')
    ],
    true
  )
  const view = items.map((i) => (i.kind === 'message' ? `${i.key}${i.first ? '^' : ''}${i.last ? '_' : ''}${i.showName ? '@' : ''}` : i.kind))
  assert.deepEqual(view, ['day', 'y1^_@', 'day', 'a1^@', 'a2_', 'a3^_@', 'event', 'm1^_'])
})

test('Gelesen bis zur neuesten fremden, bestätigten Nachricht', () => {
  assert.equal(lastReadable([msg('a', 0), msg('b', 1), msg('mine', 2, 'me')])?.id, 'b')
  assert.equal(lastReadable([msg('mine', 2, 'me')]), undefined)
})

test('Reaktionen: Teams-Schlüssel und Codes werden Emojis, eigene umschalten', () => {
  assert.equal(reactionEmoji('like'), '👍')
  assert.equal(reactionEmoji('1f44f_clappinghands'), '👏')
  assert.equal(reactionEmoji('1f469-1f3fb_woman'), '👩🏻')
  assert.equal(reactionEmoji('🎉'), '🎉')
  const r = [
    { key: 'like', users: [{ mri: 'a', time: 1 }] },
    { key: '1f44d_thumbsup', users: [{ mri: 'me', time: 2 }] },
    { key: 'heart', users: [] }
  ]
  assert.deepEqual(reactionPills(r, 'me'), [{ key: 'like', emoji: '👍', count: 2, mine: true }])
  const on = toggleReaction([], 'heart', 'me', true, 5)
  assert.deepEqual(on, [{ key: 'heart', users: [{ mri: 'me', time: 5 }] }])
  assert.deepEqual(toggleReaction(on, 'heart', 'me', false), [])
})
