import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseXml, find, findAll, textOf } from '../src/main/icloud/xml.ts'
import { eventsInRange, newEventIcs } from '../src/main/icloud/ics.ts'
import { AuthError, CalDav, DavError, davColor, markDefault, parseCalendars, type Fetch } from '../src/main/icloud/caldav.ts'
import { folderKind, hasAttachments, mapAttachments, mapFolder, messageId, parseMessageId, previewPart, previewText, subjectHeader, specialPaths } from '../src/main/icloud/imap-map.ts'

process.env.TZ = 'Europe/Berlin'

const day = (s: string) => Date.parse(s)

// ---------- XML ----------

test('XML: Namensräume zählen nicht, Entitäten und CDATA werden gelesen', () => {
  const xml = parseXml(
    `<?xml version="1.0"?><multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><response><href>/1/calendars/home/</href>` +
      `<propstat><prop><displayname>Arbeit &amp; Privat</displayname><C:calendar-data><![CDATA[BEGIN:VCALENDAR\nEND:VCALENDAR]]></C:calendar-data></prop></propstat></response></multistatus>`
  )
  assert.equal(textOf(find(xml, 'href')), '/1/calendars/home/')
  assert.equal(textOf(find(xml, 'displayname')), 'Arbeit & Privat')
  assert.equal(find(xml, 'calendar-data')?.text, 'BEGIN:VCALENDAR\nEND:VCALENDAR')
  assert.equal(findAll(xml, 'response').length, 1)
})

// ---------- iCalendar ----------

const vcal = (body: string, tz = '') => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\n${tz}${body}END:VCALENDAR\r\n`

const BERLIN = [
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Berlin',
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'TZNAME:CEST',
  'DTSTART:19700329T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'TZNAME:CET',
  'DTSTART:19701025T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'END:STANDARD',
  'END:VTIMEZONE',
  ''
].join('\r\n')

test('Einzeltermin mit Zeitzone, Ort, Teilnehmern und eigener Antwort', () => {
  const ics = vcal(
    [
      'BEGIN:VEVENT',
      'UID:abc-1',
      'DTSTAMP:20261201T000000Z',
      'DTSTART;TZID=Europe/Berlin:20261208T100000',
      'DTEND;TZID=Europe/Berlin:20261208T113000',
      'SUMMARY:Zahnarzt',
      'LOCATION:Praxis',
      'DESCRIPTION:Bitte Karte mitbringen',
      'ORGANIZER;CN=Anna:mailto:anna@example.com',
      'ATTENDEE;CN=Anna;PARTSTAT=ACCEPTED:mailto:anna@example.com',
      'ATTENDEE;CN=Ich;PARTSTAT=TENTATIVE:mailto:me@icloud.com',
      'ATTENDEE;CN=Raum;CUTYPE=ROOM:mailto:raum@example.com',
      'END:VEVENT',
      ''
    ].join('\r\n'),
    BERLIN
  )
  const [e] = eventsInRange(ics, day('2026-12-07T00:00:00Z'), day('2026-12-14T00:00:00Z'), 'cal1', ['ME@icloud.com'])
  assert.equal(e.event.subject, 'Zahnarzt')
  assert.equal(e.event.start, day('2026-12-08T09:00:00Z'))
  assert.equal(e.event.end, day('2026-12-08T10:30:00Z'))
  assert.equal(e.event.isAllDay, false)
  assert.equal(e.event.location, 'Praxis')
  assert.equal(e.event.organizer, 'Anna')
  assert.equal(e.event.organizerEmail, 'anna@example.com')
  assert.equal(e.event.iCalUId, 'abc-1')
  assert.equal(e.event.myResponse, 'tentative')
  // Organisator fehlt in der Liste, der Raum ist eine Ressource
  assert.deepEqual(
    e.event.attendees?.map((a) => [a.email, a.type, a.response]),
    [
      ['me@icloud.com', 'required', 'tentative'],
      ['raum@example.com', 'resource', 'none']
    ]
  )
  assert.equal(e.details.body, 'Bitte Karte mitbringen')
})

test('Offene Einladung: NEEDS-ACTION bleibt als eigene Antwort erkennbar', () => {
  const ics = vcal(
    [
      'BEGIN:VEVENT',
      'UID:inv-1',
      'DTSTAMP:20261201T000000Z',
      'DTSTART:20261208T090000Z',
      'DTEND:20261208T100000Z',
      'SUMMARY:Abstimmung',
      'ORGANIZER;CN=Anna:mailto:anna@example.com',
      'ATTENDEE;CN=Ich;PARTSTAT=NEEDS-ACTION:mailto:me@icloud.com',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:inv-2',
      'DTSTAMP:20261201T000000Z',
      'DTSTART:20261209T090000Z',
      'DTEND:20261209T100000Z',
      'SUMMARY:Ohne PARTSTAT',
      'ORGANIZER;CN=Anna:mailto:anna@example.com',
      'ATTENDEE;CN=Ich:mailto:me@icloud.com',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:own-1',
      'DTSTAMP:20261201T000000Z',
      'DTSTART:20261210T090000Z',
      'DTEND:20261210T100000Z',
      'SUMMARY:Eigener Termin',
      'ORGANIZER;CN=Ich:mailto:Ich@me.example',
      'ATTENDEE;CN=Ich:mailto:ich@me.example',
      'ATTENDEE;CN=Anna;PARTSTAT=ACCEPTED:mailto:anna@example.com',
      'END:VEVENT',
      ''
    ].join('\r\n')
  )
  const [e, f, g] = eventsInRange(ics, day('2026-12-07T00:00:00Z'), day('2026-12-14T00:00:00Z'), 'cal1', ['me@icloud.com', 'ich@me.example'])
  assert.equal(e.event.myResponse, 'needs-action')
  // Ohne Angabe gilt NEEDS-ACTION (RFC 5545)
  assert.equal(f.event.myResponse, 'needs-action')
  // Selbst organisiert mit einer Zweitadresse, ohne PARTSTAT unter den Eingeladenen
  assert.equal(g.event.myResponse, 'organizer')
  // In der Teilnehmerliste zählt sie weiter als keine Antwort
  assert.deepEqual(e.event.attendees?.map((a) => a.response), ['none'])
})

test('Ganztägig wie bei Graph als Mitternacht UTC, ohne DTEND einen Tag lang', () => {
  const ics = vcal(['BEGIN:VEVENT', 'UID:geb', 'DTSTAMP:20261201T000000Z', 'DTSTART;VALUE=DATE:20261209', 'SUMMARY:Geburtstag', 'END:VEVENT', ''].join('\r\n'))
  const [e] = eventsInRange(ics, day('2026-12-07T00:00:00Z'), day('2026-12-14T00:00:00Z'), 'cal1')
  assert.equal(e.event.isAllDay, true)
  assert.equal(e.event.start, day('2026-12-09T00:00:00Z'))
  assert.equal(e.event.end, day('2026-12-10T00:00:00Z'))
})

test('Serie: nur Vorkommen im Zeitraum, verschobene Ausnahme, gestrichenes Datum, eigene IDs', () => {
  const ics = vcal(
    [
      'BEGIN:VEVENT',
      'UID:weekly',
      'DTSTAMP:20261201T000000Z',
      'DTSTART;TZID=Europe/Berlin:20260105T090000',
      'DTEND;TZID=Europe/Berlin:20260105T093000',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,WE',
      'EXDATE;TZID=Europe/Berlin:20261209T090000',
      'SUMMARY:Standup',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:weekly',
      'DTSTAMP:20261201T000000Z',
      'RECURRENCE-ID;TZID=Europe/Berlin:20261207T090000',
      'DTSTART;TZID=Europe/Berlin:20261207T140000',
      'DTEND;TZID=Europe/Berlin:20261207T143000',
      'SUMMARY:Standup (verschoben)',
      'END:VEVENT',
      ''
    ].join('\r\n'),
    BERLIN
  )
  const list = eventsInRange(ics, day('2026-12-06T23:00:00Z'), day('2026-12-13T23:00:00Z'), 'cal1')
  // Mo 7.12. verschoben auf 14 Uhr, Mi 9.12. gestrichen
  assert.deepEqual(
    list.map((e) => [e.event.subject, new Date(e.event.start).toISOString()]),
    [['Standup (verschoben)', '2026-12-07T13:00:00.000Z']]
  )
  assert.equal(list[0].event.id, `cal1|weekly|${day('2026-12-07T08:00:00Z')}`)
  const next = eventsInRange(ics, day('2026-12-13T23:00:00Z'), day('2026-12-20T23:00:00Z'), 'cal1')
  assert.equal(next.length, 2)
  assert.equal(new Set(next.map((e) => e.event.id)).size, 2)
})

test('Serie: ein Vorkommen von nach dem Zeitraum hinein verschoben erscheint', () => {
  const ics = vcal(
    [
      'BEGIN:VEVENT',
      'UID:moved',
      'DTSTAMP:20261201T000000Z',
      'DTSTART;TZID=Europe/Berlin:20261102T090000',
      'DTEND;TZID=Europe/Berlin:20261102T100000',
      'RRULE:FREQ=WEEKLY',
      'SUMMARY:Jour fixe',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:moved',
      'DTSTAMP:20261201T000000Z',
      'RECURRENCE-ID;TZID=Europe/Berlin:20261221T090000',
      'DTSTART;TZID=Europe/Berlin:20261211T090000',
      'DTEND;TZID=Europe/Berlin:20261211T100000',
      'SUMMARY:Jour fixe (vorgezogen)',
      'END:VEVENT',
      ''
    ].join('\r\n'),
    BERLIN
  )
  // Woche 7.–13.12.: Mo 7.12. regulär, dazu der vom 21.12. auf Fr 11.12. vorgezogene
  const list = eventsInRange(ics, day('2026-12-06T23:00:00Z'), day('2026-12-13T23:00:00Z'), 'cal1')
  assert.deepEqual(
    list.map((e) => e.event.subject),
    ['Jour fixe', 'Jour fixe (vorgezogen)']
  )
})

test('Teams-Link aus einer weitergeleiteten Einladung wird zum Teilnehmen-Link', () => {
  const ics = vcal(
    [
      'BEGIN:VEVENT',
      'UID:teams',
      'DTSTAMP:20261201T000000Z',
      'DTSTART:20261208T120000Z',
      'DTEND:20261208T130000Z',
      'SUMMARY:Abstimmung',
      'DESCRIPTION:Hier teilnehmen: https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0?context=%7b%7d \\nDanke',
      'STATUS:CANCELLED',
      'TRANSP:TRANSPARENT',
      'END:VEVENT',
      ''
    ].join('\r\n')
  )
  const [e] = eventsInRange(ics, day('2026-12-07T00:00:00Z'), day('2026-12-14T00:00:00Z'), 'cal1')
  assert.equal(e.event.joinUrl, 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0?context=%7b%7d')
  assert.equal(e.event.isOnlineMeeting, true)
  assert.equal(e.event.isCancelled, true)
  assert.equal(e.event.showAs, 'free')
})

// ---------- CalDAV ----------

function fakeServer(routes: Record<string, (init: { method: string; headers: Record<string, string>; body?: string }) => { status: number; body?: string; headers?: Record<string, string> }>) {
  const calls: { url: string; method: string; auth?: string; headers: Record<string, string>; body?: string }[] = []
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, method: init.method, auth: init.headers.authorization, headers: init.headers, body: init.body })
    const r = routes[`${init.method} ${url}`]
    if (!r) return new Response('nope', { status: 404 })
    const out = r(init)
    return new Response(out.status === 204 ? null : (out.body ?? ''), { status: out.status, headers: out.headers })
  }
  return { fetch, calls }
}

const ms = (inner: string) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/">${inner}</d:multistatus>`

test('CalDAV: folgt der Weiterleitung mit Anmeldung, findet Principal, Adressen und Kalender', async () => {
  const event = vcal(['BEGIN:VEVENT', 'UID:x1', 'DTSTAMP:20261201T000000Z', 'DTSTART:20261208T080000Z', 'DTEND:20261208T090000Z', 'SUMMARY:Termin', 'END:VEVENT', ''].join('\r\n'))
  const { fetch, calls } = fakeServer({
    'PROPFIND https://caldav.icloud.com/': () => ({ status: 301, headers: { location: 'https://p42-caldav.icloud.com/' } }),
    'PROPFIND https://p42-caldav.icloud.com/': () => ({
      status: 207,
      body: ms('<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/123/principal/</d:href></d:current-user-principal></d:prop></d:propstat></d:response>')
    }),
    'PROPFIND https://p42-caldav.icloud.com/123/principal/': () => ({
      status: 207,
      body: ms(
        '<d:response><d:href>/123/principal/</d:href><d:propstat><d:prop><d:displayname>Sam Beispiel</d:displayname>' +
          '<c:calendar-home-set><d:href>https://p42-caldav.icloud.com:443/123/calendars/</d:href></c:calendar-home-set>' +
          '<c:calendar-user-address-set><d:href>mailto:sam@example.org</d:href><d:href>urn:uuid:1</d:href><d:href>mailto:sam.b@icloud.com</d:href></c:calendar-user-address-set>' +
          '</d:prop></d:propstat></d:response>'
      )
    }),
    'PROPFIND https://p42-caldav.icloud.com/123/calendars/': () => ({
      status: 207,
      body: ms(
        '<d:response><d:href>/123/calendars/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>' +
          '<d:response><d:href>/123/calendars/home/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Privat</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:propstat></d:response>' +
          '<d:response><d:href>/123/calendars/tasks/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:propstat></d:response>' +
          '<d:response><d:href>/123/calendars/inbox/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:schedule-inbox/></d:resourcetype></d:prop></d:propstat></d:response>'
      )
    }),
    'REPORT https://p42-caldav.icloud.com/123/calendars/home/': (init) => {
      assert.match(init.body ?? '', /time-range start="20261207T000000Z" end="20261214T000000Z"/)
      assert.equal(init.headers.depth, '1')
      return { status: 207, body: ms(`<d:response><d:href>/123/calendars/home/x1.ics</d:href><d:propstat><d:prop><c:calendar-data>${event.replace(/&/g, '&amp;')}</c:calendar-data></d:prop></d:propstat></d:response>`) }
    }
  })
  const dav = new CalDav({ user: 'sam@example.org', password: 'abcd-efgh-ijkl-mnop', fetch })
  const p = await dav.principal()
  assert.equal(p.displayName, 'Sam Beispiel')
  assert.deepEqual(p.addresses, ['sam.b@icloud.com', 'sam@example.org'])
  assert.equal(p.home, 'https://p42-caldav.icloud.com/123/calendars/')
  const events = await dav.events(day('2026-12-07T00:00:00Z'), day('2026-12-14T00:00:00Z'))
  assert.deepEqual(
    events.map((e) => [e.event.subject, e.event.calendarId]),
    [['Termin', 'https://p42-caldav.icloud.com/123/calendars/home/']]
  )
  // Abgewählte Kalender fragt die App gar nicht erst
  const before = calls.length
  assert.deepEqual(await dav.events(day('2026-12-07T00:00:00Z'), day('2026-12-14T00:00:00Z'), []), [])
  assert.equal(calls.length, before)
  // Die Anmeldung geht auch nach der Weiterleitung mit
  assert.ok(calls.every((c) => c.auth === `Basic ${Buffer.from('sam@example.org:abcd-efgh-ijkl-mnop').toString('base64')}`))
})

test('CalDAV: 401 heißt AuthError, Weiterleitung auf fremden Host wird nicht verfolgt', async () => {
  const denied = fakeServer({ 'PROPFIND https://caldav.icloud.com/': () => ({ status: 401 }) })
  await assert.rejects(new CalDav({ user: 'a', password: 'b', fetch: denied.fetch }).principal(), AuthError)
  const evil = fakeServer({ 'PROPFIND https://caldav.icloud.com/': () => ({ status: 302, headers: { location: 'https://evil.example/' } }) })
  await assert.rejects(new CalDav({ user: 'a', password: 'b', fetch: evil.fetch }).principal(), /fremder Host/)
  assert.equal(evil.calls.length, 1)
  // Auch eine Adresse aus der Antwort bekommt die Anmeldung nur in der eigenen Domain
  const foreign = fakeServer({
    'PROPFIND https://caldav.icloud.com/': () => ({
      status: 207,
      body: ms('<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>https://evil.example/p/</d:href></d:current-user-principal></d:prop></d:propstat></d:response>')
    })
  })
  await assert.rejects(new CalDav({ user: 'a', password: 'b', fetch: foreign.fetch }).principal(), /fremder Host/)
  assert.equal(foreign.calls.length, 1)
})

test('Kalenderliste: nur Kalender mit Terminen', () => {
  const xml = parseXml(
    ms(
      '<d:response><d:href>/c/a/</d:href><d:propstat><d:prop><d:resourcetype><c:calendar/></d:resourcetype></d:prop></d:propstat></d:response>' +
        '<d:response><d:href>/c/b/</d:href><d:propstat><d:prop><d:resourcetype><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:propstat></d:response>'
    )
  )
  assert.deepEqual(
    parseCalendars(xml, 'https://h.icloud.com/c/').map((c) => c.href),
    ['https://h.icloud.com/c/a/']
  )
})

test('Kalenderliste: Farbe und Reihenfolge aus Apple Kalender', () => {
  const cal = (href: string, extra: string) =>
    `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype><c:calendar/></d:resourcetype><d:displayname>${href}</d:displayname>${extra}</d:prop></d:propstat></d:response>`
  const xml = parseXml(
    ms(
      cal('/c/ohne/', '') +
        cal('/c/arbeit/', '<a:calendar-color>#FFCC00FF</a:calendar-color><a:calendar-order>2</a:calendar-order>') +
        cal('/c/privat/', '<a:calendar-color symbolic-color="blue">#1BADF8</a:calendar-color><a:calendar-order>1</a:calendar-order>')
    )
  )
  assert.deepEqual(
    parseCalendars(xml, 'https://h.icloud.com/').map((c) => [c.name, c.color]),
    [
      ['/c/privat/', '#1badf8'],
      ['/c/arbeit/', '#ffcc00'],
      ['/c/ohne/', undefined]
    ]
  )
  assert.equal(davColor('blue'), undefined)
})

test('Kalenderliste: nur lesbare Kalender sind readOnly, eine unbekannte Eigenschaft (404) zählt nicht', () => {
  const priv = (p: string) => `<d:current-user-privilege-set>${p}</d:current-user-privilege-set>`
  const cal = (href: string, ok: string, missing = '') =>
    `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype><c:calendar/></d:resourcetype><d:displayname>${href}</d:displayname>${ok}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>` +
    (missing ? `<d:propstat><d:prop>${missing}</d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat>` : '') +
    '</d:response>'
  const xml = parseXml(
    ms(
      cal('/c/privat/', priv('<d:privilege><d:read/></d:privilege><d:privilege><d:write/></d:privilege>')) +
        cal('/c/geteilt/', priv('<d:privilege><d:read/></d:privilege><d:privilege><d:read-free-busy/></d:privilege>')) +
        cal('/c/alt/', '', '<d:current-user-privilege-set/>') +
        cal('/c/neu/', priv('<d:privilege><d:bind/></d:privilege>'))
    )
  )
  assert.deepEqual(
    parseCalendars(xml, 'https://h.icloud.com/').map((c) => [c.name, !!c.readOnly]),
    [
      ['/c/privat/', false],
      ['/c/geteilt/', true],
      ['/c/alt/', false],
      ['/c/neu/', false]
    ]
  )
})

test('Standardkalender: der vom Server genannte, wenn beschreibbar, sonst der erste beschreibbare', () => {
  const list = [
    { href: 'https://h.icloud.com/c/geteilt/', name: 'Geteilt', readOnly: true },
    { href: 'https://h.icloud.com/c/home/', name: 'Privat' },
    { href: 'https://h.icloud.com/c/work/', name: 'Arbeit' }
  ]
  const pick = (preferred?: string) => markDefault(list, preferred).filter((c) => c.isDefault).map((c) => c.name)
  assert.deepEqual(pick('https://h.icloud.com/c/work'), ['Arbeit'])
  assert.deepEqual(pick('https://h.icloud.com/c/geteilt/'), ['Privat'])
  assert.deepEqual(pick(undefined), ['Privat'])
})

// Konto mit zwei Kalendern, Standard über den Posteingang (RFC 6638)
function account(extra: Parameters<typeof fakeServer>[0] = {}) {
  const event = vcal(['BEGIN:VEVENT', 'UID:x1', 'DTSTAMP:20261201T000000Z', 'DTSTART:20261208T080000Z', 'DTEND:20261208T090000Z', 'SUMMARY:Termin', 'END:VEVENT', ''].join('\r\n'))
  const cal = (href: string, name: string) =>
    `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>${name}</d:displayname></d:prop></d:propstat></d:response>`
  return fakeServer({
    'PROPFIND https://caldav.icloud.com/': () => ({
      status: 207,
      body: ms('<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/123/principal/</d:href></d:current-user-principal></d:prop></d:propstat></d:response>')
    }),
    'PROPFIND https://caldav.icloud.com/123/principal/': () => ({
      status: 207,
      body: ms(
        '<d:response><d:href>/123/principal/</d:href><d:propstat><d:prop>' +
          '<c:calendar-home-set><d:href>/123/calendars/</d:href></c:calendar-home-set>' +
          '<c:schedule-inbox-URL><d:href>/123/calendars/inbox/</d:href></c:schedule-inbox-URL>' +
          '</d:prop></d:propstat></d:response>'
      )
    }),
    'PROPFIND https://caldav.icloud.com/123/calendars/': () => ({ status: 207, body: ms(cal('/123/calendars/home/', 'Privat') + cal('/123/calendars/work/', 'Arbeit')) }),
    'PROPFIND https://caldav.icloud.com/123/calendars/inbox/': () => ({
      status: 207,
      body: ms('<d:response><d:href>/123/calendars/inbox/</d:href><d:propstat><d:prop><c:schedule-default-calendar-URL><d:href>/123/calendars/work/</d:href></c:schedule-default-calendar-URL></d:prop></d:propstat></d:response>')
    }),
    'REPORT https://caldav.icloud.com/123/calendars/home/': () => ({
      status: 207,
      body: ms(`<d:response><d:href>/123/calendars/home/x1.ics</d:href><d:propstat><d:prop><d:getetag>"e1"</d:getetag><c:calendar-data>${event}</c:calendar-data></d:prop></d:propstat></d:response>`)
    }),
    ...extra
  })
}

test('CalDAV: Standardkalender aus dem Posteingang, Termine kennen ihre Datei und ETag', async () => {
  const { fetch } = account()
  const dav = new CalDav({ user: 'a', password: 'b', fetch })
  assert.deepEqual(
    (await dav.calendars()).map((c) => [c.name, !!c.isDefault]),
    [
      ['Privat', false],
      ['Arbeit', true]
    ]
  )
  const [e] = await dav.events(day('2026-12-07T00:00:00Z'), day('2026-12-14T00:00:00Z'), ['https://caldav.icloud.com/123/calendars/home/'])
  assert.deepEqual(e.object, { href: 'https://caldav.icloud.com/123/calendars/home/x1.ics', etag: '"e1"', scheduled: false })
})

test('CalDAV: neuer Termin als eigene Datei, überschreibt nie eine vorhandene', async () => {
  const { fetch, calls } = account({ 'PUT https://caldav.icloud.com/123/calendars/work/ABC-1.ics': () => ({ status: 201 }) })
  const dav = new CalDav({ user: 'a', password: 'b', fetch })
  const href = await dav.create('https://caldav.icloud.com/123/calendars/work/', 'ABC-1', 'BEGIN:VCALENDAR')
  assert.equal(href, 'https://caldav.icloud.com/123/calendars/work/ABC-1.ics')
  const put = calls.find((c) => c.method === 'PUT')
  assert.equal(put?.headers['if-none-match'], '*')
  assert.match(put?.headers['content-type'] ?? '', /^text\/calendar/)
  // Gibt es die Datei schon, bleibt sie, und der Fehler kommt an
  const taken = account({ 'PUT https://caldav.icloud.com/123/calendars/work/ABC-1.ics': () => ({ status: 412 }) })
  await assert.rejects(new CalDav({ user: 'a', password: 'b', fetch: taken.fetch }).create('https://caldav.icloud.com/123/calendars/work/', 'ABC-1', 'x'), (e) => e instanceof DavError && e.status === 412)
})

test('CalDAV: Verschieben per MOVE mit ETag, ohne Überschreiben', async () => {
  const { fetch, calls } = account({ 'MOVE https://caldav.icloud.com/123/calendars/home/x1.ics': () => ({ status: 201 }) })
  const dav = new CalDav({ user: 'a', password: 'b', fetch })
  await dav.move({ href: 'https://caldav.icloud.com/123/calendars/home/x1.ics', etag: '"e1"', scheduled: true }, 'https://caldav.icloud.com/123/calendars/work/')
  const move = calls.find((c) => c.method === 'MOVE')
  assert.equal(move?.headers.destination, 'https://caldav.icloud.com/123/calendars/work/x1.ics')
  assert.equal(move?.headers.overwrite, 'F')
  assert.equal(move?.headers['if-match'], '"e1"')
  // Ziel auf einem fremden Host: keine Anfrage
  const before = calls.length
  await assert.rejects(dav.move({ href: 'https://caldav.icloud.com/123/calendars/home/x1.ics', scheduled: false }, 'https://evil.example/c/'), /fremder Host/)
  assert.equal(calls.length, before)
})

test('CalDAV: ohne MOVE geht ein Termin ohne Teilnehmer als Kopie, einer mit Teilnehmern nicht', async () => {
  const routes = {
    'MOVE https://caldav.icloud.com/123/calendars/home/x1.ics': () => ({ status: 405 }),
    'GET https://caldav.icloud.com/123/calendars/home/x1.ics': () => ({ status: 200, body: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', headers: { etag: '"e1"' } }),
    'PUT https://caldav.icloud.com/123/calendars/work/x1.ics': () => ({ status: 201 }),
    'DELETE https://caldav.icloud.com/123/calendars/home/x1.ics': () => ({ status: 204 })
  }
  const plain = account(routes)
  await new CalDav({ user: 'a', password: 'b', fetch: plain.fetch }).move({ href: 'https://caldav.icloud.com/123/calendars/home/x1.ics', etag: '"e1"', scheduled: false }, 'https://caldav.icloud.com/123/calendars/work/')
  assert.deepEqual(
    plain.calls.map((c) => c.method),
    ['MOVE', 'GET', 'PUT', 'DELETE']
  )
  assert.equal(plain.calls[2].body, 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n')
  assert.equal(plain.calls[2].headers['if-none-match'], '*')
  assert.equal(plain.calls[3].headers['if-match'], '"e1"')
  // Mit Teilnehmern verschickte iCloud beim Löschen Absagen: lieber nichts tun
  const invited = account(routes)
  await assert.rejects(
    new CalDav({ user: 'a', password: 'b', fetch: invited.fetch }).move({ href: 'https://caldav.icloud.com/123/calendars/home/x1.ics', scheduled: true }, 'https://caldav.icloud.com/123/calendars/work/'),
    (e) => e instanceof DavError && e.status === 405
  )
  assert.deepEqual(
    invited.calls.map((c) => c.method),
    ['MOVE']
  )
})

test('CalDAV-Kopie: inzwischen geändert oder mit Teilnehmern bricht ab, gescheitertes Löschen nimmt die Kopie zurück', async () => {
  const obj = { href: 'https://caldav.icloud.com/123/calendars/home/x1.ics', etag: '"e1"', scheduled: false }
  const to = 'https://caldav.icloud.com/123/calendars/work/'
  const base = {
    'MOVE https://caldav.icloud.com/123/calendars/home/x1.ics': () => ({ status: 405 }),
    'PUT https://caldav.icloud.com/123/calendars/work/x1.ics': () => ({ status: 201, headers: { etag: '"c1"' } }),
    'DELETE https://caldav.icloud.com/123/calendars/work/x1.ics': () => ({ status: 204 })
  }
  const get = (body: string, etag = '"e1"') => () => ({ status: 200, body, headers: { etag } })
  // Teilnehmer seit dem Laden: nichts kopieren
  const invited = account({ ...base, 'GET https://caldav.icloud.com/123/calendars/home/x1.ics': get('BEGIN:VEVENT\r\nATTEND\r\n EE;CN=Kim:mailto:kim@example.org\r\nEND:VEVENT\r\n') })
  await assert.rejects(new CalDav({ user: 'a', password: 'b', fetch: invited.fetch }).move(obj, to), (e) => e instanceof DavError && e.status === 412)
  assert.deepEqual(invited.calls.map((c) => c.method), ['MOVE', 'GET'])
  // Andere Fassung als gelistet: nichts kopieren
  const changed = account({ ...base, 'GET https://caldav.icloud.com/123/calendars/home/x1.ics': get('BEGIN:VEVENT\r\nEND:VEVENT\r\n', '"e2"') })
  await assert.rejects(new CalDav({ user: 'a', password: 'b', fetch: changed.fetch }).move(obj, to), (e) => e instanceof DavError && e.status === 412)
  assert.deepEqual(changed.calls.map((c) => c.method), ['MOVE', 'GET'])
  // Ohne frische ETag ist die Fassung nicht geprüft: nichts kopieren
  const untagged = account({ ...base, 'GET https://caldav.icloud.com/123/calendars/home/x1.ics': () => ({ status: 200, body: 'BEGIN:VEVENT\r\nEND:VEVENT\r\n' }) })
  await assert.rejects(new CalDav({ user: 'a', password: 'b', fetch: untagged.fetch }).move(obj, to), (e) => e instanceof DavError && e.status === 412)
  assert.deepEqual(untagged.calls.map((c) => c.method), ['MOVE', 'GET'])
  // Original lässt sich nicht löschen: Kopie wieder weg, Fehler kommt an
  const stuck = account({
    ...base,
    'GET https://caldav.icloud.com/123/calendars/home/x1.ics': get('BEGIN:VEVENT\r\nEND:VEVENT\r\n'),
    'DELETE https://caldav.icloud.com/123/calendars/home/x1.ics': () => ({ status: 403 })
  })
  await assert.rejects(new CalDav({ user: 'a', password: 'b', fetch: stuck.fetch }).move(obj, to), (e) => e instanceof DavError && e.status === 403)
  assert.deepEqual(stuck.calls.map((c) => `${c.method} ${c.url.replace('https://caldav.icloud.com/123/calendars/', '')} ${c.headers['if-match'] ?? ''}`.trim()), ['MOVE home/x1.ics "e1"', 'GET home/x1.ics', 'PUT work/x1.ics', 'DELETE home/x1.ics "e1"', 'DELETE work/x1.ics "c1"'])
})

test('Neuer iCloud-Termin: Zeiten in UTC, ganztägig als Datum, liest sich wieder als derselbe Termin', () => {
  const timed = newEventIcs({ subject: 'Zahnarzt; Kontrolle', start: day('2026-12-08T09:00:00Z'), end: day('2026-12-08T09:30:00Z'), isAllDay: false, location: 'Praxis, 1. OG', body: 'Karte\nmitbringen' }, 'U-1', day('2026-12-01T00:00:00Z'))
  assert.match(timed, /\r\nDTSTART:20261208T090000Z\r\n/)
  assert.match(timed, /\r\nUID:U-1\r\n/)
  assert.ok(timed.endsWith('END:VCALENDAR\r\n'))
  assert.doesNotMatch(timed, /ATTENDEE|ORGANIZER/)
  const [e] = eventsInRange(timed, day('2026-12-07T00:00:00Z'), day('2026-12-14T00:00:00Z'), 'cal')
  assert.deepEqual(
    [e.event.subject, e.event.start, e.event.end, e.event.location, e.details.body],
    ['Zahnarzt; Kontrolle', day('2026-12-08T09:00:00Z'), day('2026-12-08T09:30:00Z'), 'Praxis, 1. OG', 'Karte\nmitbringen']
  )
  // Ganztägig: lokale Tage (Dialog liefert lokale Mitternacht), Ende exklusiv
  const allDay = newEventIcs({ subject: 'Urlaub', start: new Date(2026, 11, 21).getTime(), end: new Date(2026, 11, 24).getTime(), isAllDay: true }, 'U-2')
  assert.match(allDay, /DTSTART;VALUE=DATE:20261221/)
  assert.match(allDay, /DTEND;VALUE=DATE:20261224/)
  const [a] = eventsInRange(allDay, day('2026-12-21T00:00:00Z'), day('2026-12-28T00:00:00Z'), 'cal')
  assert.equal(a.event.isAllDay, true)
  assert.equal(a.event.end - a.event.start, 3 * 86_400_000)
})

// ---------- IMAP ----------

test('Ordner: Sonderordner nach SPECIAL-USE, Posteingang heißt inbox, Noselect fällt weg', () => {
  assert.equal(folderKind({ path: 'INBOX', specialUse: undefined }), 'inbox')
  assert.equal(folderKind({ path: 'Sent Messages', specialUse: '\\Sent' }), 'sentitems')
  assert.equal(folderKind({ path: 'Deleted Messages', specialUse: '\\Trash' }), 'deleteditems')
  assert.equal(folderKind({ path: 'Projekte', specialUse: undefined }), undefined)
  const inbox = mapFolder({ path: 'INBOX', name: 'INBOX', flags: new Set(), status: { path: 'INBOX', messages: 10, unseen: 3 } } as never)
  assert.deepEqual(inbox, { id: 'inbox', name: 'Posteingang', kind: 'inbox', unread: 3, total: 10 })
  assert.equal(mapFolder({ path: '[Gmail]', name: '[Gmail]', flags: new Set(['\\Noselect']) } as never), undefined)
})

test('Papierkorb und Archiv: nur vom Server genannt oder unter dem iCloud-Namen, nicht aus einem anderen Namen geraten', () => {
  const f = (path: string, specialUse?: string, specialUseSource?: 'extension' | 'name') => ({ path, specialUse, specialUseSource })
  // Ohne SPECIAL-USE: geratenes „Bin“ zählt nicht, der iCloud-Name schon
  assert.deepEqual([...specialPaths([f('Bin', '\\Trash', 'name'), f('Deleted Messages'), f('Archive', '\\Archive', 'name')])], [['\\Trash', 'Deleted Messages'], ['\\Archive', 'Archive']])
  // Vom Server genannt gewinnt gegen einen gewöhnlichen Ordner mit dem iCloud-Namen
  assert.deepEqual([...specialPaths([f('Papierkorb', '\\Trash', 'extension'), f('Deleted Messages')])], [['\\Trash', 'Papierkorb']])
  assert.deepEqual([...specialPaths([f('Deleted Messages'), f('Papierkorb', '\\Trash', 'extension')])], [['\\Trash', 'Papierkorb']])
  assert.equal(specialPaths([f('Bin', '\\Trash', 'name')]).size, 0)
})

test('Mail-IDs: Ordner mit Doppelpunkt und Leerzeichen kommen heil zurück', () => {
  const id = messageId('Archiv: 2026/Rechnungen', 4711)
  assert.deepEqual(parseMessageId(id), { path: 'Archiv: 2026/Rechnungen', uid: 4711 })
  assert.throws(() => parseMessageId('kaputt'))
})

test('Vorschau: Klartext vor HTML, Base64 abgeschnitten, Quoted-Printable mit Umlauten', () => {
  const structure = {
    type: 'multipart/mixed',
    childNodes: [
      { type: 'multipart/alternative', childNodes: [{ part: '1.1', type: 'text/html', encoding: 'base64', parameters: { charset: 'utf-8' } }, { part: '1.2', type: 'text/plain', encoding: 'quoted-printable', parameters: { charset: 'iso-8859-1' } }] },
      { part: '2', type: 'application/pdf', disposition: 'attachment', dispositionParameters: { filename: 'r.pdf' } }
    ]
  }
  const p = previewPart(structure as never)
  assert.deepEqual(p, { part: '1.2', encoding: 'quoted-printable', charset: 'iso-8859-1', html: false })
  assert.equal(previewText(Buffer.from('Gr=FC=DFe aus =\r\nK=F6ln\r\n\r\nZweite Zeile'), p!), 'Grüße aus Köln Zweite Zeile')
  assert.equal(hasAttachments(structure as never), true)
  const html = Buffer.from('<html><head><style>p{}</style></head><body><p>Hallo&nbsp;Welt</p><p>Mehr Text hier</p></body></html>').toString('base64')
  // Mitten im Base64 abgeschnitten
  assert.equal(previewText(Buffer.from(html.slice(0, 121)), { part: '1', encoding: 'base64', charset: 'utf-8', html: true }).startsWith('Hallo Welt'), true)
  // Mail aus einem Teil: Teil 1
  assert.equal(previewPart({ type: 'text/plain' } as never)?.part, '1')
})

test('Anhänge: per cid: eingebettete Bilder sind inline, andere nicht', () => {
  const list = mapAttachments({
    html: '<img src="cid:logo@x">',
    attachments: [
      { filename: 'logo.png', mimeType: 'image/png', disposition: 'inline', contentId: '<logo@x>', content: new ArrayBuffer(10) },
      { filename: 'foto.jpg', mimeType: 'image/jpeg', disposition: 'inline', contentId: '<foto@x>', content: new ArrayBuffer(20) },
      { filename: 'r.pdf', mimeType: 'application/pdf', disposition: 'attachment', content: new ArrayBuffer(30) }
    ]
  } as never)
  assert.deepEqual(
    list.map((a) => [a.id, a.name, a.isInline, a.size]),
    [
      ['0', 'logo.png', true, 10],
      ['1', 'foto.jpg', false, 20],
      ['2', 'r.pdf', false, 30]
    ]
  )
})

test('Betreff aus der Kopfzeile: unkodiertes UTF-8, kodierte Wörter, gefaltete Zeilen', () => {
  assert.equal(subjectHeader(Buffer.from('Subject: Wochenrückblick 3\r\n\r\n')), 'Wochenrückblick 3')
  assert.equal(subjectHeader(Buffer.from('Subject: =?ISO-8859-1?Q?Gr=FC=DFe_aus_K=F6ln?=\r\n\r\n')), 'Grüße aus Köln')
  assert.equal(subjectHeader(Buffer.from('Subject: Ein langer\r\n Betreff\r\n\r\n')), 'Ein langer Betreff')
  assert.equal(subjectHeader(undefined), undefined)
})
