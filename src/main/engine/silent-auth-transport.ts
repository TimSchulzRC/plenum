// Netzweg für SilentAuth über den Netzwerk-Stack einer Konto-Partition (deren Anmelde-Cookies).
import { net, type Session } from 'electron'
import { isLoginHost } from './hosts'
import { aadstsOf, type AuthorizeResult, type AuthTransport } from './silent-auth'

const MAX_HOPS = 6
const TIMEOUT = 20_000

export function sessionTransport(ses: Session): AuthTransport {
  return {
    authorize: (url, redirectUri) => authorize(ses, url, redirectUri),
    async token(url, body, origin) {
      // Codes und Refresh-Tokens gehen nur an Entra ID
      if (!isLoginHost(url)) throw new Error('Token-Endpunkt ist kein Anmelde-Host')
      const res = await ses.fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin },
        body,
        credentials: 'omit',
        signal: AbortSignal.timeout(TIMEOUT)
      } as RequestInit)
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
      return { status: res.status, json }
    }
  }
}

// /authorize mit den Cookies der Sitzung. Weiterleitungen nur zwischen Anmelde-Hosts folgen, bei der
// Redirect-URI anhalten: Die Seite dort laden wir nicht, der Code steht schon in der Adresse.
function authorize(ses: Session, url: string, redirectUri: string): Promise<AuthorizeResult> {
  return new Promise((resolve) => {
    if (!isLoginHost(url)) return resolve({ failed: 'kein Anmelde-Host' })
    let hops = 0
    let done = false
    const finish = (r: AuthorizeResult) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(r)
    }
    const req = net.request({ url, session: ses, useSessionCookies: true, redirect: 'manual' })
    const timer = setTimeout(() => {
      req.abort()
      finish({ failed: 'Zeitüberschreitung' })
    }, TIMEOUT)
    req.on('redirect', (_status, _method, location) => {
      if (location.startsWith(redirectUri.replace(/\/$/, ''))) {
        req.abort()
        return finish({ location })
      }
      if (++hops > MAX_HOPS || !isLoginHost(location)) {
        req.abort()
        return finish({ failed: 'Weiterleitung ausserhalb der Anmeldung' })
      }
      req.followRedirect()
    })
    req.on('response', (res) => {
      // Eine Seite statt einer Weiterleitung: Entra ID will eine Eingabe oder meldet einen Fehler.
      // Nur den AADSTS-Code lesen, den Rest verwerfen.
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (c: Buffer) => {
        if (size < 512_000) chunks.push(c)
        size += c.length
      })
      res.on('end', () => finish({ page: res.statusCode, aadsts: aadstsOf(Buffer.concat(chunks).toString('utf8')) }))
      res.on('error', () => finish({ failed: 'Antwort abgebrochen' }))
    })
    req.on('error', (e) => finish({ failed: String(e.message).slice(0, 80) }))
    req.end()
  })
}
