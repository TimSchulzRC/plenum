import assert from 'node:assert/strict'
import { test } from 'node:test'
import { migrateAccountSettings, primaryAccountId } from '../src/shared/accounts.ts'
import { settingsChanges } from '../src/shared/analytics.ts'
import type { AppSettings } from '../src/shared/types.ts'

const accounts = [{ id: 'a' }, { id: 'a-g', parentId: 'a' }, { id: 'b' }, { id: 'b-g', parentId: 'b' }]

test('Hauptkonto: das gewählte Konto', () => {
  assert.equal(primaryAccountId(accounts, 'b'), 'b')
  assert.equal(primaryAccountId(accounts, 'a'), 'a')
})

test('Hauptkonto: ohne Wahl oder mit entferntem Konto das erste Konto', () => {
  assert.equal(primaryAccountId(accounts, undefined), 'a')
  assert.equal(primaryAccountId(accounts, 'weg'), 'a')
  assert.equal(primaryAccountId([{ id: 'x', parentId: 'weg' }, { id: 'b' }], undefined), 'x')
  assert.equal(primaryAccountId([], 'a'), undefined)
})

test('Hauptkonto: ein Gastmandant zählt als sein Konto', () => {
  assert.equal(primaryAccountId(accounts, 'b-g'), 'b')
})

test('Alte Einstellungen: das zuletzt im Wechsler gewählte Konto wird Hauptkonto', () => {
  assert.deepEqual(migrateAccountSettings({ theme: 'dark', activeAccountId: 'b' }), { theme: 'dark', primaryAccountId: 'b' })
  // Ein gewähltes Hauptkonto bleibt, der alte Wert fällt weg
  assert.deepEqual(migrateAccountSettings({ primaryAccountId: 'a', activeAccountId: 'b' }), { primaryAccountId: 'a' })
  assert.deepEqual(migrateAccountSettings({ theme: 'light' }), { theme: 'light' })
  // Ein Gastmandant als alter Wert bleibt gespeichert, primaryAccountId macht daraus sein Konto
  const migrated = migrateAccountSettings<{ primaryAccountId?: string }>({ activeAccountId: 'a-g' })
  assert.equal(primaryAccountId(accounts, migrated.primaryAccountId), 'a')
})

test('Hauptkonto gewechselt: Nutzungsdaten ohne die ID des Kontos', () => {
  const base = { theme: 'system', notifications: true, notificationSound: true, showMessagePreview: true, runAllAccounts: true, compactChatList: false } satisfies AppSettings
  assert.deepEqual(settingsChanges({ ...base, primaryAccountId: 'a' }, { ...base, primaryAccountId: 'b' }), [{ event: 'setting_changed', props: { setting: 'primaryAccount', value: 'changed' } }])
  assert.deepEqual(settingsChanges({ ...base, primaryAccountId: 'a' }, { ...base, primaryAccountId: 'a' }), [])
})
