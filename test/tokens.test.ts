import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TokenStore } from '../src/main/engine/tokens.ts'

// Erfundene Tokens: nur der mittlere Teil zählt, die Signatur prüft die App nicht
const jwt = (claims: Record<string, unknown>) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`
const HOME = '11111111-2222-3333-4444-555555555555'
const GUEST = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const CHATSVCAGG = 'https://chatsvcagg.teams.microsoft.com'
const SPACES = 'https://api.spaces.skype.com'

function add(t: TokenStore, claims: { aud: string; tid: string; oid?: string; idp?: string }, exp: number): string {
  const token = jwt({ ...claims, exp })
  t.addOwn({ token, aud: claims.aud, tid: claims.tid, exp: exp * 1000 })
  return token
}

test('Identität: aus dem eigenen Token des Chat-Dienstes, nicht aus Spaces-Tokens', () => {
  const t = new TokenStore()
  // Spaces-Token setzt keine Identität
  add(t, { aud: SPACES, oid: 'me-home', tid: HOME }, 5000)
  assert.deepEqual(t.me, {})
  assert.equal(t.meSource, 'vorläufig')
  add(t, { aud: CHATSVCAGG, oid: 'me-home', tid: HOME }, 2000)
  assert.equal(t.me.tid, HOME)
  assert.equal(t.me.oid, 'me-home')
  assert.equal(t.meSource, 'own')
  // Ein Token des Chat-Dienstes aus einem Gastmandanten (mit idp) ändert sie beim Hauptkonto nicht
  add(t, { aud: CHATSVCAGG, oid: 'me-guest', tid: GUEST, idp: `https://sts.windows.net/${HOME}/` }, 9000)
  assert.equal(t.me.tid, HOME)
  assert.equal(t.me.idp, undefined)
})

test('Eigene Anfragen nehmen das Token des eigenen Mandanten, auch wenn ein fremdes länger gilt', () => {
  const t = new TokenStore()
  add(t, { aud: CHATSVCAGG, oid: 'me-home', tid: HOME }, 2000)
  const home = add(t, { aud: SPACES, oid: 'me-home', tid: HOME }, 5000)
  add(t, { aud: SPACES, oid: 'me-guest', tid: GUEST, idp: `https://sts.windows.net/${HOME}/` }, 9000)
  assert.equal(t.findBearer('api.spaces.skype.com'), home)
  assert.equal(t.bearerFor([SPACES]), home)
  // Ohne Adresse aus authz nur der Bearer der Audience
  assert.equal(t.headersFor('mt').authorization, `Bearer ${home}`)
  // Nur ein Mail- oder Graph-Token eines fremden Mandanten: keins (sonst ginge Mail an ein fremdes Postfach)
  add(t, { aud: 'https://outlook.office.com/', oid: 'me-guest', tid: GUEST }, 7000)
  assert.equal(t.bearerFor(['https://outlook.office.com/']), undefined)
  add(t, { aud: 'https://graph.microsoft.com', oid: 'me-guest', tid: GUEST }, 7000)
  assert.equal(t.graphBearer(), undefined)
  assert.equal(t.headersFor('graph').authorization, undefined)
  // clearOwn verwirft alles
  t.clearOwn()
  assert.equal(t.findBearer('api.spaces.skype.com'), undefined)
  assert.deepEqual(t.me, {})
})

test('Graph-Token: Audience als Adresse oder als App-ID, der länger gültige gewinnt', () => {
  const t = new TokenStore()
  add(t, { aud: CHATSVCAGG, oid: 'me-home', tid: HOME }, 2000)
  const byUrl = add(t, { aud: 'https://graph.microsoft.com', tid: HOME }, 4000)
  assert.equal(t.graphBearer(), byUrl)
  assert.equal(t.bearerExpiry(byUrl), 4_000_000)
  const byId = add(t, { aud: '00000003-0000-0000-c000-000000000000', tid: HOME }, 6000)
  assert.equal(t.graphBearer(), byId)
  // Outlook: nur die Audience des Mail-Tokens zählt
  const outlook = add(t, { aud: 'https://outlook.office.com', tid: HOME }, 4000)
  assert.equal(t.bearerFor(['https://outlook.office.com/', 'https://outlook.office.com']), outlook)
})

test('Identität der Sitzung für das Anmeldefenster: me, sonst ein anderer eigener Token', () => {
  const t = new TokenStore()
  assert.deepEqual(t.identity(), {})
  add(t, { aud: SPACES, oid: 'me-home', tid: HOME }, 5000)
  assert.equal(t.identity().oid, 'me-home')
  assert.equal(t.identity().tid, HOME)
  add(t, { aud: CHATSVCAGG, oid: 'me-home', tid: HOME }, 2000)
  assert.equal(t.identity(), t.me)
})
