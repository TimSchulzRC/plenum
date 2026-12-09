import assert from 'node:assert/strict'
import { test } from 'node:test'
import { goBack, goForward, keepCurrent, navigateAction, openIn, type NavState } from '../src/renderer/src/lib/nav.ts'
import type { Team } from '../src/shared/types.ts'

const empty: NavState = { currentAccountId: 'a', view: 'chat', selection: {}, back: [], forward: [] }
const apply = (s: NavState, patch: Partial<NavState> | null): NavState => ({ ...s, ...patch })

test('Öffnen in einem anderen Konto macht es zum Konto der Auswahl, die Auswahl des alten bleibt', () => {
  let s = apply(empty, openIn(empty, 'a', { chatId: 'c1' }))
  s = apply(s, openIn(s, 'g', { chatId: 'c2' }))
  assert.equal(s.currentAccountId, 'g')
  assert.equal(s.selection.a.chatId, 'c1')
  assert.equal(s.selection.g.chatId, 'c2')
})

test('Zurück und Vor stellen Konto und Auswahl wieder her', () => {
  let s = apply(empty, openIn(empty, 'a', { chatId: 'c1' }))
  s = apply(s, openIn(s, 'g', { teamId: 't', channelId: 'k' }, 'teams'))
  s = apply(s, goBack(s))
  assert.equal(s.currentAccountId, 'a')
  assert.equal(s.view, 'chat')
  assert.equal(s.selection.a.chatId, 'c1')
  s = apply(s, goForward(s))
  assert.equal(s.currentAccountId, 'g')
  assert.equal(s.view, 'teams')
  assert.equal(s.selection.g.channelId, 'k')
  assert.equal(goForward(s), null)
})

test('Konto der Auswahl entfernt: zurück zum Hauptkonto', () => {
  assert.equal(keepCurrent('g', [{ id: 'a' }, { id: 'g' }], 'a'), 'g')
  assert.equal(keepCurrent('g', [{ id: 'a' }], 'a'), 'a')
  assert.equal(keepCurrent(undefined, [{ id: 'a' }], 'a'), 'a')
})

const teams = [{ id: 't1', displayName: 'T', channels: [{ id: '19:k@thread.tacv2', displayName: 'K' }] }] as unknown as Team[]

test('Mitteilung öffnet die Unterhaltung im Konto, aus dem sie kommt', () => {
  const accounts = [{ id: 'a' }, { id: 'g' }]
  assert.deepEqual(navigateAction({ accountId: 'g', view: 'chat', conversationId: '19:c@thread.v2', messageId: 'm1' }, accounts, undefined), {
    kind: 'open',
    accountId: 'g',
    sel: { chatId: '19:c@thread.v2', channelId: undefined, newChat: false, focusMessageId: 'm1' },
    view: 'chat'
  })
  const channel = navigateAction({ accountId: 'g', view: 'teams', conversationId: '19:k@thread.tacv2' }, accounts, teams)
  assert.equal(channel.kind, 'open')
  assert.deepEqual(channel.kind === 'open' && [channel.accountId, channel.sel.teamId, channel.sel.channelId, channel.view], ['g', 't1', '19:k@thread.tacv2', 'chat'])
})

test('Ohne Unterhaltung oder mit unbekanntem Konto nur die Ansicht', () => {
  assert.deepEqual(navigateAction({ accountId: 'g', view: 'activity' }, [{ id: 'g' }], undefined), { kind: 'view', view: 'activity' })
  assert.deepEqual(navigateAction({ accountId: 'weg', view: 'chat', conversationId: 'c' }, [{ id: 'g' }], undefined), { kind: 'view', view: 'chat' })
  assert.deepEqual(navigateAction({ accountId: '', view: 'settings' }, [], undefined), { kind: 'settings' })
})

test('Mitteilung einer Mail öffnet sie im Mail-Bereich ihres Kontos', () => {
  assert.deepEqual(navigateAction({ accountId: 'g', view: 'mail', mailId: 'AAMk1' }, [{ id: 'g' }], undefined), { kind: 'mail', accountId: 'g', mailId: 'AAMk1' })
  // Konto inzwischen entfernt: nur der Mail-Bereich
  assert.deepEqual(navigateAction({ accountId: 'weg', view: 'mail', mailId: 'AAMk1' }, [{ id: 'g' }], undefined), { kind: 'view', view: 'mail' })
})

test('Sprung zu einer Nachricht gilt nur einmal: das nächste Öffnen ohne Sprung nimmt ihn heraus', () => {
  let s = apply(empty, openIn(empty, 'a', { teamId: 't', channelId: 'k', focusMessageId: 'm2', focusThreadId: 'm1' }, 'chat'))
  assert.equal(s.selection.a.focusMessageId, 'm2')
  assert.equal(s.selection.a.focusThreadId, 'm1')
  s = apply(s, openIn(s, 'a', { chatId: 'c1', channelId: undefined }))
  assert.equal('focusMessageId' in s.selection.a, false)
  assert.equal('focusThreadId' in s.selection.a, false)
  assert.equal(s.selection.a.teamId, 't')
  const accounts = [{ id: 'a' }]
  const teams = [{ id: 't', channels: [{ id: 'k' }] }] as never
  assert.deepEqual(navigateAction({ accountId: 'a', view: 'teams', conversationId: 'k', messageId: 'm2', threadId: 'm1' }, accounts, teams), {
    kind: 'open',
    accountId: 'a',
    sel: { chatId: undefined, newChat: false, teamId: 't', channelId: 'k', focusMessageId: 'm2', focusThreadId: 'm1' },
    view: 'chat'
  })
})
