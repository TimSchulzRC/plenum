import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  authorizeUrl,
  backoffDelay,
  classifyAuthError,
  GRAPH_AUDIENCE,
  INTERACTION_PAUSE,
  otherAccount,
  OUTLOOK_AUDIENCE,
  parseAuthRedirect,
  redactAuthUrl,
  renewDelay,
  SilentAuth,
  type AuthorizeResult,
  type AuthTransport
} from '../src/main/engine/silent-auth.ts'
import { isLoginHost } from '../src/main/engine/hosts.ts'
import { nodeAuthCrypto } from '../src/main/auth-crypto.ts'

// Erfundene Tokens: nur der mittlere Teil zählt
const jwt = (claims: Record<string, unknown>) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`
const HOME = '11111111-2222-3333-4444-555555555555'
const GUEST = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const T0 = 1_800_000_000_000
const REDIRECT = 'https://teams.microsoft.com/v2'

interface Fake extends AuthTransport {
  calls: { authorize: string[]; token: URLSearchParams[]; origins: string[] }
}

// Entra ID im Kleinen: /authorize antwortet nach der Regel in authorizeReply, /token mit einem Token für
// die verlangte Audience, solange tokenReply nichts anderes sagt
function fakeTransport(opts: {
  now: () => number
  authorizeReply?: (url: URL, redirectUri: string) => AuthorizeResult | 'code'
  tokenReply?: (body: URLSearchParams) => { status: number; json: Record<string, unknown> } | undefined
  delay?: number
}): Fake {
  const calls = { authorize: [] as string[], token: [] as URLSearchParams[], origins: [] as string[] }
  return {
    calls,
    async authorize(url, redirectUri) {
      calls.authorize.push(url)
      if (opts.delay) await new Promise((r) => setTimeout(r, opts.delay))
      const u = new URL(url)
      const reply = opts.authorizeReply?.(u, redirectUri) ?? 'code'
      if (reply !== 'code') return reply
      return { location: `${redirectUri}#code=c-${calls.authorize.length}&state=${u.searchParams.get('state')}&client_info=x` }
    },
    async token(_url, body, origin) {
      const p = new URLSearchParams(body)
      calls.token.push(p)
      calls.origins.push(origin)
      const custom = opts.tokenReply?.(p)
      if (custom) return custom
      const aud = p.get('scope')!.split(' ')[0].replace('/.default', '')
      return {
        status: 200,
        json: {
          access_token: jwt({ aud, tid: HOME, exp: Math.floor(opts.now() / 1000) + 3600, scp: 'Mail.ReadWrite Calendars.ReadWrite' }),
          expires_in: 3600,
          refresh_token: `rt-${calls.token.length}`,
          refresh_token_expires_in: 86400
        }
      }
    }
  }
}

test('Stille Anmeldung: Code mit PKCE gegen Token, danach aus dem Speicher', async () => {
  let now = T0
  const tr = fakeTransport({ now: () => now })
  const seen: string[] = []
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, loginHint: () => 'person@example.org', now: () => now, onToken: (t) => seen.push(t.aud) })
  const t = await auth.get(GRAPH_AUDIENCE)
  assert.equal(t?.aud, GRAPH_AUDIENCE)
  assert.equal(t?.tid, HOME)
  assert.equal(t?.exp, T0 + 3600_000)
  const a = new URL(tr.calls.authorize[0])
  assert.equal(a.pathname, `/${HOME}/oauth2/v2.0/authorize`)
  assert.equal(a.searchParams.get('prompt'), 'none')
  assert.equal(a.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(a.searchParams.get('scope'), 'https://graph.microsoft.com/.default openid profile offline_access')
  assert.equal(a.searchParams.get('login_hint'), 'person@example.org')
  const body = tr.calls.token[0]
  assert.equal(body.get('grant_type'), 'authorization_code')
  assert.equal(body.get('code'), 'c-1')
  assert.ok((body.get('code_verifier') ?? '').length >= 43)
  // Single-Page-App: Der Code gilt nur mit dem Origin der Redirect-URI
  assert.equal(tr.calls.origins[0], 'https://teams.microsoft.com')
  assert.deepEqual(seen, [GRAPH_AUDIENCE])

  now += 30 * 60_000
  assert.equal(await auth.get(GRAPH_AUDIENCE), t)
  assert.equal(tr.calls.authorize.length, 1)
  assert.equal(tr.calls.token.length, 1)
})

test('Gleichzeitige Anfragen für dieselbe Audience teilen sich eine Anmeldung', async () => {
  const tr = fakeTransport({ now: () => T0, delay: 5 })
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => T0 })
  const [a, b, c] = await Promise.all([auth.get(GRAPH_AUDIENCE), auth.get(GRAPH_AUDIENCE + '/'), auth.get(GRAPH_AUDIENCE)])
  assert.ok(a)
  assert.equal(a, b)
  assert.equal(a, c)
  assert.equal(tr.calls.authorize.length, 1)
  assert.equal(tr.calls.token.length, 1)
})

test('Weitere Audiences und Erneuerung über den Refresh-Token, ohne neue Anmeldung', async () => {
  let now = T0
  const tr = fakeTransport({ now: () => now })
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => now })
  await auth.get(GRAPH_AUDIENCE)
  const o = await auth.get(OUTLOOK_AUDIENCE)
  assert.equal(o?.aud, OUTLOOK_AUDIENCE)
  assert.equal(tr.calls.authorize.length, 1)
  assert.equal(tr.calls.token[1].get('grant_type'), 'refresh_token')
  assert.equal(tr.calls.token[1].get('refresh_token'), 'rt-1')
  assert.equal(tr.calls.token[1].get('scope'), 'https://outlook.office.com/.default openid profile offline_access')
  // Kurz vor Ablauf (weniger als 5 Minuten Rest) holt get() einen neuen, mit dem neuesten Refresh-Token
  now += 56 * 60_000
  assert.equal(auth.current(GRAPH_AUDIENCE), undefined)
  const g2 = await auth.get(GRAPH_AUDIENCE)
  assert.equal(g2?.exp, now + 3600_000)
  assert.equal(tr.calls.authorize.length, 1)
  assert.equal(tr.calls.token[2].get('refresh_token'), 'rt-2')
})

test('Graph und Outlook zugleich: eine Anmeldung, Outlook über den Refresh-Token', async () => {
  const tr = fakeTransport({ now: () => T0, delay: 5 })
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => T0 })
  const [g, o] = await Promise.all([auth.get(GRAPH_AUDIENCE), auth.get(OUTLOOK_AUDIENCE)])
  assert.equal(g?.aud, GRAPH_AUDIENCE)
  assert.equal(o?.aud, OUTLOOK_AUDIENCE)
  assert.equal(tr.calls.authorize.length, 1)
  assert.deepEqual(tr.calls.token.map((b) => b.get('grant_type')), ['authorization_code', 'refresh_token'])
})

test('Verbrauchter Refresh-Token: noch einmal still anmelden', async () => {
  const tr = fakeTransport({
    now: () => T0,
    tokenReply: (b) => (b.get('grant_type') === 'refresh_token' ? { status: 400, json: { error: 'invalid_grant', error_description: 'AADSTS70043: expired' } } : undefined)
  })
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => T0 })
  await auth.get(GRAPH_AUDIENCE)
  const o = await auth.get(OUTLOOK_AUDIENCE)
  assert.equal(o?.aud, OUTLOOK_AUDIENCE)
  assert.equal(tr.calls.authorize.length, 2)
})

test('Microsoft verlangt eine Eingabe: nichts umgehen, Pause, einmal ins Log', async () => {
  let now = T0
  const lines: string[] = []
  const tr = fakeTransport({
    now: () => now,
    authorizeReply: (u, r) => ({ location: `${r}#error=interaction_required&error_description=AADSTS50076%3A+MFA&state=${u.searchParams.get('state')}` })
  })
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => now, log: (l) => lines.push(l) })
  assert.equal(await auth.get(GRAPH_AUDIENCE), undefined)
  assert.equal(await auth.get(OUTLOOK_AUDIENCE), undefined)
  assert.equal(tr.calls.authorize.length, 1)
  assert.equal(tr.calls.token.length, 0)
  assert.equal(auth.pausedReason, 'AADSTS50076')
  assert.equal(lines.length, 1)
  assert.match(lines[0], /Eingabe \(AADSTS50076\)/)
  // Nach der Pause ein neuer Versuch, derselbe Grund steht nicht noch einmal im Log
  now += INTERACTION_PAUSE + 1
  assert.equal(await auth.get(GRAPH_AUDIENCE), undefined)
  assert.equal(tr.calls.authorize.length, 2)
  assert.equal(lines.length, 1)
})

test('Zusatz-Ressource ohne Freigabe: keine Pause, keine Anmeldung, Refresh-Token bleibt', async () => {
  const EXTRA = '4580fd1d-e5a3-4f56-9ad1-aab0e3bf8f76'
  const failures: string[] = []
  const tr = fakeTransport({
    now: () => T0,
    authorizeReply: (u, r) =>
      u.searchParams.get('scope')!.startsWith(EXTRA) ? { location: `${r}#error=consent_required&error_description=AADSTS65001&state=${u.searchParams.get('state')}` } : 'code',
    tokenReply: (b) => (b.get('scope')!.startsWith(EXTRA) ? { status: 400, json: { error: 'invalid_grant', error_description: 'AADSTS65001: consent' } } : undefined)
  })
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => T0, onFailure: (f) => failures.push(f.kind) })
  await auth.get(GRAPH_AUDIENCE)
  assert.equal(await auth.get(EXTRA, true), undefined)
  assert.deepEqual(failures, [])
  assert.equal(auth.pausedReason, undefined)
  assert.equal(auth.blockedAudience, undefined)
  assert.equal((await auth.get(OUTLOOK_AUDIENCE))?.aud, OUTLOOK_AUDIENCE)
  assert.equal(tr.calls.token.at(-1)?.get('grant_type'), 'refresh_token')
})

test('Zusatz-Ressource will eine Eingabe: das Anmeldefenster bleibt bei den übrigen Tokens', async () => {
  const EXTRA = '4580fd1d-e5a3-4f56-9ad1-aab0e3bf8f76'
  const tr = fakeTransport({
    now: () => T0,
    authorizeReply: (u) => (u.searchParams.get('scope')!.startsWith(EXTRA) ? { page: 200 } : 'code'),
    tokenReply: (b) => (b.get('scope')!.startsWith(EXTRA) ? { status: 400, json: { error: 'invalid_grant', error_description: 'AADSTS65001: consent' } } : undefined)
  })
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => T0 })
  await auth.get(GRAPH_AUDIENCE)
  assert.equal(await auth.get(EXTRA, true), undefined)
  assert.equal(auth.blockedAudience, undefined)
  assert.equal(auth.pausedReason, undefined)
})

test('Eine Seite statt der Weiterleitung zählt als Eingabe, nicht als Fehler im Netz', async () => {
  const tr = fakeTransport({ now: () => T0, authorizeReply: () => ({ page: 200 }) })
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => T0 })
  assert.equal(await auth.get(GRAPH_AUDIENCE), undefined)
  assert.equal(auth.pausedReason, 'Seite 200')
})

test('Redirect-URI, die nicht zum Client passt: die nächste, die passende bleibt', async () => {
  const lines: string[] = []
  const tr = fakeTransport({
    now: () => T0,
    authorizeReply: (_u, r) => (r === 'https://teams.microsoft.com/wrong' ? { page: 200, aadsts: 'AADSTS50011' } : 'code')
  })
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => T0, redirectUris: () => ['https://teams.microsoft.com/wrong', REDIRECT], log: (l) => lines.push(l) })
  assert.ok(await auth.get(GRAPH_AUDIENCE))
  assert.equal(tr.calls.authorize.length, 2)
  assert.equal(tr.calls.token[0].get('redirect_uri'), REDIRECT)
  assert.ok(lines.some((l) => l.includes(REDIRECT)))
})

test('Nur falsche Redirect-URIs: lange Pause, kein Dauerversuch', async () => {
  let now = T0
  const tr = fakeTransport({ now: () => now, authorizeReply: () => ({ page: 200, aadsts: 'AADSTS50011' }) })
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => now, redirectUris: () => ['https://teams.microsoft.com/a', 'https://teams.microsoft.com/b'] })
  assert.equal(await auth.get(GRAPH_AUDIENCE), undefined)
  assert.equal(tr.calls.authorize.length, 2)
  now += 3 * 3600_000
  assert.equal(await auth.get(GRAPH_AUDIENCE), undefined)
  assert.equal(tr.calls.authorize.length, 2)
})

test('Netzfehler: wachsende Pause, danach wieder', async () => {
  let now = T0
  let fail = true
  const tr = fakeTransport({ now: () => now, authorizeReply: () => (fail ? { failed: 'offline' } : 'code') })
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => now })
  assert.equal(await auth.get(GRAPH_AUDIENCE), undefined)
  assert.equal(await auth.get(GRAPH_AUDIENCE), undefined)
  assert.equal(tr.calls.authorize.length, 1)
  now += backoffDelay(1) + 1
  fail = false
  assert.ok(await auth.get(GRAPH_AUDIENCE))
})

test('Antwort mit fremdem state wird nicht eingelöst', async () => {
  const tr = fakeTransport({ now: () => T0, authorizeReply: (_u, r) => ({ location: `${r}#code=x&state=other` }) })
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => T0 })
  assert.equal(await auth.get(GRAPH_AUDIENCE), undefined)
  assert.equal(tr.calls.token.length, 0)
})

test('Hilfsfunktionen: Weiterleitung lesen, Fehler einordnen, Zeiten', () => {
  assert.deepEqual(parseAuthRedirect(`${REDIRECT}#code=abc&state=s1`, REDIRECT, 's1'), { code: 'abc' })
  assert.deepEqual(parseAuthRedirect(`${REDIRECT}/?code=abc&state=s1`, REDIRECT, 's1'), { code: 'abc' })
  assert.deepEqual(parseAuthRedirect(`${REDIRECT}#error=login_required&error_description=AADSTS50058%3A+x&state=s1`, REDIRECT, 's1'), { error: 'login_required', aadsts: 'AADSTS50058' })
  assert.equal(parseAuthRedirect('https://example.org/v2#code=abc&state=s1', REDIRECT, 's1'), undefined)
  assert.equal(classifyAuthError('interaction_required', 'AADSTS53003'), 'interaction')
  assert.equal(classifyAuthError('invalid_request', 'AADSTS50011'), 'config')
  assert.equal(classifyAuthError('invalid_request', 'AADSTS9002327'), 'config')
  assert.equal(classifyAuthError('temporarily_unavailable', undefined), 'transient')
  assert.equal(classifyAuthError(undefined, undefined), 'transient')
  assert.equal(renewDelay(T0 + 60 * 60_000, T0), 50 * 60_000)
  assert.equal(renewDelay(T0 + 5 * 60_000, T0), 30_000)
  assert.equal(backoffDelay(1), 60_000)
  assert.equal(backoffDelay(3), 4 * 60_000)
  assert.equal(backoffDelay(20), 15 * 60_000)
  const url = authorizeUrl({ tenant: HOME, clientId: 'c', redirectUri: REDIRECT, audience: OUTLOOK_AUDIENCE + '/', challenge: 'ch', state: 's', nonce: 'n' })
  assert.equal(new URL(url).searchParams.get('scope'), 'https://outlook.office.com/.default openid profile offline_access')
  assert.equal(new URL(url).searchParams.get('login_hint'), null)
})

test('Adressen mit Codes im Log geschwärzt', () => {
  assert.equal(
    redactAuthUrl(`${REDIRECT}#code=secret&client_info=ci&state=st&session_state=ss`),
    `${REDIRECT}#code=…&client_info=…&state=…&session_state=…`
  )
  assert.equal(
    redactAuthUrl(`https://login.microsoftonline.com/x/oauth2/v2.0/authorize?client_id=c&login_hint=a%40b.de&redirect_uri=r`),
    `https://login.microsoftonline.com/x/oauth2/v2.0/authorize?client_id=c&login_hint=…&redirect_uri=r`
  )
  assert.equal(redactAuthUrl('https://teams.microsoft.com/v2/'), 'https://teams.microsoft.com/v2/')
})

test('Codes und Refresh-Tokens nur an Entra ID', () => {
  assert.ok(isLoginHost('https://login.microsoftonline.com/x/oauth2/v2.0/token'))
  assert.ok(isLoginHost('https://login.microsoft.com/x'))
  assert.ok(!isLoginHost('http://login.microsoftonline.com/x'))
  assert.ok(!isLoginHost('https://login.microsoftonline.com.example.org/x'))
  assert.ok(!isLoginHost('https://graph.microsoft.com/v1.0/me'))
})

test('Anmeldefenster: /authorize mit Eingabe, Code mit PKCE eingelöst, danach wieder still', async () => {
  let now = T0
  const lines: string[] = []
  const tr = fakeTransport({
    now: () => now,
    authorizeReply: (u, r) => ({ location: `${r}#error=interaction_required&error_description=AADSTS50076&state=${u.searchParams.get('state')}` })
  })
  const seen: string[] = []
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => now, log: (l) => lines.push(l), onToken: (t) => seen.push(t.aud) })
  // Still geht es nicht: Pause
  assert.equal(await auth.get(GRAPH_AUDIENCE), undefined)
  assert.equal(auth.pausedReason, 'AADSTS50076')
  const req = auth.interactive(GRAPH_AUDIENCE)
  const u = new URL(req.url)
  assert.equal(u.searchParams.get('prompt'), null)
  assert.equal(u.searchParams.get('redirect_uri'), req.redirectUri)
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256')
  // Fremder state: nichts eingelöst
  assert.equal(await req.complete(`${req.redirectUri}#code=x&state=other`), false)
  // Abgebrochen: kein Code
  assert.equal(await req.complete(`${req.redirectUri}#error=access_denied&state=${u.searchParams.get('state')}`), false)
  assert.equal(tr.calls.token.length, 0)
  assert.equal(await req.complete(`${req.redirectUri}#code=window&state=${u.searchParams.get('state')}`), true)
  const body = tr.calls.token[0]
  assert.equal(body.get('code'), 'window')
  assert.equal(body.get('redirect_uri'), req.redirectUri)
  assert.ok((body.get('code_verifier') ?? '').length >= 43)
  assert.deepEqual(seen, [GRAPH_AUDIENCE])
  // Pause aufgehoben, weitere Audiences über den Refresh-Token ohne /authorize
  assert.equal(auth.pausedReason, undefined)
  assert.ok(await auth.get(OUTLOOK_AUDIENCE))
  assert.equal(tr.calls.authorize.length, 1)
  assert.equal(tr.calls.token.at(-1)?.get('grant_type'), 'refresh_token')
  assert.ok(lines.some((l) => /Anmeldung im Fenster abgeschlossen/.test(l)))
})

test('Anmeldefenster: nimmt die blockierte Audience, ein anderes Konto wird verworfen', async () => {
  let n = 0
  const tr = fakeTransport({
    now: () => T0,
    authorizeReply: (u, r) => (u.searchParams.get('scope')!.startsWith(OUTLOOK_AUDIENCE) && !n++ ? { location: `${r}#error=interaction_required&error_description=AADSTS50076&state=${u.searchParams.get('state')}` } : 'code'),
    tokenReply: (p) => (p.get('code') === 'other' ? { status: 200, json: { access_token: jwt({ aud: OUTLOOK_AUDIENCE, oid: 'someone-else', tid: HOME, exp: Math.floor(T0 / 1000) + 3600 }), expires_in: 3600, refresh_token: 'rt-other' } } : undefined)
  })
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => T0 })
  assert.equal(await auth.get(OUTLOOK_AUDIENCE), undefined)
  assert.equal(auth.blockedAudience, OUTLOOK_AUDIENCE)
  const req = auth.interactive(auth.blockedAudience!, (t) => (/someone-else/.test(Buffer.from(t.token.split('.')[1], 'base64url').toString()) ? 'anderes Konto' : undefined))
  const state = new URL(req.url).searchParams.get('state')
  assert.match(new URL(req.url).searchParams.get('scope')!, /^https:\/\/outlook\.office\.com/)
  // Anderes Konto: verworfen, kein Refresh-Token von ihm, die Pause bleibt
  assert.equal(await req.complete(`${req.redirectUri}#code=other&state=${state}`), false)
  assert.equal(auth.current(OUTLOOK_AUDIENCE), undefined)
  assert.equal(auth.blockedAudience, OUTLOOK_AUDIENCE)
  assert.equal(await auth.get(GRAPH_AUDIENCE), undefined)
  // Dasselbe Konto: angenommen
  assert.equal(await req.complete(`${req.redirectUri}#code=ok&state=${state}`), true)
  assert.equal(auth.blockedAudience, undefined)
  assert.ok(auth.current(OUTLOOK_AUDIENCE))
})

test('Anmeldefenster: andere Person oder anderer Mandant als die Sitzung', () => {
  const tok = (oid: string | undefined, tid: string) => ({ token: jwt({ oid, tid }), aud: 'x', tid, exp: T0 })
  // Neues Konto oder noch kein Token des Chat-Dienstes: nichts zu vergleichen
  assert.equal(otherAccount(tok('a', HOME), {}), false)
  assert.equal(otherAccount(tok('a', HOME), { oid: 'a', tid: HOME }), false)
  assert.equal(otherAccount(tok('b', HOME), { oid: 'a', tid: HOME }), true)
  assert.equal(otherAccount(tok(undefined, HOME), { oid: 'a', tid: HOME }), true)
  assert.equal(otherAccount(tok('b', GUEST), { oid: 'a', tid: HOME }), true)
})

test('Anmeldefenster: ein stiller Versuch, der noch läuft, verwirft die Anmeldung danach nicht', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const tr = fakeTransport({ now: () => T0, authorizeReply: (u, r) => ({ location: `${r}#error=login_required&error_description=AADSTS50058&state=${u.searchParams.get('state')}` }) })
  const slow: AuthTransport = { ...tr, authorize: async (url, redirectUri) => (await gate, tr.authorize(url, redirectUri)) }
  const auth = new SilentAuth(slow, { crypto: nodeAuthCrypto, tenant: HOME, now: () => T0 })
  const req = auth.interactive(GRAPH_AUDIENCE)
  const silent = auth.get(OUTLOOK_AUDIENCE)
  const done = req.complete(`${req.redirectUri}#code=window&state=${new URL(req.url).searchParams.get('state')}`)
  release()
  assert.equal(await silent, undefined)
  assert.equal(await done, true)
  // Nach der Anmeldung: keine Pause, Outlook über den Refresh-Token
  assert.equal(auth.pausedReason, undefined)
  assert.ok(await auth.get(OUTLOOK_AUDIENCE))
})

test('Nach clear(): weder eingereihte Anfragen noch der Code aus dem Anmeldefenster', async () => {
  const tr = fakeTransport({ now: () => T0, delay: 5 })
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => T0 })
  const first = auth.get(GRAPH_AUDIENCE)
  await new Promise((r) => setImmediate(r))
  assert.equal(tr.calls.authorize.length, 1)
  const queued = auth.get(OUTLOOK_AUDIENCE)
  const req = auth.interactive(GRAPH_AUDIENCE)
  auth.clear()
  await first
  assert.equal(await queued, undefined)
  assert.equal(tr.calls.authorize.length, 1)
  // Auch der Code aus dem Anmeldefenster wird nicht mehr eingelöst
  const tokenCalls = tr.calls.token.length
  assert.equal(await req.complete(`${req.redirectUri}#code=late&state=${new URL(req.url).searchParams.get('state')}`), false)
  assert.equal(tr.calls.token.length, tokenCalls)
})

test('clear() während des Austauschs im Anmeldefenster: kein Refresh-Token bleibt', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const tr = fakeTransport({ now: () => T0 })
  const slow: AuthTransport = { ...tr, token: async (url, body, origin) => (new URLSearchParams(body).get('code') === 'window' && (await gate), tr.token(url, body, origin)) }
  const auth = new SilentAuth(slow, { crypto: nodeAuthCrypto, tenant: HOME, now: () => T0 })
  // Schon ein Refresh-Token da: clear() verwirft ihn, der Austausch darf ihn nicht zurückholen
  assert.ok(await auth.get(GRAPH_AUDIENCE))
  const req = auth.interactive(GRAPH_AUDIENCE)
  const done = req.complete(`${req.redirectUri}#code=window&state=${new URL(req.url).searchParams.get('state')}`)
  await new Promise((r) => setImmediate(r))
  auth.clear()
  release()
  assert.equal(await done, false)
  // Wieder aufgenommen: kein Refresh-Token aus dem verworfenen Austausch, sondern eine neue stille Anmeldung
  auth.keep([])
  assert.ok(await auth.get(OUTLOOK_AUDIENCE))
  assert.equal(tr.calls.token.at(-1)?.get('grant_type'), 'authorization_code')
  auth.clear()
})

test('Neu verbinden und Erneuern: Pause weg, Tokens im Speicher verworfen', async () => {
  let now = T0
  let deny = true
  const tr = fakeTransport({
    now: () => now,
    authorizeReply: (u, r) => (deny ? { location: `${r}#error=interaction_required&error_description=AADSTS50058&state=${u.searchParams.get('state')}` } : 'code')
  })
  const auth = new SilentAuth(tr, { crypto: nodeAuthCrypto, tenant: HOME, now: () => now })
  assert.equal(await auth.get(GRAPH_AUDIENCE), undefined)
  deny = false
  // Noch in der Pause
  assert.equal(await auth.get(GRAPH_AUDIENCE), undefined)
  auth.retry()
  const first = await auth.get(GRAPH_AUDIENCE)
  assert.ok(first)
  // renew: derselbe Aufruf holt einen neuen Token statt des gespeicherten
  auth.renew()
  now += 1000
  const second = await auth.get(GRAPH_AUDIENCE)
  assert.ok(second)
  assert.notEqual(second, first)
  auth.clear()
})

test('Eingabe und Ablehnung melden sich (Anmeldung nötig), Netzfehler nicht', async () => {
  const failures: string[] = []
  const interaction = new SilentAuth(
    fakeTransport({ now: () => T0, authorizeReply: (u, r) => ({ location: `${r}#error=interaction_required&error_description=AADSTS50076&state=${u.searchParams.get('state')}` }) }),
    { crypto: nodeAuthCrypto, tenant: GUEST, now: () => T0, onFailure: (f) => failures.push(`${f.kind} ${f.reason}`) }
  )
  await interaction.get(GRAPH_AUDIENCE)
  assert.deepEqual(failures, ['interaction AADSTS50076'])
  const offline = new SilentAuth(fakeTransport({ now: () => T0, authorizeReply: () => ({ failed: 'Zeitüberschreitung' }) }), { crypto: nodeAuthCrypto, tenant: GUEST, now: () => T0, onFailure: (f) => failures.push(f.kind) })
  await offline.get(GRAPH_AUDIENCE)
  assert.equal(failures.length, 1)
})
