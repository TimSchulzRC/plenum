import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attendeeResponse, countResponses, eventAttendees, mapAttendees, ownResponse } from '../src/shared/attendees.ts'
import type { EventAttendee } from '../src/shared/types.ts'

test('Antworten aus Graph, Outlook und Exchange', () => {
  assert.equal(attendeeResponse('accepted'), 'accepted')
  assert.equal(attendeeResponse('Accepted'), 'accepted')
  assert.equal(attendeeResponse('tentativelyAccepted'), 'tentative')
  assert.equal(attendeeResponse('TentativelyAccepted'), 'tentative')
  assert.equal(attendeeResponse('Tentative'), 'tentative')
  assert.equal(attendeeResponse('declined'), 'declined')
  assert.equal(attendeeResponse('notResponded'), 'none')
  assert.equal(attendeeResponse('organizer'), 'none')
  assert.equal(attendeeResponse(undefined), 'none')
})

test('Graph-Teilnehmer ohne Organisator', () => {
  const list = mapAttendees(
    [
      { type: 'required', status: { response: 'organizer' }, emailAddress: { name: 'Org', address: 'org@contoso.de' } },
      { type: 'required', status: { response: 'accepted' }, emailAddress: { name: 'Kim', address: 'kim@contoso.de' } },
      { type: 'optional', status: { response: 'none' }, emailAddress: { name: 'Lou', address: 'lou@contoso.de' } },
      { type: 'resource', status: { response: 'accepted' }, emailAddress: { name: 'Raum 1', address: 'raum1@contoso.de' } },
      { type: 'required', status: { response: 'none' }, emailAddress: {} }
    ],
    'org@contoso.de'
  )
  assert.deepEqual(list, [
    { name: 'Kim', email: 'kim@contoso.de', type: 'required', response: 'accepted' },
    { name: 'Lou', email: 'lou@contoso.de', type: 'optional', response: 'none' },
    { name: 'Raum 1', email: 'raum1@contoso.de', type: 'resource', response: 'accepted' }
  ])
})

test('Outlook REST in PascalCase, Organisator über die Adresse erkannt', () => {
  const list = mapAttendees(
    [
      { Type: 'Required', Status: { Response: 'None' }, EmailAddress: { Name: 'Org', Address: 'ORG@contoso.de' } },
      { Type: 'Required', Status: { Response: 'Declined' }, EmailAddress: { Name: 'Kim', Address: 'kim@contoso.de' } }
    ],
    'org@contoso.de'
  )
  assert.deepEqual(list, [{ name: 'Kim', email: 'kim@contoso.de', type: 'required', response: 'declined' }])
})

test('Ohne Liste in der Quelle: undefined, nicht leer', () => {
  assert.equal(mapAttendees(undefined), undefined)
  assert.deepEqual(mapAttendees([]), [])
})

const kim = (response: EventAttendee['response']): EventAttendee => ({ name: 'Kim', email: 'kim@contoso.de', type: 'required', response })
const me = (response: EventAttendee['response']): EventAttendee => ({ name: 'Ich', email: 'me@fabrikam.de', type: 'required', response })
const addresses: Record<string, string> = { a: 'me@fabrikam.de', b: 'org@contoso.de' }
const addressOf = (id: string) => addresses[id]

test('Kopie des Organisators gewinnt, eigene Antwort kommt aus myResponse', () => {
  const list = eventAttendees(
    [
      // Kopie als Eingeladener: Antworten der anderen unbekannt
      { accountId: 'a', event: { attendees: [kim('none'), me('none')], organizerEmail: 'org@contoso.de', myResponse: 'tentativelyAccepted' } },
      // Kopie des Organisators (zweites eigenes Konto)
      { accountId: 'b', event: { attendees: [kim('accepted'), me('none')], organizerEmail: 'org@contoso.de', myResponse: 'organizer' } }
    ],
    addressOf
  )
  assert.deepEqual(list?.attendees, [kim('accepted'), me('tentative')])
  assert.equal(list?.source.accountId, 'b')
})

test('Ohne Organisator-Kopie zählt die Kopie mit den meisten Antworten', () => {
  const list = eventAttendees(
    [
      { accountId: 'x', event: { attendees: [kim('none')], organizerEmail: 'org@contoso.de' } },
      { accountId: 'y', event: { attendees: [kim('declined')], organizerEmail: 'org@contoso.de' } }
    ],
    () => undefined
  )
  assert.deepEqual(list?.attendees, [kim('declined')])
})

test('Sortierung nach Antwort, Pflicht vor optional, ohne Räume', () => {
  const lou: EventAttendee = { name: 'Lou', email: 'lou@contoso.de', type: 'optional', response: 'accepted' }
  const room: EventAttendee = { name: 'Raum', email: 'raum@contoso.de', type: 'resource', response: 'accepted' }
  const list = eventAttendees([{ accountId: 'x', event: { attendees: [kim('none'), lou, room, me('accepted')] } }], () => undefined)!.attendees
  assert.deepEqual(
    list.map((a) => a.name),
    ['Ich', 'Lou', 'Kim']
  )
  assert.deepEqual(countResponses(list), { accepted: 2, tentative: 0, declined: 0, none: 1 })
})

test('Keine Quelle mit Teilnehmern: undefined', () => {
  assert.equal(eventAttendees([{ accountId: 'x', event: {} }], () => undefined), undefined)
  assert.equal(eventAttendees([{ accountId: 'x', event: { attendees: [] } }], () => undefined), undefined)
})

test('Eigener Blocker ohne Eingeladene schlägt die Besprechung nicht', () => {
  const found = eventAttendees(
    [
      // Blocker, den Konto a für sich angelegt hat: a ist Organisator, niemand eingeladen
      { accountId: 'a', event: { attendees: [], organizerEmail: 'me@fabrikam.de' } },
      { accountId: 'b', event: { attendees: [kim('accepted')], organizerEmail: 'robin@contoso.de' } }
    ],
    addressOf
  )
  assert.equal(found?.source.accountId, 'b')
  assert.deepEqual(found?.attendees, [kim('accepted')])
})

test('mt: Adresse direkt am Eintrag, Organisator mit type "Organizer", Pflicht ohne type', () => {
  const list = mapAttendees(
    [
      { address: 'org@contoso.de', name: 'Org', role: 'User', type: 'Organizer', status: { response: 'None' } },
      { address: 'kim@contoso.de', name: 'Kim', role: 'User', status: { response: 'Tentative', time: '2026-11-30T10:00:00Z' } },
      { address: 'lou@contoso.de', name: 'Lou', role: 'User', type: 'Optional', status: { response: 'NotResponded' } },
      { address: 'raum@contoso.de', name: 'Raum', role: 'User', type: 'Resource', status: { response: 'Accepted' } }
    ],
    undefined
  )
  assert.deepEqual(list, [
    { name: 'Kim', email: 'kim@contoso.de', type: 'required', response: 'tentative' },
    { name: 'Lou', email: 'lou@contoso.de', type: 'optional', response: 'none' },
    { name: 'Raum', email: 'raum@contoso.de', type: 'resource', response: 'accepted' }
  ])
})

test('Eigene Antwort: zugesagt, mit Vorbehalt, abgelehnt, offen, organisiert', () => {
  const me = { address: 'me@contoso.de', name: 'Ich' }
  const other = { organizer: 'Org', organizerEmail: 'org@contoso.de' }
  assert.equal(ownResponse({ ...other, myResponse: 'accepted' }, me), 'accepted')
  assert.equal(ownResponse({ ...other, myResponse: 'Accepted' }, me), 'accepted')
  assert.equal(ownResponse({ ...other, myResponse: 'tentativelyAccepted' }, me), 'tentative')
  assert.equal(ownResponse({ ...other, myResponse: 'Tentative' }, me), 'tentative')
  assert.equal(ownResponse({ ...other, myResponse: 'Declined' }, me), 'declined')
  assert.equal(ownResponse({ ...other, myResponse: 'notResponded' }, me), 'pending')
  assert.equal(ownResponse({ ...other, myResponse: 'NotResponded' }, me), 'pending')
  assert.equal(ownResponse({ ...other, myResponse: 'NoResponseReceived' }, me), 'pending')
  assert.equal(ownResponse({ ...other, myResponse: 'needs-action' }, me), 'pending')
  assert.equal(ownResponse({ ...other, myResponse: 'organizer' }, me), 'organizer')
  assert.equal(ownResponse({ ...other, myResponse: 'Organizer' }, me), 'organizer')
})

test('Eigene Antwort "none": offen nur, wenn ein anderer organisiert', () => {
  const me = { address: 'me@contoso.de', name: 'Ich' }
  // Einladung eines anderen ohne Antwort
  assert.equal(ownResponse({ organizer: 'Org', organizerEmail: 'org@contoso.de', myResponse: 'none' }, me), 'pending')
  assert.equal(ownResponse({ organizer: 'Org', myResponse: 'None' }, me), 'pending')
  // Eigener Termin ohne Einladung
  assert.equal(ownResponse({ organizer: 'Ich', organizerEmail: 'ME@contoso.de', myResponse: 'none' }, me), 'organizer')
  assert.equal(ownResponse({ organizer: 'Ich', myResponse: 'None' }, me), 'organizer')
  // Eigener CalDAV-Termin, du stehst ohne PARTSTAT unter den Eingeladenen
  assert.equal(ownResponse({ organizer: 'Ich', organizerEmail: 'me@contoso.de', myResponse: 'needs-action' }, me), 'organizer')
  // Ohne Organisator und ohne Antwort ist nichts zu zeigen
  assert.equal(ownResponse({ myResponse: 'none' }, me), undefined)
  assert.equal(ownResponse({ organizer: 'Org' }, me), undefined)
  assert.equal(ownResponse({ organizer: 'Org', myResponse: 'unknown' }, me), undefined)
  assert.equal(ownResponse({ organizer: 'Org', myResponse: 'delegated' }, me), undefined)
})
