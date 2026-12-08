import assert from 'node:assert/strict'
import { test } from 'node:test'
import { camelize, ewsItemId, mapReactions, reactionSettled, parseReactionsBlob, parseReactionsSummary, reactionsUrl, reactToItemBody, reactToItemError } from '../src/main/engine/mail.ts'
import { withMyReaction } from '../src/renderer/src/lib/mail-reactions.ts'

const SET = '{41f28f13-83f4-4114-a584-eedb5a6b0bff}'
const blob = (reactions: unknown[]) => Buffer.from(JSON.stringify({ Version: 1, Reactions: reactions })).toString('base64')

// Aufbau wie an einer echten Mail gemessen: "v", Version, 👍=1, 0x00, dann je Person Flags, Minuten seit 1601
function summary(list: { emoji: string; name: string; email: string; at: number }[]): string {
  const parts: Buffer[] = [Buffer.from([0x76, 0x01])]
  const counts = new Map<string, number>()
  for (const r of list) counts.set(r.emoji, (counts.get(r.emoji) ?? 0) + 1)
  for (const [emoji, n] of counts) {
    const c = Buffer.alloc(2)
    c.writeUInt16LE(n)
    parts.push(Buffer.from(`${emoji}=`), c)
  }
  parts.push(Buffer.from([0]))
  for (const r of list) {
    const head = Buffer.alloc(5)
    head.writeInt32LE(Math.round((r.at - Date.UTC(1601, 0, 1)) / 60_000), 1)
    parts.push(head, Buffer.from(`${r.emoji},${r.name},${r.email},`), Buffer.from([0]))
  }
  return Buffer.concat(parts).toString('base64')
}

test('reactionsUrl fragt die Reaktions-Eigenschaften und Kopfzeilen ab, Graph und Outlook', () => {
  const g = decodeURIComponent(reactionsUrl('graph', 'AA-b_c'))
  assert.match(g, /^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/messages\/AA-b_c\?\$select=id,isDraft,internetMessageHeaders&/)
  assert.match(g, /singleValueExtendedProperties\(\$filter=id eq 'String \{41F28F13-83F4-4114-A584-EEDB5A6B0BFF\} Name OwnerReactionType' or id eq 'Integer/)
  const o = decodeURIComponent(reactionsUrl('outlook', 'x'))
  assert.match(o, /^https:\/\/outlook\.office\.com\/api\/v2\.0\/me\/messages\/x\?\$select=Id,IsDraft,InternetMessageHeaders&/)
  assert.match(o, /SingleValueExtendedProperties\(\$filter=PropertyId eq 'String /)
  assert.match(o, /Name MapiReactionsBlob' or PropertyId eq 'Binary \{41F28F13-83F4-4114-A584-EEDB5A6B0BFF\} Name ReactionsSummary'\)$/)
})

test('parseReactionsBlob nimmt je Person den neuesten Eintrag und lässt entfernte weg', () => {
  const list = parseReactionsBlob(
    blob([
      { IsBcc: false, ST: 0, Name: 'Anna', Email: 'anna@example.com', Type: 'like', DateTime: '2026-12-08T14:52:42.7532821+00:00' },
      { IsBcc: false, ST: 0, Name: 'Anna', Email: 'ANNA@example.com', Type: 'heart', DateTime: '2026-12-08T14:53:00.0000000+00:00' },
      { IsBcc: false, ST: 0, Name: 'Ben', Email: 'ben@example.com', Type: '0', DateTime: '2026-12-08T14:54:00+00:00' },
      { IsBcc: false, ST: 0, Name: 'Cleo', Email: 'cleo@example.com', Type: 'thumbsdown', DateTime: '2026-12-08T14:54:00+00:00' }
    ])
  )
  assert.deepEqual(list, [{ type: 'heart', address: 'ANNA@example.com', name: 'Anna', at: Date.parse('2026-12-08T14:53:00Z') }])
  assert.equal(parseReactionsBlob('kein json'), undefined)
})

test('parseReactionsSummary liest das Binärformat, auch mehrere Personen', () => {
  const at = Date.parse('2026-12-08T14:52:00Z')
  const list = parseReactionsSummary(
    summary([
      { emoji: '👍', name: 'Anna Beispiel', email: 'anna@example.com', at },
      { emoji: '😆', name: 'Ben', email: 'ben@example.com', at: at + 60_000 },
      { emoji: '❤️', name: 'Cleo', email: 'cleo@example.com', at }
    ])
  )
  assert.deepEqual(list, [
    { type: 'like', address: 'anna@example.com', name: 'Anna Beispiel', at },
    { type: 'laugh', address: 'ben@example.com', name: 'Ben', at: at + 60_000 },
    { type: 'heart', address: 'cleo@example.com', name: 'Cleo', at }
  ])
  // Name mit Komma, wie in vielen Adressbüchern
  assert.deepEqual(parseReactionsSummary(summary([{ emoji: '🎉', name: 'Muster, Anna', email: 'anna@example.com', at }])), [
    { type: 'celebrate', address: 'anna@example.com', name: 'Muster, Anna', at }
  ])
  // Abgeschnitten: nicht lesbar, damit der Blob gilt
  const full = Buffer.from(summary([{ emoji: '👍', name: 'Anna', email: 'anna@example.com', at }]), 'base64')
  assert.equal(parseReactionsSummary(full.subarray(0, full.length - 6).toString('base64')), undefined)
  // Nach dem Entfernen der letzten Reaktion
  assert.deepEqual(parseReactionsSummary(Buffer.from([0x76, 0x01, 0x00]).toString('base64')), [])
  assert.equal(parseReactionsSummary(Buffer.from('xyz').toString('base64')), undefined)
})

const prop = (type: string, name: string, value: string) => ({ id: `${type} ${SET} Name ${name}`, value })

test('mapReactions gruppiert nach Art, mit eigener Reaktion', () => {
  const m = {
    id: '1',
    isDraft: false,
    internetMessageHeaders: [{ name: 'Subject', value: 'x' }],
    singleValueExtendedProperties: [
      prop('String', 'OwnerReactionType', 'like'),
      prop('Integer', 'ReactionsCount', '3'),
      prop(
        'Binary',
        'MapiReactionsBlob',
        blob([
          { Name: 'Ich', Email: 'me@example.com', Type: 'like', DateTime: '2026-12-08T10:00:00+00:00' },
          { Name: 'Anna', Email: 'anna@example.com', Type: 'sad', DateTime: '2026-12-08T09:00:00+00:00' },
          { Name: 'Ben', Email: 'ben@example.com', Type: 'like', DateTime: '2026-12-08T08:00:00+00:00' }
        ])
      )
    ]
  }
  assert.deepEqual(mapReactions(m), {
    mine: 'like',
    groups: [
      {
        type: 'like',
        count: 2,
        reactors: [
          { address: 'ben@example.com', name: 'Ben', at: Date.parse('2026-12-08T08:00:00Z') },
          { address: 'me@example.com', name: 'Ich', at: Date.parse('2026-12-08T10:00:00Z') }
        ]
      },
      { type: 'sad', count: 1, reactors: [{ address: 'anna@example.com', name: 'Anna', at: Date.parse('2026-12-08T09:00:00Z') }] }
    ]
  })
})

test('mapReactions: Outlook-Antwort (PascalCase, PropertyId), Summary ohne Blob, Zähler 0', () => {
  const at = Date.parse('2026-12-08T14:52:00Z')
  const outlook = camelize({
    Id: '1',
    IsDraft: false,
    SingleValueExtendedProperties: [
      { PropertyId: `Integer ${SET} Name ReactionsCount`, Value: '1' },
      { PropertyId: `Binary ${SET} Name ReactionsSummary`, Value: summary([{ emoji: '🎉', name: 'Anna', email: 'anna@example.com', at }]) }
    ]
  })
  assert.deepEqual(mapReactions(outlook), { groups: [{ type: 'celebrate', count: 1, reactors: [{ address: 'anna@example.com', name: 'Anna', at }] }] })
  const removed = {
    singleValueExtendedProperties: [prop('Integer', 'ReactionsCount', '0'), prop('Binary', 'MapiReactionsBlob', blob([{ Email: 'me@example.com', Type: 'like', DateTime: '2026-12-08T10:00:00Z' }]))]
  }
  assert.deepEqual(mapReactions(removed), { groups: [] })
  // Mail ohne Reaktionen: keine Eigenschaften
  assert.deepEqual(mapReactions({ id: '2', isDraft: false }), { groups: [] })
})

test('mapReactions: Zusammenfassung vor dem Blob, der kurz nach dem Speichern noch den alten Stand hat', () => {
  const at = Date.parse('2026-12-08T14:52:00Z')
  const m = {
    singleValueExtendedProperties: [
      prop('String', 'OwnerReactionType', 'like'),
      prop('Integer', 'ReactionsCount', '1'),
      prop('Binary', 'MapiReactionsBlob', blob([{ Name: 'Ich', Email: 'me@example.com', Type: 'heart', DateTime: '2026-12-08T14:51:00Z' }])),
      prop('Binary', 'ReactionsSummary', summary([{ emoji: '👍', name: 'Ich', email: 'me@example.com', at }]))
    ]
  }
  assert.deepEqual(mapReactions(m), { mine: 'like', groups: [{ type: 'like', count: 1, reactors: [{ address: 'me@example.com', name: 'Ich', at }] }] })
})

test('mapReactions: eigene Reaktion aus dem eigenen Eintrag, nicht aus OwnerReactionType', () => {
  const at = Date.parse('2026-12-08T15:22:00Z')
  const props = (owner: string, entries: { emoji: string; email: string }[]) => ({
    singleValueExtendedProperties: [
      prop('String', 'OwnerReactionType', owner),
      prop('Integer', 'ReactionsCount', String(entries.length)),
      prop('Binary', 'ReactionsSummary', summary(entries.map((e) => ({ ...e, name: 'X', at }))))
    ]
  })
  // Exchange hat „sad“ verworfen: OwnerReactionType sagt sad, andere sehen weiter like
  assert.equal(mapReactions(props('sad', [{ emoji: '👍', email: 'Me@Example.com' }]), ['me@example.com'])?.mine, 'like')
  // Entfernen verworfen: Der eigene Eintrag steht noch, OwnerReactionType fehlt
  assert.equal(mapReactions(props('', [{ emoji: '❤️', email: 'me@example.com' }]), ['me@example.com'])?.mine, 'heart')
  // Adresse unbekannt (Alias): OwnerReactionType, wenn es die Gruppe gibt
  assert.equal(mapReactions(props('heart', [{ emoji: '❤️', email: 'alias@example.com' }]), ['me@example.com'])?.mine, 'heart')
  assert.equal(mapReactions(props('sad', [{ emoji: '❤️', email: 'alias@example.com' }]), ['me@example.com'])?.mine, undefined)
  // Daraus folgt: verworfene Änderungen gelten nicht als gespeichert
  assert.equal(reactionSettled(mapReactions(props('sad', [{ emoji: '👍', email: 'me@example.com' }]), ['me@example.com']), 'sad'), false)
  assert.equal(reactionSettled(mapReactions(props('', [{ emoji: '❤️', email: 'me@example.com' }]), ['me@example.com']), null), false)
})

test('reactionSettled: gespeicherte Reaktion schon gelesen?', () => {
  const like = { mine: 'like' as const, groups: [{ type: 'like' as const, count: 1, reactors: [] }] }
  assert.equal(reactionSettled(like, 'like'), true)
  assert.equal(reactionSettled({ mine: 'heart', groups: [{ type: 'like', count: 1, reactors: [] }] }, 'heart'), false)
  assert.equal(reactionSettled({ groups: [{ type: 'like', count: 1, reactors: [] }] }, null), true)
  assert.equal(reactionSettled(like, null), false)
  assert.equal(reactionSettled(null, 'like'), true)
})

test('mapReactions: keine Reaktionen auf Entwürfe und bei X-MS-Reactions: disallow', () => {
  assert.equal(mapReactions({ isDraft: true }), null)
  assert.equal(mapReactions({ isDraft: false, internetMessageHeaders: [{ name: 'X-MS-Reactions', value: 'disallow' }] }), null)
  assert.equal(mapReactions({ isDraft: false, internetMessageHeaders: [{ name: 'x-ms-reactions', value: ' Disallow ' }] }), null)
  assert.deepEqual(mapReactions({ isDraft: false, internetMessageHeaders: [{ name: 'X-MS-Reactions', value: 'allow' }] }), { groups: [] })
})

test('reactToItemBody wie Outlook im Web: EWS-ID, Entfernen als "0", Hautton nur bei like', () => {
  assert.equal(ewsItemId('AAMk-AD_x='), 'AAMk/AD+x=')
  const like = reactToItemBody('AA-b_c', 'like') as any
  assert.equal(like.__type, 'ReactToItemJsonRequest:#Exchange')
  assert.equal(like.Header.RequestServerVersion, 'V2018_01_08')
  assert.deepEqual(like.Body, { __type: 'ReactToItemRequest:#Exchange', ItemIds: [{ __type: 'ItemId:#Exchange', Id: 'AA/b+c' }], ReactionType: 'like', DeviceType: 'Owa', SkinTone: 0 })
  const heart = reactToItemBody('x', 'heart') as any
  assert.equal(heart.Body.ReactionType, 'heart')
  assert.equal('SkinTone' in heart.Body, false)
  assert.equal((reactToItemBody('x', null) as any).Body.ReactionType, '0')
})

test('reactToItemError: Exchange antwortet mit 200, ob es klappte, steht in ResponseClass', () => {
  assert.equal(reactToItemError({ Body: { ResponseMessages: { Items: [{ ResponseCode: 'NoError', ResponseClass: 'Success' }] } } }), undefined)
  assert.equal(
    reactToItemError({ Body: { ResponseMessages: { Items: [{ MessageText: 'Der angegebene Reaktionstyp wird nicht unterstützt.', ResponseCode: 'ErrorInternalServerError', ResponseClass: 'Error' }] } } }),
    'Der angegebene Reaktionstyp wird nicht unterstützt.'
  )
  assert.equal(reactToItemError({}), 'ReactToItem')
})

test('withMyReaction: setzen, ändern, entfernen, ohne den alten Stand zu ändern', () => {
  const state = {
    mine: 'like' as const,
    groups: [
      { type: 'like' as const, count: 2, reactors: [{ address: 'anna@example.com' }, { address: 'Me@example.com' }] },
      { type: 'heart' as const, count: 1, reactors: [{ address: 'ben@example.com' }] }
    ]
  }
  const copy = structuredClone(state)
  const changed = withMyReaction(state, 'heart', 'me@example.com')
  assert.equal(changed.mine, 'heart')
  assert.deepEqual(
    changed.groups.map((g) => [g.type, g.count, g.reactors.map((r) => r.address)]),
    [
      ['like', 1, ['anna@example.com']],
      ['heart', 2, ['ben@example.com', 'me@example.com']]
    ]
  )
  assert.deepEqual(state, copy)
  const removed = withMyReaction(changed, null, 'me@example.com')
  assert.equal(removed.mine, undefined)
  assert.deepEqual(
    removed.groups.map((g) => [g.type, g.count]),
    [
      ['like', 1],
      ['heart', 1]
    ]
  )
  const fresh = withMyReaction({ groups: [] }, 'celebrate', 'me@example.com')
  assert.deepEqual(fresh.groups.map((g) => [g.type, g.count]), [['celebrate', 1]])
})
