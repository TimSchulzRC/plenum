import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseXml, find, findAll, textOf } from '../src/main/icloud/xml.ts'
import { eventsInRange } from '../src/main/icloud/ics.ts'
import { AuthError, CalDav, davColor, parseCalendars, type Fetch } from '../src/main/icloud/caldav.ts'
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
  const calls: { url: string; method: string; auth?: string }[] = []
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, method: init.method, auth: init.headers.authorization })
    const r = routes[`${init.method} ${url}`]
    if (!r) return new Response('nope', { status: 404 })
    const out = r(init)
    return new Response(out.body ?? '', { status: out.status, headers: out.headers })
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
