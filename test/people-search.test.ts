import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchesPerson, mergePeople, parseSubstratePeople } from '../src/main/engine/people-search.ts'

const substrate = (...suggestions: object[]) => ({ Groups: [{ Suggestions: suggestions }] })

test('Kollegen aus dem Verzeichnis kommen mit MRI, das eigene Konto fehlt', () => {
  const res = substrate(
    { DisplayName: 'Anna Berg', EmailAddresses: ['anna.berg@firma.example'], UserPrincipalName: 'anna.berg@firma.example', ExternalDirectoryObjectId: 'a1', JobTitle: 'Einkauf' },
    { DisplayName: 'Ich', MRI: '8:orgid:me', EmailAddresses: ['ich@firma.example'] }
  )
  assert.deepEqual(parseSubstratePeople(res, '8:orgid:me'), [
    { mri: '8:orgid:a1', displayName: 'Anna Berg', email: 'anna.berg@firma.example', upn: 'anna.berg@firma.example', jobTitle: 'Einkauf', department: undefined, objectId: 'a1' }
  ])
})

test('Externe Kontakte nur mit Adresse bleiben als Kontakt erhalten', () => {
  const res = substrate({ DisplayName: 'Ben Kunde', EmailAddresses: ['Ben.Kunde@kunde.example'], PeopleSubtype: 'ImplicitContact' })
  assert.deepEqual(parseSubstratePeople(res), [
    { mri: 'mailto:ben.kunde@kunde.example', displayName: 'Ben Kunde', email: 'Ben.Kunde@kunde.example', jobTitle: undefined, department: undefined, type: 'contact' }
  ])
})

test('Treffer ohne Kennung und ohne Adresse fallen weg, ohne Namen steht die Adresse da', () => {
  const res = substrate({ DisplayName: 'Nur ein Name' }, { EmailAddresses: ['info@kunde.example'] }, null)
  assert.deepEqual(
    parseSubstratePeople(res).map((p) => p.displayName),
    ['info@kunde.example']
  )
  assert.deepEqual(parseSubstratePeople(undefined), [])
})

test('Suchbegriff passt auf Wortanfänge und den Anfang der Adresse', () => {
  const anna = { mri: '8:orgid:a', displayName: 'Berg, Anna (Einkauf)', email: 'anna.berg@firma.example' }
  assert.ok(matchesPerson(anna, 'an'))
  assert.ok(matchesPerson(anna, 'Berg'))
  assert.ok(matchesPerson(anna, 'ein'))
  assert.ok(matchesPerson(anna, 'anna.b'))
  assert.ok(matchesPerson(anna, '@firma'))
  assert.ok(!matchesPerson({ mri: '8:orgid:j', displayName: 'Johann Meier' }, 'an'))
  assert.ok(!matchesPerson(anna, 'irma'))
  assert.ok(!matchesPerson(anna, ' '))
})

test('Reihenfolge der Quellen bleibt, Doppelte fallen weg, auch über die Adresse', () => {
  const anna = { mri: '8:orgid:a', displayName: 'Anna Berg', email: 'anna@firma.example' }
  const annaContact = { mri: 'mailto:anna@firma.example', displayName: 'Anna', email: 'Anna@Firma.example', type: 'contact' as const }
  const ben = { mri: 'mailto:ben@kunde.example', displayName: 'Ben', email: 'ben@kunde.example', type: 'contact' as const }
  const carl = { mri: '8:orgid:c', displayName: 'Carl' }
  // Anna mit Teams-Kennung nimmt den Platz ihres Kontakts ein
  assert.deepEqual(
    mergePeople([[annaContact, ben, carl], [anna, carl]]).map((p) => p.mri),
    ['8:orgid:a', 'mailto:ben@kunde.example', '8:orgid:c']
  )
  assert.equal(mergePeople([[anna, ben, carl]], 2).length, 2)
})
