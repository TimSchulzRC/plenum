// Anmeldung am Plenum-Server über HTTP wie in der Electron-App (src/main/sync/server-auth.ts): Code per
// Mail, Sitzungstoken, daraus kurzlebige JWTs für Convex. fetch kommt herein, damit der Test ohne Netz läuft
// (test/mobile-auth.test.ts).

export interface ServerEndpoints {
  // Convex-Client (….convex.cloud)
  url: string
  // HTTP-Endpunkte, hier Better Auth (….convex.site)
  siteUrl: string
}

export type AuthErrorKind = 'invalid-code' | 'expired' | 'too-many' | 'mail' | 'unauthorized' | 'network' | 'server'

export class AuthError extends Error {
  readonly kind: AuthErrorKind
  readonly status: number

  constructor(kind: AuthErrorKind, message: string, status = 0) {
    super(message)
    this.name = 'AuthError'
    this.kind = kind
    this.status = status
  }
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

const TIMEOUT_MS = 20_000

// Better Auth verlangt einen vertrauten Origin, die Adresse des Servers selbst steht dort in SITE_URL
async function call(server: ServerEndpoints, fetchFn: Fetch, path: string, init: { method: 'GET' | 'POST'; body?: unknown; token?: string }): Promise<Response> {
  const headers: Record<string, string> = { origin: new URL(server.siteUrl).origin }
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  if (init.token) headers.authorization = `Bearer ${init.token}`
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS)
  try {
    return await fetchFn(`${server.siteUrl.replace(/\/+$/, '')}/api/auth${path}`, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: abort.signal
    })
  } catch (e) {
    throw new AuthError('network', (e as Error).message)
  } finally {
    clearTimeout(timer)
  }
}

async function fail(res: Response): Promise<never> {
  let code = ''
  let message = ''
  try {
    const body = (await res.json()) as { code?: string; message?: string }
    code = body.code ?? ''
    message = body.message ?? ''
  } catch {
    // kein JSON
  }
  if (res.status === 429) throw new AuthError('too-many', message || code, res.status)
  if (code === 'INVALID_OTP') throw new AuthError('invalid-code', message || code, res.status)
  if (code === 'OTP_EXPIRED') throw new AuthError('expired', message || code, res.status)
  if (code === 'TOO_MANY_ATTEMPTS') throw new AuthError('too-many', message || code, res.status)
  if (message.startsWith('mail-')) throw new AuthError('mail', message, res.status)
  if (res.status === 401) throw new AuthError('unauthorized', message || code, res.status)
  throw new AuthError('server', message || code || `HTTP ${res.status}`, res.status)
}

export class AuthClient {
  readonly server: ServerEndpoints
  private readonly fetchFn: Fetch

  constructor(server: ServerEndpoints, fetchFn: Fetch = (url, init) => fetch(url, init)) {
    this.server = server
    this.fetchFn = fetchFn
  }

  async requestCode(email: string): Promise<void> {
    const res = await call(this.server, this.fetchFn, '/email-otp/send-verification-otp', { method: 'POST', body: { email, type: 'sign-in' } })
    if (!res.ok) await fail(res)
  }

  // Code einlösen: Sitzungstoken und Nutzer aus der Antwort wie in server-auth.ts. Der Kopf set-auth-token
  // (Bearer-Plugin) ist nur Rückfall, Better Auth setzt ihn nicht in jeder Konfiguration.
  async verifyCode(email: string, otp: string): Promise<{ token: string; userId: string; email: string }> {
    const res = await call(this.server, this.fetchFn, '/sign-in/email-otp', { method: 'POST', body: { email, otp } })
    if (!res.ok) await fail(res)
    const body = (await res.json()) as { token?: string; user?: { id?: string; email?: string } }
    const token = body.token || res.headers.get('set-auth-token')
    if (!token || !body.user?.id) throw new AuthError('server', 'no-session')
    return { token, userId: body.user.id, email: body.user.email ?? email }
  }

  // JWT für Convex. null: Die Sitzung gilt nicht mehr (abgemeldet, abgelaufen).
  async convexToken(session: string): Promise<string | null> {
    const res = await call(this.server, this.fetchFn, '/convex/token', { method: 'GET', token: session })
    if (res.status === 401 || res.status === 403) return null
    if (!res.ok) await fail(res)
    const body = (await res.json()) as { token?: string }
    return body.token ?? null
  }

  async signOut(session: string): Promise<void> {
    const res = await call(this.server, this.fetchFn, '/sign-out', { method: 'POST', body: {}, token: session })
    if (!res.ok && res.status !== 401) await fail(res)
  }
}

// Site-Adresse eines Convex-Deployments aus seiner Client-Adresse. Selbst gehostet braucht beide.
export function siteUrlFor(url: string): string | undefined {
  try {
    const u = new URL(url)
    if (!u.hostname.endsWith('.convex.cloud')) return undefined
    u.hostname = u.hostname.replace(/\.convex\.cloud$/, '.convex.site')
    return u.origin
  } catch {
    return undefined
  }
}

// Eingabe „Anderer Server“: ohne Schema https, ohne Pfad und Schrägstrich am Ende
export function normalizeServerUrl(input: string): string | undefined {
  const raw = input.trim()
  if (!raw) return undefined
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined
    return u.origin
  } catch {
    return undefined
  }
}

export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
