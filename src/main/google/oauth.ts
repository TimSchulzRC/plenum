// Anmeldung bei Google wie bei einer Desktop-App: Der Browser öffnet die Google-Anmeldung, Google leitet mit
// einem Code auf einen kurzlebigen Server auf 127.0.0.1 zurück, die App tauscht den Code (mit PKCE) gegen
// ein Refresh-Token. Ohne Electron-Abhängigkeit, damit die Tests die Datei direkt laden.
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

export const GOOGLE_SCOPES = {
  mail: 'https://mail.google.com/',
  calendar: 'https://www.googleapis.com/auth/calendar'
}
const SCOPES = ['openid', 'email', 'profile', GOOGLE_SCOPES.mail, GOOGLE_SCOPES.calendar]

// So lange wartet die App auf die Rückleitung aus dem Browser
const SIGN_IN_TIMEOUT = 10 * 60_000

export interface GoogleClient {
  clientId: string
  clientSecret: string
}

export interface GoogleEndpoints {
  auth: string
  token: string
  revoke: string
}

export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke'
}

export interface TokenSet {
  accessToken: string
  // ms seit 1970
  expiresAt: number
  refreshToken?: string
  scopes: string[]
  email?: string
  name?: string
}

export class GoogleAuthError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GoogleAuthError'
  }
}

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32))
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) }
}

export function authUrl(endpoints: GoogleEndpoints, client: GoogleClient, redirectUri: string, challenge: string, state: string, loginHint?: string): string {
  const u = new URL(endpoints.auth)
  u.searchParams.set('client_id', client.clientId)
  u.searchParams.set('redirect_uri', redirectUri)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('scope', SCOPES.join(' '))
  u.searchParams.set('code_challenge', challenge)
  u.searchParams.set('code_challenge_method', 'S256')
  u.searchParams.set('state', state)
  // Refresh-Token auch bei einer zweiten Anmeldung desselben Kontos
  u.searchParams.set('access_type', 'offline')
  u.searchParams.set('prompt', 'consent')
  if (loginHint) u.searchParams.set('login_hint', loginHint)
  return u.toString()
}

// Name und Adresse aus dem ID-Token. Es kommt direkt vom Token-Endpunkt über TLS, deshalb ohne Signaturprüfung
// (OpenID Connect Core 3.1.3.7).
export function idTokenClaims(idToken?: string): { email?: string; name?: string } {
  const part = idToken?.split('.')[1]
  if (!part) return {}
  try {
    const c = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { email?: unknown; name?: unknown }
    return { email: typeof c.email === 'string' ? c.email : undefined, name: typeof c.name === 'string' ? c.name : undefined }
  } catch {
    return {}
  }
}

export function parseTokenResponse(json: Record<string, unknown>, now = Date.now()): TokenSet {
  const accessToken = typeof json.access_token === 'string' ? json.access_token : ''
  if (!accessToken) throw new GoogleAuthError(String(json.error_description ?? json.error ?? 'kein access_token'))
  const claims = idTokenClaims(typeof json.id_token === 'string' ? json.id_token : undefined)
  return {
    accessToken,
    expiresAt: now + (Number(json.expires_in) || 3600) * 1000,
    refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : undefined,
    scopes: typeof json.scope === 'string' ? json.scope.split(/\s+/).filter(Boolean) : [],
    ...claims
  }
}

async function tokenRequest(endpoints: GoogleEndpoints, form: Record<string, string>, fetchFn: typeof fetch): Promise<TokenSet> {
  const res = await fetchFn(endpoints.token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString()
  })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  // invalid_grant: Refresh-Token widerrufen oder abgelaufen, die Anmeldung muss neu
  if (!res.ok) {
    const err = String(json.error ?? res.status)
    if (res.status === 400 || res.status === 401) throw new GoogleAuthError(err)
    throw new Error(`Google ${res.status} ${err}`)
  }
  return parseTokenResponse(json)
}

export function refreshAccessToken(endpoints: GoogleEndpoints, client: GoogleClient, refreshToken: string, fetchFn: typeof fetch = fetch): Promise<TokenSet> {
  return tokenRequest(endpoints, { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: client.clientId, client_secret: client.clientSecret }, fetchFn)
}

export async function revokeToken(endpoints: GoogleEndpoints, token: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await fetchFn(endpoints.revoke, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }).toString() }).catch(() => undefined)
}

const DONE_PAGE = (text: string) =>
  `<!doctype html><meta charset="utf-8"><title>Plenum</title><body style="font:15px system-ui;margin:48px;color:#222">${text.replace(/</g, '&lt;')}</body>`

export interface SignInTexts {
  done: string
  failed: string
}

// Eine laufende Anmeldung. cancel() beendet sie (Dialog geschlossen, neue Anmeldung gestartet).
export interface SignIn {
  result: Promise<TokenSet>
  cancel(): void
}

export function signIn(opts: {
  endpoints: GoogleEndpoints
  client: GoogleClient
  open: (url: string) => void
  loginHint?: string
  texts: SignInTexts
  fetch?: typeof fetch
  timeoutMs?: number
}): SignIn {
  const { verifier, challenge } = pkcePair()
  const state = b64url(randomBytes(16))
  let server: Server | undefined
  let timer: NodeJS.Timeout | undefined
  let reject: (e: Error) => void = () => undefined
  const close = () => {
    clearTimeout(timer)
    server?.close()
    server?.closeAllConnections?.()
  }
  const result = new Promise<TokenSet>((resolve, rej) => {
    reject = (e) => {
      close()
      rej(e)
    }
    const srv = createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (u.pathname !== '/') {
        res.writeHead(404).end()
        return
      }
      if (u.searchParams.get('state') !== state) {
        res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' }).end(DONE_PAGE(opts.texts.failed))
        return
      }
      const code = u.searchParams.get('code')
      const error = u.searchParams.get('error')
      res.writeHead(code ? 200 : 400, { 'content-type': 'text/html; charset=utf-8' }).end(DONE_PAGE(code ? opts.texts.done : opts.texts.failed))
      if (!code) return reject(new GoogleAuthError(error || 'kein Code'))
      const redirectUri = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
      tokenRequest(
        opts.endpoints,
        { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri, client_id: opts.client.clientId, client_secret: opts.client.clientSecret },
        opts.fetch ?? fetch
      ).then(
        (tokens) => {
          close()
          resolve(tokens)
        },
        (e: Error) => reject(e)
      )
    })
    server = srv
    srv.on('error', (e) => reject(e))
    srv.listen(0, '127.0.0.1', () => {
      const redirectUri = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
      timer = setTimeout(() => reject(new Error('timeout')), opts.timeoutMs ?? SIGN_IN_TIMEOUT)
      opts.open(authUrl(opts.endpoints, opts.client, redirectUri, challenge, state, opts.loginHint))
    })
  })
  return { result, cancel: () => reject(new Error('cancelled')) }
}
