import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AuthClient, AuthError, normalizeServerUrl, siteUrlFor } from '../apps/mobile/src/logic/auth-client.ts'

const server = { url: 'https://demo-123.convex.cloud', siteUrl: 'https://demo-123.convex.site' }

function fake(responses: Record<string, { status?: number; body?: unknown; headers?: Record<string, string> }>) {
  const calls: { url: string; init?: RequestInit }[] = []
  const fetchFn = async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    const path = url.replace(`${server.siteUrl}/api/auth`, '')
    const r = responses[path]
    if (!r) throw new Error('offline')
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status ?? 200, headers: r.headers })
  }
  return { calls, fetchFn }
}

test('Code anfordern und einlösen: Token aus der Antwort, Origin bei jedem Aufruf', async () => {
  const f = fake({
    '/email-otp/send-verification-otp': { body: { success: true } },
    '/sign-in/email-otp': { body: { token: 'session-1', user: { id: 'u1', email: 'erika@example.com' } } },
    '/convex/token': { body: { token: 'jwt-1' } }
  })
  const auth = new AuthClient(server, f.fetchFn)
  await auth.requestCode('erika@example.com')
  assert.deepEqual(await auth.verifyCode('erika@example.com', '123456'), { token: 'session-1', userId: 'u1', email: 'erika@example.com' })
  assert.equal(await auth.convexToken('session-1'), 'jwt-1')
  for (const c of f.calls) assert.equal((c.init?.headers as Record<string, string>).origin, server.siteUrl)
  assert.equal((f.calls[2].init?.headers as Record<string, string>).authorization, 'Bearer session-1')
  assert.deepEqual(JSON.parse(String(f.calls[1].init?.body)), { email: 'erika@example.com', otp: '123456' })
})

test('Kopf set-auth-token nur als Rückfall', async () => {
  const f = fake({ '/sign-in/email-otp': { body: { user: { id: 'u1' } }, headers: { 'set-auth-token': 'from-header' } } })
  assert.equal((await new AuthClient(server, f.fetchFn).verifyCode('a@b.de', '111111')).token, 'from-header')
})

test('Fehler: falscher Code, abgelaufen, zu viele, Netz, abgelaufene Sitzung', async () => {
  const kind = async (r: { status: number; body?: unknown }) => {
    const f = fake({ '/sign-in/email-otp': r })
    try {
      await new AuthClient(server, f.fetchFn).verifyCode('a@b.de', '1')
    } catch (e) {
      return (e as AuthError).kind
    }
    return 'ok'
  }
  assert.equal(await kind({ status: 400, body: { code: 'INVALID_OTP' } }), 'invalid-code')
  assert.equal(await kind({ status: 400, body: { code: 'OTP_EXPIRED' } }), 'expired')
  assert.equal(await kind({ status: 429 }), 'too-many')
  assert.equal(await kind({ status: 500, body: { message: 'mail-failed' } }), 'mail')
  await assert.rejects(new AuthClient(server, fake({}).fetchFn).requestCode('a@b.de'), (e) => (e as AuthError).kind === 'network')
  assert.equal(await new AuthClient(server, fake({ '/convex/token': { status: 401 } }).fetchFn).convexToken('old'), null)
})

test('Server-Adressen', () => {
  assert.equal(siteUrlFor('https://demo-123.convex.cloud'), 'https://demo-123.convex.site')
  assert.equal(siteUrlFor('https://plenum.example.com'), undefined)
  assert.equal(normalizeServerUrl(' plenum.example.com/ '), 'https://plenum.example.com')
  assert.equal(normalizeServerUrl('http://localhost:3210/x'), 'http://localhost:3210')
  assert.equal(normalizeServerUrl(''), undefined)
})
