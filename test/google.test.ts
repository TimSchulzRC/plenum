import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { eventKey, mapCalendar, mapEvent, newEventBody, plainDescription, GoogleCalendarApi, GoogleApiError } from '../src/main/google/calendar.ts'
import { authUrl, GOOGLE_SCOPES, GoogleAuthError, idTokenClaims, parseTokenResponse, pkcePair, refreshAccessToken, signIn } from '../src/main/google/oauth.ts'
import { createHash } from 'node:crypto'

process.env.TZ = 'Europe/Berlin'

const jwt = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`

// ---------- Kalender ----------

test('Kalenderliste: Hauptkalender ist Standard, nur Leser sind schreibgeschützt, nicht angehakte ausgeblendet', () => {
  assert.deepEqual(mapCalendar({ id: 'sam@gmail.com', summary: 'sam@gmail.com', summaryOverride: 'Privat', backgroundColor: '#9fe1e7', primary: true, accessRole: 'owner', selected: true }), {
    id: 'sam@gmail.com',
    name: 'Privat',
    color: '#9FE1E7',
    isDefault: true
  })
  assert.deepEqual(mapCalendar({ id: 'de.german#holiday@group.v.calendar.google.com', summary: 'Feiertage', accessRole: 'reader', selected: true }), {
    id: 'de.german#holiday@group.v.calendar.google.com',
    name: 'Feiertage',
    color: undefined,
    readOnly: true
  })
  assert.equal(mapCalendar({ id: 'x', summary: 'Team', accessRole: 'writer' }).hidden, true)
  assert.equal(mapCalendar({ id: 'x', summary: 'Team', accessRole: 'writer' }).readOnly, undefined)
})

test('Termin mit Zeit: Teilnehmer ohne Organisator, eigene Antwort, Meet-Link, ID mit Kalender', () => {
  const e = mapEvent(
    {
      id: 'abc_20261216T090000Z',
      recurringEventId: 'abc',
      iCalUID: 'abc@google.com',
      summary: 'Planung',
      start: { dateTime: '2026-12-16T10:00:00+01:00' },
      end: { dateTime: '2026-12-16T11:00:00+01:00' },
      organizer: { email: 'kim@example.org', displayName: 'Kim' },
      attendees: [
        { email: 'kim@example.org', organizer: true, responseStatus: 'accepted' },
        { email: 'sam@gmail.com', self: true, responseStatus: 'tentative' },
        { email: 'raum@example.org', resource: true, responseStatus: 'accepted', displayName: 'Raum 1' },
        { email: 'lee@example.org', optional: true, responseStatus: 'needsAction' }
      ],
      hangoutLink: 'https://meet.google.com/abc-defg-hij',
      transparency: 'opaque',
      visibility: 'private'
    },
    'sam@gmail.com'
  )
  assert.ok(e)
  assert.equal(e.event.id, eventKey('sam@gmail.com', 'abc_20261216T090000Z'))
  assert.equal(e.event.start, Date.parse('2026-12-16T09:00:00Z'))
  assert.equal(e.event.end, Date.parse('2026-12-16T10:00:00Z'))
  assert.equal(e.event.isAllDay, false)
  assert.equal(e.event.organizer, 'Kim')
  assert.equal(e.event.myResponse, 'tentative')
  assert.equal(e.event.joinUrl, 'https://meet.google.com/abc-defg-hij')
  assert.equal(e.event.isOnlineMeeting, true)
  assert.equal(e.event.isPrivate, true)
  assert.equal(e.event.showAs, 'busy')
  assert.equal(e.event.calendarId, 'sam@gmail.com')
  assert.deepEqual(
    e.event.attendees?.map((a) => [a.email, a.type, a.response]),
    [
      ['sam@gmail.com', 'required', 'tentative'],
      ['raum@example.org', 'resource', 'accepted'],
      ['lee@example.org', 'optional', 'none']
    ]
  )
  // Verschieben betrifft die ganze Serie
  assert.deepEqual(e.ref, { calendarId: 'sam@gmail.com', eventId: 'abc' })
})

test('Ganztägig: Mitternacht UTC, Ende ausschließlich; Teams-Link aus der Beschreibung geht vor; frei bei transparent', () => {
  const e = mapEvent(
    {
      id: 'x1',
      start: { date: '2026-12-24' },
      end: { date: '2026-12-26' },
      description: 'Einwahl: <a href="https://teams.microsoft.com/l/meetup-join/19%3ameeting_x">https://teams.microsoft.com/l/meetup-join/19%3ameeting_x</a><br>Bis dann',
      hangoutLink: 'https://meet.google.com/zzz',
      transparency: 'transparent',
      organizer: { email: 'sam@gmail.com', self: true }
    },
    'sam@gmail.com'
  )
  assert.ok(e)
  assert.equal(e.event.isAllDay, true)
  assert.equal(e.event.start, Date.UTC(2026, 11, 24))
  assert.equal(e.event.end, Date.UTC(2026, 11, 26))
  assert.equal(e.event.joinUrl, 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_x')
  assert.equal(e.event.showAs, 'free')
  assert.equal(e.event.myResponse, 'organizer')
  assert.equal(e.event.subject, '(Kein Titel)')
  assert.equal(e.details.body, 'Einwahl: https://teams.microsoft.com/l/meetup-join/19%3ameeting_x\nBis dann')
  assert.equal(mapEvent({ id: 'y', start: {} }, 'c'), undefined)
})

test('Beschreibung: HTML wird Klartext, Links mit anderem Text behalten die Adresse', () => {
  assert.equal(plainDescription('<p>Hallo &amp; willkommen</p><p><a href="https://example.org/x">Agenda</a></p>'), 'Hallo & willkommen\nAgenda (https://example.org/x)')
  assert.equal(plainDescription(''), undefined)
})

test('Neuer Termin: Zeit in UTC, ganztägig als lokales Datum mit ausschließlichem Ende', () => {
  const start = Date.parse('2026-12-16T10:00:00+01:00')
  assert.deepEqual(newEventBody({ subject: 'Zahnarzt', start, end: start + 3600_000, isAllDay: false, location: 'Praxis' }), {
    summary: 'Zahnarzt',
    location: 'Praxis',
    start: { dateTime: '2026-12-16T09:00:00.000Z' },
    end: { dateTime: '2026-12-16T10:00:00.000Z' },
    transparency: 'opaque'
  })
  const day = new Date(2026, 11, 24).getTime()
  const body = newEventBody({ subject: 'Urlaub', start: day, end: new Date(2026, 11, 27).getTime(), isAllDay: true })
  assert.deepEqual([body.start, body.end], [{ date: '2026-12-24' }, { date: '2026-12-27' }])
})

test('Calendar API: Seiten der Liste, Bearer-Token, Fehler mit Grund', async () => {
  const calls: { url: string; auth?: string; method?: string; body?: string }[] = []
  const fake: typeof fetch = async (url, init) => {
    const u = String(url)
    calls.push({ url: u, auth: (init?.headers as Record<string, string>).authorization, method: init?.method, body: init?.body as string })
    if (u.includes('/calendarList') && !u.includes('pageToken')) return Response.json({ items: [{ id: 'a', summary: 'A', primary: true, accessRole: 'owner' }], nextPageToken: 'p2' })
    if (u.includes('/calendarList')) return Response.json({ items: [{ id: 'b', summary: 'B', accessRole: 'reader', selected: true }, { id: 'gone', deleted: true }] })
    if (u.includes('/events?')) return Response.json({ items: [{ id: 'e1', summary: 'X', start: { dateTime: '2026-12-16T10:00:00Z' }, end: { dateTime: '2026-12-16T11:00:00Z' } }] })
    if (u.includes('/move')) return Response.json({ error: { status: 'FORBIDDEN', errors: [{ reason: 'forbidden' }] } }, { status: 403 })
    return new Response(null, { status: 404 })
  }
  const api = new GoogleCalendarApi(async () => 'tok', 'https://api.test', fake)
  assert.deepEqual(
    (await api.calendars()).map((c) => c.id),
    ['a', 'b']
  )
  assert.equal(calls[0].auth, 'Bearer tok')
  const evs = await api.events('a@b', Date.parse('2026-12-14T00:00:00Z'), Date.parse('2026-12-21T00:00:00Z'))
  assert.equal(evs[0].event.id, 'a@b|e1')
  const q = new URL(calls[2].url)
  assert.equal(q.pathname, '/calendar/v3/calendars/a%40b/events')
  assert.equal(q.searchParams.get('singleEvents'), 'true')
  assert.equal(q.searchParams.get('timeMin'), '2026-12-14T00:00:00.000Z')
  await assert.rejects(api.move('a', 'e1', 'b'), (e: unknown) => e instanceof GoogleApiError && e.status === 403 && e.reason === 'forbidden')
  assert.equal(new URL(calls[3].url).searchParams.get('destination'), 'b')
})

// ---------- Anmeldung ----------

test('PKCE: Challenge ist SHA-256 des Verifiers, base64url ohne Füllzeichen', () => {
  const { verifier, challenge } = pkcePair()
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(challenge, createHash('sha256').update(verifier).digest('base64url'))
})

test('Anmelde-Adresse: Rechte für Gmail und Kalender, offline, PKCE, Anmeldehinweis', () => {
  const u = new URL(authUrl({ auth: 'https://accounts.test/auth', token: '', revoke: '' }, { clientId: 'cid', clientSecret: 's' }, 'http://127.0.0.1:5000', 'chal', 'st', 'sam@gmail.com'))
  const p = u.searchParams
  assert.equal(p.get('client_id'), 'cid')
  assert.equal(p.get('redirect_uri'), 'http://127.0.0.1:5000')
  assert.equal(p.get('code_challenge'), 'chal')
  assert.equal(p.get('code_challenge_method'), 'S256')
  assert.equal(p.get('access_type'), 'offline')
  assert.equal(p.get('login_hint'), 'sam@gmail.com')
  assert.equal(p.has('client_secret'), false)
  assert.ok(p.get('scope')?.split(' ').includes(GOOGLE_SCOPES.mail))
  assert.ok(p.get('scope')?.split(' ').includes(GOOGLE_SCOPES.calendar))
})

test('Token-Antwort: Adresse und Name aus dem ID-Token, erteilte Rechte, Ablauf', () => {
  const t = parseTokenResponse({ access_token: 'a', refresh_token: 'r', expires_in: 3599, scope: 'openid https://mail.google.com/', id_token: jwt({ email: 'sam@gmail.com', name: 'Sam' }) }, 1000)
  assert.deepEqual(t, { accessToken: 'a', refreshToken: 'r', expiresAt: 1000 + 3599_000, scopes: ['openid', 'https://mail.google.com/'], email: 'sam@gmail.com', name: 'Sam' })
  assert.deepEqual(idTokenClaims('kaputt'), {})
  assert.throws(() => parseTokenResponse({ error: 'invalid_grant' }), GoogleAuthError)
})

test('Erneuern: invalid_grant heißt neu anmelden, 5xx nicht', async () => {
  const endpoints = { auth: '', token: 'https://t.test/token', revoke: '' }
  const client = { clientId: 'c', clientSecret: 's' }
  let body = ''
  const ok: typeof fetch = async (_u, init) => {
    body = String(init?.body)
    return Response.json({ access_token: 'neu', expires_in: 60 })
  }
  assert.equal((await refreshAccessToken(endpoints, client, 'rt', ok)).accessToken, 'neu')
  const sent = new URLSearchParams(body)
  assert.deepEqual([sent.get('grant_type'), sent.get('refresh_token'), sent.get('client_id'), sent.get('client_secret')], ['refresh_token', 'rt', 'c', 's'])
  await assert.rejects(refreshAccessToken(endpoints, client, 'rt', async () => Response.json({ error: 'invalid_grant' }, { status: 400 })), GoogleAuthError)
  await assert.rejects(refreshAccessToken(endpoints, client, 'rt', async () => Response.json({}, { status: 503 })), (e: unknown) => !(e instanceof GoogleAuthError))
})

// Ganzer Ablauf gegen einen Fake-Google: Der „Browser“ folgt der Adresse, der Server leitet mit Code auf
// 127.0.0.1 zurück, die App tauscht den Code mit Verifier und Secret.
async function fakeGoogle(opts: { deny?: boolean } = {}) {
  const exchanged: URLSearchParams[] = []
  const srv = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    if (u.pathname === '/auth') {
      const back = new URL(u.searchParams.get('redirect_uri') ?? '')
      back.searchParams.set('state', u.searchParams.get('state') ?? '')
      if (opts.deny) back.searchParams.set('error', 'access_denied')
      else back.searchParams.set('code', `code-for-${u.searchParams.get('code_challenge')}`)
      res.writeHead(302, { location: back.toString() }).end()
      return
    }
    if (u.pathname === '/token') {
      let raw = ''
      req.on('data', (c) => (raw += c))
      req.on('end', () => {
        const form = new URLSearchParams(raw)
        exchanged.push(form)
        const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')
        if (form.get('code') !== `code-for-${challenge}`) return res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant' }))
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({ access_token: 'at', refresh_token: 'rt', expires_in: 3600, scope: `openid ${GOOGLE_SCOPES.mail}`, id_token: jwt({ email: 'sam@gmail.com', name: 'Sam' }) })
        )
      })
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  return { endpoints: { auth: `${base}/auth`, token: `${base}/token`, revoke: `${base}/revoke` }, exchanged, close: () => srv.close() }
}

const texts = { done: 'fertig', failed: 'nicht fertig' }

test('Anmeldung im Browser: Rückleitung auf 127.0.0.1, Code mit Verifier getauscht', async () => {
  const g = await fakeGoogle()
  let page = ''
  try {
    const run = signIn({
      endpoints: g.endpoints,
      client: { clientId: 'cid', clientSecret: 'sec' },
      texts,
      open: (url) => void fetch(url).then(async (r) => (page = await r.text()))
    })
    const tokens = await run.result
    assert.equal(tokens.refreshToken, 'rt')
    assert.equal(tokens.email, 'sam@gmail.com')
    assert.deepEqual(tokens.scopes, ['openid', GOOGLE_SCOPES.mail])
    const form = g.exchanged[0]
    assert.equal(form.get('grant_type'), 'authorization_code')
    assert.equal(form.get('client_secret'), 'sec')
    assert.match(form.get('redirect_uri') ?? '', /^http:\/\/127\.0\.0\.1:\d+$/)
    await new Promise((r) => setTimeout(r, 50))
    assert.match(page, /fertig/)
  } finally {
    g.close()
  }
})

test('Anmeldung abgelehnt, abgebrochen oder mit falschem state: kein Token', async () => {
  const g = await fakeGoogle({ deny: true })
  try {
    const denied = signIn({ endpoints: g.endpoints, client: { clientId: 'c', clientSecret: 's' }, texts, open: (url) => void fetch(url).catch(() => undefined) })
    await assert.rejects(denied.result, (e: unknown) => e instanceof GoogleAuthError && e.message === 'access_denied')

    let redirect = ''
    const cancelled = signIn({ endpoints: g.endpoints, client: { clientId: 'c', clientSecret: 's' }, texts, open: (url) => (redirect = new URL(url).searchParams.get('redirect_uri') ?? '') })
    await new Promise((r) => setTimeout(r, 20))
    // Fremder Aufruf ohne passenden state ändert nichts
    const wrong = await fetch(`${redirect}/?code=x&state=falsch`)
    assert.equal(wrong.status, 400)
    cancelled.cancel()
    await assert.rejects(cancelled.result, /cancelled/)
    // Nach dem Abbruch nimmt der Rückkanal nichts mehr an
    await assert.rejects(fetch(`${redirect}/?code=x`))

    const slow = signIn({ endpoints: g.endpoints, client: { clientId: 'c', clientSecret: 's' }, texts, open: () => undefined, timeoutMs: 20 })
    await assert.rejects(slow.result, /timeout/)
  } finally {
    g.close()
  }
})
