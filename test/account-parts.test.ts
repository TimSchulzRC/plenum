import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accountUses, isMicrosoft, setAccountPart } from '../src/shared/accounts.ts'
import { settingsChanges } from '../src/shared/analytics.ts'
import type { AppSettings } from '../src/shared/types.ts'

test('Teile je Konto: ohne Eintrag an, gespeichert werden nur Abweichungen', () => {
  assert.equal(accountUses(undefined, 'a', 'mail'), true)
  assert.equal(accountUses({}, 'a', 'calendar'), true)
  const off = setAccountPart(undefined, 'g1', 'calendar', false)
  assert.deepEqual(off, { g1: { calendar: false } })
  assert.equal(accountUses({ accountParts: off }, 'g1', 'calendar'), false)
  assert.equal(accountUses({ accountParts: off }, 'g1', 'mail'), true)
  assert.equal(accountUses({ accountParts: off }, 'a', 'calendar'), true)
  const both = setAccountPart(off, 'g1', 'mail', false)
  assert.deepEqual(both, { g1: { calendar: false, mail: false } })
  // Wieder an: Eintrag weg, das Konto bleibt leer stehen, damit Plenum Sync das Einschalten mitnimmt
  const on = setAccountPart(setAccountPart(both, 'g1', 'mail', true), 'g1', 'calendar', true)
  assert.deepEqual(on, { g1: {} })
  assert.equal(accountUses({ accountParts: on }, 'g1', 'mail'), true)
  // Das alte Objekt bleibt unverändert (Zustand im Store)
  assert.deepEqual(off, { g1: { calendar: false } })
})

test('Kontoart: ohne kind Microsoft, iCloud und Google nicht', () => {
  assert.equal(isMicrosoft({}), true)
  assert.equal(isMicrosoft({ kind: 'icloud' }), false)
  assert.equal(isMicrosoft({ kind: 'google' }), false)
  assert.equal(isMicrosoft(undefined), false)
})

test('Nutzungsdaten: Teil an oder aus ohne die ID des Kontos', () => {
  const base = { theme: 'system' } as AppSettings
  const off = { ...base, accountParts: { g1: { calendar: false } } }
  assert.deepEqual(settingsChanges(base, off), [{ event: 'setting_changed', props: { setting: 'accountPart', value: 'calendar:off' } }])
  assert.deepEqual(settingsChanges(off, { ...base, accountParts: {} }), [{ event: 'setting_changed', props: { setting: 'accountPart', value: 'calendar:on' } }])
  assert.deepEqual(settingsChanges(off, off), [])
})
