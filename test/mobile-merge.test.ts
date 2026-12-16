import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setLocale } from '../src/shared/i18n/index.ts'
import type { PhoneChats } from '../src/shared/phone/api.ts'
import type { ChatSummary } from '../src/shared/types.ts'
import { chatPreview, chatTitle, mergeChats, mergeMail, patchById, removeById } from '../apps/mobile/src/logic/merge.ts'
import { searchChats, searchPeople, matches, fold } from '../apps/mobile/src/logic/search.ts'

setLocale('de')

function chat(id: string, extra: Partial<ChatSummary> = {}): ChatSummary {
  return { id, kind: 'oneOnOne', title: '', members: ['me', `p-${id}`], lastActivity: 0, unread: false, ...extra }
}

function data(chats: ChatSummary[], names: Record<string, string> = {}): PhoneChats {
  return { me: { mri: 'me', displayName: 'Ich' }, chats, teams: [], folders: [], names, syncedAt: 0 }
}

test('Chatname aus Titel, sonst den anderen Mitgliedern', () => {
  const names = { a: 'Erika', b: 'Max', c: 'Lena', d: 'Tom', e: 'Ida' }
  assert.equal(chatTitle(chat('1', { title: ' Projekt ' }), names), 'Projekt')
  assert.equal(chatTitle(chat('1', { kind: 'group', members: ['me', 'a', 'b'] }), names, { mri: 'me', displayName: 'Ich' }), 'Erika, Max')
  assert.equal(chatTitle(chat('1', { kind: 'group', members: ['me', 'a', 'b', 'c', 'd', 'e'] }), names, { mri: 'me', displayName: 'Ich' }), 'Erika, Max, Lena, Tom +1')
  assert.equal(chatTitle(chat('1', { kind: 'self' }), {}), 'Notizen für mich')
})

test('Chats aller Konten: neueste zuerst, ohne ausgeblendete und Kanäle', () => {
  const rows = mergeChats([
    { account: 'a', data: data([chat('1', { lastActivity: 5 }), chat('h', { lastActivity: 9, hidden: true })], { 'p-1': 'Erika' }) },
    { account: 'b', data: data([chat('2', { lastActivity: 7 }), chat('ch', { lastActivity: 8, kind: 'channel' })]) },
    { account: 'c', data: undefined }
  ])
  assert.deepEqual(
    rows.map((r) => `${r.account}:${r.chat.id}`),
    ['b:2', 'a:1']
  )
  assert.deepEqual(rows[1].peer, { mri: 'p-1', name: 'Erika' })
})

test('Vorschau mit „Du:“ und Vornamen in Gruppen', () => {
  const m = { id: 'm', from: 'x', fromName: 'Erika Muster', text: 'Hallo\n  da', time: 0, isMine: false }
  assert.equal(chatPreview(chat('1', { lastMessage: m })), 'Hallo da')
  assert.equal(chatPreview(chat('1', { kind: 'group', lastMessage: m })), 'Erika: Hallo da')
  assert.equal(chatPreview(chat('1', { lastMessage: { ...m, isMine: true } })), 'Du: Hallo da')
})

test('Mails nach Eingang, Einträge ändern und entfernen', () => {
  const mail = (id: string, received: number) => ({ id, accountId: '', subject: id, to: [], preview: '', received, isRead: false, isDraft: false, hasAttachments: false, importance: 'normal' as const, flagged: false })
  const merged = mergeMail([
    { account: 'a', items: [mail('old', 1)] },
    { account: 'b', items: [mail('new', 2)] }
  ])
  assert.deepEqual(
    merged.map((m) => m.item.id),
    ['new', 'old']
  )
  assert.equal(patchById([mail('x', 1)], 'x', { isRead: true })?.[0].isRead, true)
  assert.deepEqual(removeById([mail('x', 1), mail('y', 2)], 'x')?.map((m) => m.id), ['y'])
  assert.equal(patchById(undefined, 'x', {}), undefined)
})

test('Suche: Wortanfänge, ohne Akzente und Groß-/Kleinschreibung', () => {
  assert.equal(fold('Müller'), 'muller')
  assert.equal(matches('Erika Müller', 'mul'), true)
  assert.equal(matches('Erika Müller', 'ler'), false)
  assert.equal(matches('Erika Müller', 'eri mü'), true)
  const d = data([chat('1')], { 'p-1': 'Erika Muster', 'p-2': 'Max Muster', me: 'Ich' })
  const people = searchPeople([{ account: 'a', data: d }], 'muster')
  assert.deepEqual(
    people.map((p) => [p.name, p.chatId]),
    [
      ['Erika Muster', '1'],
      ['Max Muster', undefined]
    ]
  )
  const rows = mergeChats([{ account: 'a', data: data([chat('1', { title: 'Projekt Alpha' }), chat('2', { title: 'Beta' })]) }])
  assert.deepEqual(
    searchChats(rows, 'alp').map((r) => r.chat.id),
    ['1']
  )
})
