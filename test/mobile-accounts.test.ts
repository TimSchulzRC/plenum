import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accountName, buildAccounts, reachableDevices, REACHABLE_MS, type Device } from '../apps/mobile/src/logic/accounts.ts'
import { cacheKey } from '../apps/mobile/src/logic/cache-keys.ts'

const now = 1_000_000_000
const device = (id: string, extra: Partial<Device> = {}): Device => ({ deviceId: id, name: id, platform: 'darwin', headless: false, answers: true, seenAt: now - 1000, api: 1, accounts: ['m1'], ...extra })

test('Erreichbar: beantwortet Aufrufe und hat sich vor Kurzem gemeldet', () => {
  const list = [device('a'), device('b', { answers: false }), device('c', { seenAt: now - REACHABLE_MS - 1 })]
  assert.deepEqual(
    reachableDevices(list, now).map((d) => d.deviceId),
    ['a']
  )
})

test('Konten aus dem Abgleich, ergänzt um das, was Geräte melden', () => {
  const accounts = buildAccounts(
    [
      { key: 'g1', data: { kind: 'microsoft', upn: 'erika@guest.example', tenantName: 'Gast', parentKey: 'm1' }, deleted: false },
      { key: 'm1', data: { kind: 'microsoft', upn: 'erika@example.com', displayName: 'Erika' }, deleted: false },
      { key: 'old', data: { kind: 'microsoft', upn: 'x@example.com' }, deleted: true },
      { key: 'i1', data: { kind: 'icloud', appleId: 'erika@icloud.example' }, deleted: false }
    ],
    [device('a')],
    [{ key: 'new', kind: 'microsoft', label: 'neu@example.com', status: 'ready', unread: 0, teamsUnread: 0, activityUnread: 0, chats: true, mail: true }],
    now
  )
  assert.deepEqual(
    accounts.map((a) => [a.key, a.reachable, a.chats, a.mail]),
    [
      ['m1', true, true, true],
      ['i1', false, false, true],
      ['new', false, true, true],
      ['g1', false, true, false]
    ]
  )
  assert.equal(accountName(accounts[0]), 'example.com')
  assert.equal(accountName(accounts[1]), 'iCloud')
  assert.equal(accountName(accounts[3]), 'Gast')
})

test('Schlüssel im Zwischenspeicher hängen nicht von der Reihenfolge ab', () => {
  assert.equal(cacheKey('calendar', { start: 1, account: 'a', end: 2 }), cacheKey('calendar', { account: 'a', end: 2, start: 1 }))
  assert.equal(cacheKey('mailList', { account: 'a', folderId: 'f', next: undefined }), 'mailList:{"account":"a","folderId":"f"}')
})
