import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calendarColor, mapCalendars } from '../src/main/engine/calendars.ts'

test('Graph: Hauptkalender heißt default, geteilte nennen ihre Besitzerin, Farben aus hexColor oder Name', () => {
  const list = [
    { id: 'AAA', name: 'Geburtstage', color: 'lightGreen', hexColor: '', canShare: false, owner: { name: 'Sam', address: 'sam@example.org' } },
    { id: 'BBB', name: 'Kalender', color: 'auto', hexColor: '', isDefaultCalendar: true, canShare: true, owner: { name: 'Sam', address: 'sam@example.org' } },
    { id: 'CCC', name: 'Kim Muster', color: 'auto', hexColor: '#E3008C', canShare: false, owner: { name: 'Kim Muster', address: 'kim@example.org' } },
    { id: 'DDD', name: 'Projekte', color: 'lightTeal', canShare: true, owner: { name: 'Sam', address: 'Sam@Example.org' } }
  ]
  assert.deepEqual(mapCalendars(list, { upn: 'sam@example.org' }), [
    { id: 'default', name: 'Kalender', color: undefined, isDefault: true, owner: undefined },
    { id: 'AAA', name: 'Geburtstage', color: '#498205', isDefault: undefined, owner: undefined },
    { id: 'DDD', name: 'Projekte', color: '#038387', isDefault: undefined, owner: undefined },
    { id: 'CCC', name: 'Kim Muster', color: '#e3008c', isDefault: undefined, owner: 'Kim Muster' }
  ])
})

test('Outlook: PascalCase, Hauptkalender über die ID aus /me/calendar, ohne sie ein Ersatzeintrag', () => {
  const list = [
    { Id: 'X1', Name: 'Calendar', Color: 'LightBlue', Owner: { Name: 'Sam', Address: 'sam@example.org' } },
    { Id: 'X2', Name: 'Holidays', Color: 'Auto' }
  ]
  assert.deepEqual(
    mapCalendars(list, { defaultId: 'X1', upn: 'sam@example.org' }).map((c) => [c.id, c.name, c.color]),
    [
      ['default', 'Calendar', '#0078d4'],
      ['X2', 'Holidays', undefined]
    ]
  )
  // Ohne erkannten Hauptkalender bleibt er wählbar, die App lädt ihn dann über Teams
  assert.deepEqual(
    mapCalendars(list, { upn: 'sam@example.org', defaultName: 'Kalender' }).map((c) => c.id),
    ['default', 'X1', 'X2']
  )
})

test('Kalenderfarbe: nur gültige Hex-Werte, unbekannte Namen ohne Farbe', () => {
  assert.equal(calendarColor('#00FF00', 'lightRed'), '#00ff00')
  assert.equal(calendarColor('', 'lightRed'), '#d13438')
  assert.equal(calendarColor('red', 'auto'), undefined)
  assert.equal(calendarColor(undefined, undefined), undefined)
})

test('Nur lesbare Kalender (canEdit false) sind readOnly, ohne Angabe beschreibbar', () => {
  const list = mapCalendars(
    [
      { id: 'A', name: 'Feiertage', canEdit: false },
      { id: 'B', name: 'Projekte', canEdit: true },
      { Id: 'C', Name: 'Kim', CanEdit: false },
      { id: 'D', name: 'Alt' }
    ],
    { defaultId: 'B' }
  )
  assert.deepEqual(
    list.map((c) => [c.id, !!c.readOnly]),
    [
      ['default', false],
      ['A', true],
      ['C', true],
      ['D', false]
    ]
  )
})
