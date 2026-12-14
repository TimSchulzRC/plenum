// Anmeldung am Plenum-Server (Better Auth in convex/betterAuth/auth.ts) über HTTP, ohne Browser.
// Der Sitzungstoken aus der Anmeldung ist das Geheimnis, das die App speichert. Mit ihm holt sie
// kurzlebige JWTs für Convex (/convex/token).
//
// fetch schickt Sec-Fetch-Mode mit. Better Auth verlangt dann einen vertrauten Origin („Missing or null
// Origin“), deshalb geht die Adresse des Servers selbst mit, die steht dort in SITE_URL.

export interface ServerEndpoints {
  // Convex-Client (….convex.cloud)
  url: string
  // HTTP-Endpunkte, hier Better Auth (….convex.site)
  siteUrl: string
}

export type ServerAuthErrorKind = 'invalid-code' | 'expired' | 'too-many' | 'mail' | 'unauthorized' | 'network' | 'server'

export class ServerAuthError extends Error {
  readonly kind: ServerAuthErrorKind
  readonly status: number

  constructor(kind: ServerAuthErrorKind, message: string, status = 0) {
    super(message)
    this.name = 'ServerAuthError'
    this.kind = kind
    this.status = status
  }
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

const TIMEOUT_MS = 20_000

export class ServerAuth {
  private readonly server: ServerEndpoints
  private readonly fetchFn: Fetch

  constructor(server: ServerEndpoints, fetchFn: Fetch = (url, init) => fetch(url, init)) {
    this.server = server
    this.fetchFn = fetchFn
  }

  private async call(path: string, init: { method: 'GET' | 'POST'; body?: unknown; token?: string }): Promise<Response> {
    const headers: Record<string, string> = { origin: new URL(this.server.siteUrl).origin }
    if (init.body !== undefined) headers['content-type'] = 'application/json'
    if (init.token) headers.authorization = `Bearer ${init.token}`
    try {
      return await this.fetchFn(`${this.server.siteUrl}/api/auth${path}`, {
        method: init.method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
    } catch (e) {
      throw new ServerAuthError('network', (e as Error).message)
    }
  }

  private async fail(res: Response): Promise<never> {
    let code = ''
    let message = ''
    try {
      const body = (await res.json()) as { code?: string; message?: string }
      code = body.code ?? ''
      message = body.message ?? ''
    } catch {
      // kein JSON
    }
    if (res.status === 429) throw new ServerAuthError('too-many', message || code, res.status)
    if (code === 'INVALID_OTP' || code === 'OTP_EXPIRED' || code === 'TOO_MANY_ATTEMPTS') {
      throw new ServerAuthError(code === 'INVALID_OTP' ? 'invalid-code' : code === 'OTP_EXPIRED' ? 'expired' : 'too-many', message || code, res.status)
    }
    if (message.startsWith('mail-')) throw new ServerAuthError('mail', message, res.status)
    if (res.status === 401) throw new ServerAuthError('unauthorized', message || code, res.status)
    throw new ServerAuthError('server', message || code || `HTTP ${res.status}`, res.status)
  }

  async requestCode(email: string): Promise<void> {
    const res = await this.call('/email-otp/send-verification-otp', { method: 'POST', body: { email, type: 'sign-in' } })
    if (!res.ok) await this.fail(res)
  }

  // Code einlösen: Sitzungstoken und Nutzer
  async verifyCode(email: string, otp: string): Promise<{ token: string; userId: string; email: string }> {
    const res = await this.call('/sign-in/email-otp', { method: 'POST', body: { email, otp } })
    if (!res.ok) await this.fail(res)
    const body = (await res.json()) as { token?: string; user?: { id?: string; email?: string } }
    if (!body.token || !body.user?.id) throw new ServerAuthError('server', 'Antwort ohne Sitzung')
    return { token: body.token, userId: body.user.id, email: body.user.email ?? email }
  }

  // JWT für Convex. null: Die Sitzung gilt nicht mehr (abgemeldet, abgelaufen).
  async convexToken(session: string): Promise<string | null> {
    const res = await this.call('/convex/token', { method: 'GET', token: session })
    if (res.status === 401 || res.status === 403) return null
    if (!res.ok) await this.fail(res)
    const body = (await res.json()) as { token?: string }
    return body.token ?? null
  }

  async signOut(session: string): Promise<void> {
    const res = await this.call('/sign-out', { method: 'POST', body: {}, token: session })
    if (!res.ok && res.status !== 401) await this.fail(res)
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
