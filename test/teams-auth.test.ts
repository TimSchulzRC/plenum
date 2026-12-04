import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AUTHZ_URL, authzHeaders, ownHeaders, ownTeamsEnabled, parseAuthz, TeamsAuthz, type AuthzResult } from '../src/main/engine/teams-auth.ts'
import { TokenStore } from '../src/main/engine/tokens.ts'

// Erfundene Tokens: nur der mittlere Teil zählt, die Signatur prüft die App nicht
const jwt = (claims: Record<string, unknown>) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`
const HOME = '11111111-2222-3333-4444-555555555555'
const GUEST = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const HOUR = 3600_000
const later = (ms: number) => Math.floor((Date.now() + ms) / 1000)

const AUTHZ = {
  tokens: { skypeToken: 'skype-own', expiresIn: 86399, tokenType: 'SkypeToken' },
  region: 'emea',
  partition: 'emea02',
  regionGtms: {
    ams: 'https://eu-api.asm.skype.com',
    amsV2: 'https://eu-prod.asyncgw.teams.microsoft.com',
    chatService: 'https://emea.ng.msg.teams.microsoft.com',
    chatServiceAfd: 'https://teams.microsoft.com/api/chatsvc/emea',
    middleTier: 'https://teams.microsoft.com/api/mt/emea',
    chatSvcAggAfd: 'https://teams.microsoft.com/api/csa/emea',
    unifiedPresence: 'https://presence.teams.microsoft.com',
    elsewhere: 'https://example.org/api/csa/emea'
  }
}

test('authz-Antwort: Skype-Token mit Ablauf und Adressen je Familie', () => {
  const r = parseAuthz(AUTHZ, 1000)
  assert.ok(r)
  assert.equal(r.skypeToken, 'skype-own')
  assert.equal(r.exp, 1000 + 86399_000)
  assert.equal(r.region, 'emea')
  assert.deepEqual(r.bases, {
    chatsvc: 'https://teams.microsoft.com/api/chatsvc/emea',
    csa: 'https://teams.microsoft.com/api/csa/emea',
    mt: 'https://teams.microsoft.com/api/mt/emea',
    presence: 'https://presence.teams.microsoft.com',
    ams: 'https://eu-prod.asyncgw.teams.microsoft.com'
  })
})

test('authz-Antwort: Ablauf aus dem Token, CSA aus der Region, wenn der Schlüssel fehlt', () => {
  const skypeToken = jwt({ skypeid: 'orgid:me', exp: 5000 })
  const r = parseAuthz({ tokens: { skypeToken, expiresIn: 60 }, region: 'emea', regionGtms: { chatServiceAfd: 'https://teams.microsoft.com/api/chatsvc/emea' } }, 0)
  assert.equal(r?.exp, 5000_000)
  assert.equal(r?.bases.csa, 'https://teams.microsoft.com/api/csa/emea')
  // Eine Region, die keine ist, baut keine Adresse
  assert.equal(parseAuthz({ tokens: { skypeToken }, region: '../x' }, 0)?.bases.csa, undefined)
})

test('authz-Header: erste Anmeldung oder Erneuerung, Bearer für Spaces', () => {
  const first = authzHeaders('b', false)
  assert.equal(first.authorization, 'Bearer b')
  assert.equal(first['ms-teams-authz-type'], 'ExplicitLogin')
  assert.equal(authzHeaders('b', true)['ms-teams-authz-type'], 'TokenRefresh')
  assert.equal(authzHeaders('b', true, '1415/9')['x-ms-client-version'], '1415/9')
})

test('authz-Antwort: unbekannter Schlüssel zählt, fremde Hosts nicht, ohne Skype-Token nichts', () => {
  const r = parseAuthz({ tokens: { skypeToken: 's' }, regionGtms: { someNewKey: 'https://teams.microsoft.com/api/csa/emea/', other: 'https://example.org/api/chatsvc/emea' } }, 0)
  assert.ok(r)
  assert.equal(r.bases.csa, 'https://teams.microsoft.com/api/csa/emea')
  assert.equal(r.bases.chatsvc, undefined)
  // Ohne expiresIn: eine Stunde
  assert.equal(r.exp, HOUR)
  assert.equal(parseAuthz({ regionGtms: AUTHZ.regionGtms }, 0), undefined)
  assert.equal(parseAuthz('nope', 0), undefined)
  // Nur der Host der Region: als Origin, wie classify ihn aus Anfragen der Web-App liest
  assert.equal(parseAuthz({ tokens: { skypeToken: 's' }, regionGtms: { chatService: 'https://emea.ng.msg.teams.microsoft.com' } }, 0)?.bases.chatsvc, 'https://emea.ng.msg.teams.microsoft.com')
})

test('Header ohne Vorlage der Web-App: nur mit allen nötigen Werten', () => {
  assert.equal(ownHeaders('chatsvc', { skype: 's' })?.authentication, 'skypetoken=s')
  assert.equal(ownHeaders('chatsvc', {}), undefined)
  assert.equal(ownHeaders('chatsvc', { skype: 's' })?.behavioroverride, 'redirectAs404')
  // CSA nur mit Bearer, ohne Skype-Token (wie die Web-App)
  const csa = ownHeaders('csa', { skype: 's', bearer: 'b' })
  assert.equal(csa?.authorization, 'Bearer b')
  assert.equal(csa?.['x-skypetoken'], undefined)
  assert.equal(ownHeaders('csa', {}), undefined)
  // Middle Tier mit Bearer und Skype-Token
  assert.equal(ownHeaders('mt', { skype: 's' }), undefined)
  assert.equal(ownHeaders('mt', { skype: 's', bearer: 'b' })?.['x-skypetoken'], 's')
  assert.equal(ownHeaders('mt', { skype: 's', bearer: 'b', clientVersion: '1415/9' })?.['x-ms-client-version'], '1415/9')
  assert.equal(ownHeaders('ams', { skype: 's' })?.authorization, 'skype_token s')
  assert.equal(ownHeaders('graph', { bearer: 'b' }), undefined)
})

// TokenStore mit eigenen Werten des Heimatmandanten
function ownStore(): TokenStore {
  const t = new TokenStore()
  t.addOwn({ token: jwt({ aud: 'https://chatsvcagg.teams.microsoft.com', oid: 'me-home', tid: HOME, exp: later(HOUR) }), aud: 'https://chatsvcagg.teams.microsoft.com', tid: HOME, exp: Date.now() + HOUR })
  t.addOwn({ token: jwt({ aud: 'https://api.spaces.skype.com', oid: 'me-home', tid: HOME, exp: later(HOUR) }), aud: 'https://api.spaces.skype.com', tid: HOME, exp: Date.now() + HOUR })
  return t
}

test('Startbedingung: Chat-Dienst und CSA mit eigenen Werten, ohne die Web-App', () => {
  const t = ownStore()
  let changes = 0
  t.onOwn = () => changes++
  // Tokens allein reichen nicht, Adressen und Skype-Token fehlen
  assert.equal(t.canSync(), false)
  assert.equal(t.me.oid, 'me-home')
  assert.equal(t.meSource, 'own')
  t.setOwnAuthz({ skypeToken: 'skype-own', exp: Date.now() + 24 * HOUR, tid: HOME, bases: parseAuthz(AUTHZ, Date.now())!.bases })
  assert.equal(changes, 1)
  assert.equal(t.canSync(), true)
  assert.equal(t.source('chatsvc'), 'own')
  assert.equal(t.base('csa'), 'https://teams.microsoft.com/api/csa/emea')
  assert.equal(t.headersFor('chatsvc').authentication, 'skypetoken=skype-own')
  assert.match(t.headersFor('csa').authorization, /^Bearer /)
  assert.equal(t.headersFor('mt')['x-skypetoken'], 'skype-own')
  assert.ok(t.has('mt'))
  // Abgelaufener Skype-Token: nicht mehr
  t.setOwnAuthz({ skypeToken: 'old', exp: Date.now() - 1, tid: HOME, bases: parseAuthz(AUTHZ, Date.now())!.bases })
  assert.equal(t.canSync(), false)
})

test('Ohne Token des Chat-Dienstes der Web-App: eigene Werte statt ihrer Vorlagen, danach ihre', () => {
  const t = ownStore()
  t.setOwnAuthz({ skypeToken: 'skype-own', exp: Date.now() + 24 * HOUR, tid: HOME, bases: parseAuthz(AUTHZ, Date.now())!.bases })
  // Die Web-App läuft schon, aber ihr Mandant steht noch nicht fest (Vorlage könnte aus einem Gastmandanten sein)
  const webSkype = jwt({ skypeid: 'orgid:me-guest', exp: later(48 * HOUR) })
  t.capture('https://teams.microsoft.com/api/chatsvc/amer/v1/users/ME/conversations', 'GET', { authentication: `skypetoken=${webSkype}` })
  assert.equal(t.source('chatsvc'), 'own')
  assert.equal(t.base('chatsvc'), 'https://teams.microsoft.com/api/chatsvc/emea')
  // Ihr Skype-Token gilt länger, aber ihr Mandant ist offen: der eigene
  assert.equal(t.skype(), 'skype-own')
  // Spaces-Token eines Gastmandanten ändert die Identität nicht
  t.capture('https://teams.microsoft.com/api/mt/amer/beta/users/x', 'GET', { authorization: `Bearer ${jwt({ aud: 'https://api.spaces.skype.com', oid: 'me-guest', tid: GUEST, idp: `https://sts.windows.net/${HOME}/`, exp: later(2 * HOUR) })}` })
  assert.equal(t.me.tid, HOME)
  // Der Chat-Dienst der Web-App bestätigt den Heimatmandanten: jetzt ihre Vorlage
  t.capture('https://teams.microsoft.com/api/csa/emea/api/v3/teams/users/me', 'GET', { authorization: `Bearer ${jwt({ aud: 'https://chatsvcagg.teams.microsoft.com', oid: 'me-home', tid: HOME, exp: later(HOUR) })}` })
  assert.equal(t.meSource, 'web')
  assert.equal(t.source('chatsvc'), 'web')
  assert.equal(t.base('chatsvc'), 'https://teams.microsoft.com/api/chatsvc/amer')
  // Skype-Token: der länger gültige
  assert.equal(t.skype(), webSkype)
  assert.equal(t.headersFor('chatsvc').authentication, `skypetoken=${webSkype}`)
})

test('Web-App als Gast in einem fremden Mandanten: keine eigenen Werte, Identität bleibt beim Gast', () => {
  const t = ownStore()
  t.setOwnAuthz({ skypeToken: 'skype-own', exp: Date.now() + 24 * HOUR, tid: HOME, bases: parseAuthz(AUTHZ, Date.now())!.bases })
  t.capture('https://teams.microsoft.com/api/csa/amer/api/v3/teams/users/me', 'GET', { authorization: `Bearer ${jwt({ aud: 'https://chatsvcagg.teams.microsoft.com', oid: 'me-guest', tid: GUEST, idp: `https://sts.windows.net/${HOME}/`, exp: later(HOUR) })}` })
  assert.equal(t.me.tid, GUEST)
  assert.ok(t.me.idp)
  // Eigene Werte gehören zum Heimatmandanten, nicht zur Sitzung
  assert.equal(t.skype(), undefined)
  assert.equal(t.ownHas('chatsvc'), false)
  assert.equal(t.source('csa'), 'web')
  // Neuladen in den Heimatmandanten: wieder der eigene Token
  t.reset()
  assert.equal(t.me.tid, HOME)
  assert.equal(t.meSource, 'own')
  assert.equal(t.canSync(), true)
})

test('Eigener Token des Chat-Dienstes aus einem Gastmandanten setzt keine Identität', () => {
  const t = new TokenStore()
  t.addOwn({ token: jwt({ aud: 'https://chatsvcagg.teams.microsoft.com', oid: 'me-guest', tid: GUEST, idp: `https://sts.windows.net/${HOME}/` }), aud: 'https://chatsvcagg.teams.microsoft.com', tid: GUEST, exp: Date.now() + HOUR })
  assert.deepEqual(t.me, {})
  // Anderer Heimatmandant: alles Eigene weg
  const s = ownStore()
  s.clearOwn()
  assert.deepEqual(s.me, {})
  assert.equal(s.own.size, 0)
})

function authzWith(replies: { status: number; json?: unknown }[], bearer: string | null = 'b') {
  let now = 0
  const results: AuthzResult[] = []
  const logs: string[] = []
  const posts: string[] = []
  const a = new TeamsAuthz({
    bearer: async () => bearer ?? undefined,
    post: async (url, h) => {
      posts.push(`${url} ${h.authorization} ${h['ms-teams-authz-type']}`)
      const r = replies.shift() ?? { status: 500 }
      return { status: r.status, json: r.json }
    },
    onResult: (r) => results.push(r),
    log: (l) => logs.push(l),
    now: () => now
  })
  return { a, results, logs, posts, setNow: (n: number) => (now = n) }
}

test('authz: Skype-Token holen, gleichzeitige Anfragen teilen sich eine', async () => {
  const { a, results, posts } = authzWith([{ status: 200, json: AUTHZ }])
  const [x, y] = await Promise.all([a.fetch(), a.fetch()])
  assert.equal(x, y)
  assert.equal(posts.length, 1)
  assert.equal(posts[0], `${AUTHZ_URL} Bearer b ExplicitLogin`)
  // Erneuerung
  await a.fetch()
  assert.match(posts[1], /TokenRefresh$/)
  assert.equal(results.length, 1)
  assert.equal(a.current?.skypeToken, 'skype-own')
})

test('authz: Fehler einmal ins Log, ohne Spaces-Token kein Aufruf', async () => {
  const { a, logs } = authzWith([{ status: 403 }, { status: 403 }, { status: 200, json: { nothing: true } }])
  assert.equal(await a.fetch(), undefined)
  assert.equal(await a.fetch(), undefined)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /HTTP 403/)
  assert.equal(await a.fetch(), undefined)
  assert.match(logs[1], /ohne Skype-Token/)
  const none = authzWith([], null)
  assert.equal(await none.a.fetch(), undefined)
  assert.equal(none.posts.length, 0)
})

test('Teams-Teil per Umgebungsvariable abschaltbar', () => {
  assert.equal(ownTeamsEnabled({}), true)
  assert.equal(ownTeamsEnabled({ PLENUM_OWN_TEAMS: '0' }), false)
  assert.equal(ownTeamsEnabled({ PLENUM_OWN_TEAMS: '1' }), true)
})

test('Gastmandant ohne Web-App: Identität nur aus seinem Mandanten, nie die des Hauptkontos', () => {
  const t = new TokenStore()
  t.ownTenant = GUEST
  const guestClaims = { oid: 'me-guest', tid: GUEST, idp: `https://sts.windows.net/${HOME}/`, exp: later(HOUR) }
  // Token des Heimatmandanten (etwa aus einer falsch gestarteten Web-App) zählt weder als eigener noch als Identität
  t.addOwn({ token: jwt({ aud: 'https://chatsvcagg.teams.microsoft.com', oid: 'me-home', tid: HOME, exp: later(HOUR) }), aud: 'https://chatsvcagg.teams.microsoft.com', tid: HOME, exp: Date.now() + HOUR })
  assert.equal(t.own.size, 0)
  assert.deepEqual(t.me, {})
  // Eigener Token im Gastmandanten: Identität des Gasts, trotz idp
  t.addOwn({ token: jwt({ aud: 'https://chatsvcagg.teams.microsoft.com', ...guestClaims }), aud: 'https://chatsvcagg.teams.microsoft.com', tid: GUEST, exp: Date.now() + HOUR })
  t.addOwn({ token: jwt({ aud: 'https://api.spaces.skype.com', ...guestClaims }), aud: 'https://api.spaces.skype.com', tid: GUEST, exp: Date.now() + HOUR })
  assert.equal(t.me.oid, 'me-guest')
  assert.equal(t.me.tid, GUEST)
  assert.equal(t.meSource, 'own')
  t.setOwnAuthz({ skypeToken: 'skype-guest', exp: Date.now() + 24 * HOUR, tid: GUEST, bases: parseAuthz(AUTHZ, Date.now())!.bases })
  assert.equal(t.canSync(), true)
  assert.equal(t.source('csa'), 'own')
  assert.equal(t.headersFor('chatsvc').authentication, 'skypetoken=skype-guest')
  // Eine Web-App im Heimatmandanten ändert die Identität nicht, ihre Tokens gehen nicht an den Gastmandanten
  t.capture('https://teams.microsoft.com/api/csa/emea/api/v3/teams/users/me', 'GET', { authorization: `Bearer ${jwt({ aud: 'https://chatsvcagg.teams.microsoft.com', oid: 'me-home', tid: HOME, exp: later(2 * HOUR) })}` })
  assert.equal(t.me.oid, 'me-guest')
  assert.equal(t.meSource, 'own')
  assert.equal(t.source('csa'), 'own')
  assert.doesNotMatch(t.headersFor('csa').authorization, new RegExp(jwt({ aud: 'https://chatsvcagg.teams.microsoft.com', oid: 'me-home', tid: HOME, exp: later(2 * HOUR) }).split('.')[1]))
  // Web-App des Gastmandanten (Anruf): ihr Token zählt, Identität bleibt der Gast
  t.capture('https://teams.microsoft.com/api/csa/emea/api/v3/teams/users/me', 'GET', { authorization: `Bearer ${jwt({ aud: 'https://chatsvcagg.teams.microsoft.com', ...guestClaims })}` })
  assert.equal(t.meSource, 'web')
  assert.equal(t.me.oid, 'me-guest')
  // Web-App beendet: wieder die eigenen Werte
  t.reset()
  assert.equal(t.meSource, 'own')
  assert.equal(t.me.oid, 'me-guest')
  assert.equal(t.canSync(), true)
})

test('authz: Ablehnung (401/403) meldet sich für den Rückfall, Netzfehler nicht', async () => {
  const denied: number[] = []
  const a = new TeamsAuthz({ bearer: async () => 'b', post: async () => ({ status: 403, json: undefined }), onResult: () => undefined, onDenied: (s) => denied.push(s) })
  await a.fetch()
  assert.deepEqual(denied, [403])
  const b = new TeamsAuthz({ bearer: async () => 'b', post: async () => ({ status: 503, json: undefined }), onResult: () => undefined, onDenied: (s) => denied.push(s) })
  await b.fetch()
  assert.deepEqual(denied, [403])
})
