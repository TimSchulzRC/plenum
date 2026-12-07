import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchPerson, nameQueries } from '../src/shared/call-names.ts'

test('Personen passen unabhängig von Reihenfolge, Komma und Akzenten', () => {
  const people = [
    { mri: '8:orgid:1', displayName: 'Tim Schulz' },
    { mri: '8:orgid:2', displayName: 'Schulz, Timo' }
  ]
  assert.equal(matchPerson('Schulz, Tim', people)?.mri, '8:orgid:1')
  assert.equal(matchPerson('Schulz, Timo', people)?.mri, '8:orgid:2')
  assert.equal(matchPerson('Schulz', people), undefined)
  assert.equal(
    matchPerson('Max Weber', [
      { mri: 'a', displayName: 'Max Weber' },
      { mri: 'b', displayName: 'Weber, Max' }
    ]),
    undefined,
    'gleichnamige Personen sind nicht eindeutig'
  )
  assert.equal(matchPerson('Max Weber', [{ mri: 'a', displayName: 'Max Weber' }, { mri: 'a', displayName: 'Max Weber' }])?.mri, 'a')
  assert.equal(matchPerson('Zoë Bauer', [{ mri: 'x', displayName: 'Bauer, Zoe' }])?.mri, 'x')
})

test('Externe passen nur zu Gastkonten', () => {
  const people = [
    { mri: 'int', displayName: 'Boettcher', upn: 'boettcher@firma.de' },
    { mri: 'gast', displayName: 'Anna Berg', upn: 'anna_extern.de#EXT#@firma.onmicrosoft.com' }
  ]
  assert.equal(matchPerson('Boettcher', people, true), undefined)
  assert.equal(matchPerson('Boettcher', people)?.mri, 'int')
  assert.equal(matchPerson('Anna Berg', people, true)?.mri, 'gast')
})

test('Suchanfragen probieren beide Namensreihenfolgen', () => {
  assert.deepEqual(nameQueries('Schulz, Tim'), ['Schulz, Tim', 'Tim Schulz'])
  assert.deepEqual(nameQueries('Tim Schulz'), ['Tim Schulz'])
})
