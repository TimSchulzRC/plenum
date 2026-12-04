import assert from 'node:assert/strict'
import { test } from 'node:test'
import { interleave, searchChannels, searchChats } from '../src/shared/search.ts'
import type { ChatSummary, Team } from '../src/shared/types.ts'

const chat = (id: string, title: string, lastActivity: number, extra: Partial<ChatSummary> = {}): ChatSummary => ({ id, kind: 'group', title, members: [], lastActivity, unread: false, ...extra })
const team = (id: string, displayName: string, channels: string[], isArchived = false) => ({ id, displayName, isArchived, channels: channels.map((c) => ({ id: `${id}-${c}`, displayName: c })) }) as unknown as Team

const sources = [
  { accountId: 'a', chats: [chat('a1', 'Projekt Nord', 10), chat('a2', 'Alte Runde', 50), chat('a3', 'Projekt alt', 99, { hidden: true })], teams: [team('ta', 'Vertrieb', ['Allgemein', 'Projekte'])] },
  { accountId: 'g', chats: [chat('g1', 'Projektteam Kunde', 30), chat('g2', 'Lieferung Projekt', 90)], teams: [team('tg', 'Projekt Süd', ['Allgemein']), team('tx', 'Projekt Archiv', ['Allgemein'], true)] }
]

test('Chats aus allen Konten, jeder mit seinem Konto', () => {
  const hits = searchChats(sources, 'projekt')
  assert.deepEqual(
    hits.map((h) => [h.accountId, h.item.id]),
    // Erst was mit der Eingabe beginnt (neuester zuerst), dann Wortanfänge, ausgeblendete fallen weg
    [
      ['g', 'g1'],
      ['a', 'a1'],
      ['g', 'g2']
    ]
  )
  assert.deepEqual(searchChats(sources, '  '), [])
  assert.equal(searchChats(sources, 'projekt', 2).length, 2)
})

test('Kanäle aus allen Konten über Kanal- oder Teamnamen, ohne archivierte Teams', () => {
  const hits = searchChannels(sources, 'projekt')
  assert.deepEqual(
    hits.map((h) => [h.accountId, h.item.channel.id]),
    [
      ['a', 'ta-Projekte'],
      ['g', 'tg-Allgemein']
    ]
  )
})

test('Personen: reihum je Konto, damit das erste die anderen nicht verdrängt', () => {
  const merged = interleave(
    [
      { accountId: 'a', items: ['a1', 'a2', 'a3'] },
      { accountId: 'g', items: ['g1'] },
      { accountId: 'b', items: ['b1', 'b2'] }
    ],
    5
  )
  assert.deepEqual(
    merged.map((m) => m.item),
    ['a1', 'g1', 'b1', 'a2', 'b2']
  )
  assert.deepEqual(interleave([{ accountId: 'a', items: [] }]), [])
})
