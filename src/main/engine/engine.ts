import { net, session, type Session } from 'electron'
import { EventEmitter } from 'node:events'
import { TokenStore, type Family } from './tokens'
import { mayReceiveTokens } from './hosts'
import { ownRequest, type AccountEngine, type RequestOptions } from './api-engine'
import type { AccountStatus } from '@shared/types'

// Netz und Tokens eines Kontos: die Partition (Anmelde-Cookies, Netzwerk-Stack) und die selbst geholten
// Werte. Eine Teams-Web-App lädt Plenum nicht, angemeldet wird im Anmeldefenster (sign-in.ts).

// Markiert Aufrufe aus request(), der Header selbst geht nicht ins Netz.
const OWN_REQUEST_HEADER = 'x-plenum-own-request'
const TOKEN_HEADERS = new Set(['authorization', 'authentication', 'x-skypetoken'])

export function chromeUserAgent(): string {
  const major = (process.versions.chrome || '156').split('.')[0]
  return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`
}

export interface EngineEvents {
  status: [AccountStatus, string | undefined]
  ready: []
}

export class Engine extends EventEmitter<EngineEvents> implements AccountEngine {
  readonly ses: Session
  readonly tokens = new TokenStore()
  status: AccountStatus = 'starting'
  statusDetail?: string
  // Seit wann das Konto startet (Log: Zeit bis zur ersten Chatliste)
  startedAt = 0
  private quitting = false

  constructor(readonly accountId: string) {
    super()
    this.ses = engineSession(accountId)
    this.setupSession()
    // Eigene Tokens, Skype-Token und Adressen: bereit, sobald Chat-Dienst und CSA gehen
    this.tokens.onOwn = () => this.checkReady()
  }

  private setupSession(): void {
    const ses = this.ses
    ses.setUserAgent(chromeUserAgent(), 'de-DE,de,en-US,en')

    ses.webRequest.onBeforeSendHeaders({ urls: ['https://*/*', 'wss://*/*', 'http://*/*'] }, (details, cb) => {
      // Eigene Aufrufe (request()) folgen Redirects, und Electron gibt dabei alle Header weiter, auch
      // Authorization. Tokens gehen deshalb bei jedem Ziel, auch nach einem Redirect, nur an Microsoft-Hosts.
      const own = Object.keys(details.requestHeaders).find((k) => k.toLowerCase() === OWN_REQUEST_HEADER)
      if (own) {
        delete details.requestHeaders[own]
        if (!mayReceiveTokens(details.url)) {
          for (const k of Object.keys(details.requestHeaders)) if (TOKEN_HEADERS.has(k.toLowerCase())) delete details.requestHeaders[k]
        }
      }
      cb({ requestHeaders: details.requestHeaders })
    })

    // Sitzungs-Cookies der Microsoft-Anmeldung dauerhaft speichern, damit man nach einem
    // Neustart angemeldet bleibt (entspricht "Angemeldet bleiben").
    ses.cookies.on('changed', (_e, cookie, _cause, removed) => {
      if (removed || !cookie.session || !cookie.domain) return
      if (!/(login\.microsoftonline\.com|login\.microsoft\.com|login\.live\.com)$/.test(cookie.domain.replace(/^\./, ''))) return
      const host = cookie.domain.replace(/^\./, '')
      void ses.cookies
        .set({
          url: `https://${host}${cookie.path ?? '/'}`,
          name: cookie.name,
          value: cookie.value,
          domain: cookie.hostOnly ? undefined : cookie.domain,
          path: cookie.path,
          secure: cookie.secure,
          httpOnly: cookie.httpOnly,
          sameSite: cookie.sameSite,
          expirationDate: Date.now() / 1000 + 30 * 24 * 3600
        })
        .catch(() => undefined)
    })

    // Das Anmeldefenster braucht keine Rechte. Benachrichtigungen zeigt die App selbst an.
    ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false))
    ses.setPermissionCheckHandler(() => false)
  }

  // Starten: bereit wird die Engine mit eigenen Werten (TokenStore.onOwn)
  start(): void {
    if (this.status !== 'ready') this.setStatus('starting')
    this.startedAt ||= Date.now()
  }

  // Bereit, sobald Chat-Dienst und CSA ansprechbar sind. Auch nach „Anmeldung nötig“ oder einem Fehler:
  // Kommen danach wieder Tokens, wird das Konto wieder bereit.
  checkReady(): void {
    if (this.status === 'ready' || this.quitting || !this.tokens.canSync()) return
    this.setStatus('ready')
    void this.ses.cookies.flushStore().catch(() => undefined)
    this.emit('ready')
  }

  setStatus(s: AccountStatus, detail?: string): void {
    if (this.status === s && this.statusDetail === detail) return
    this.status = s
    this.statusDetail = detail
    this.emit('status', s, detail)
  }

  // HTTP-Aufruf mit den eigenen Auth-Headern (ownRequest) über den Netzwerk-Stack dieser Partition
  async request(family: Family, url: string, init: RequestOptions = {}): Promise<Response> {
    const req = ownRequest(this.tokens, family, init)
    req.headers[OWN_REQUEST_HEADER] = '1'
    return this.ses.fetch(url, req as RequestInit)
  }

  // Ziel einer Weiterleitung, ohne ihr zu folgen: Graph nennt so vorsignierte Adressen (etwa für in PDF
  // umgewandelte Dateien). Der Token geht nur an url, nie an das Ziel. Fehler mit HTTP-Status in status.
  redirectTarget(family: Family, url: string, timeout = 60_000): Promise<string> {
    return new Promise((resolve, reject) => {
      if (!mayReceiveTokens(url)) return reject(new Error('Kein Microsoft-Host'))
      let done = false
      const finish = (f: () => void) => {
        if (done) return
        done = true
        clearTimeout(timer)
        f()
      }
      const req = net.request({ url, session: this.ses, credentials: 'omit', redirect: 'manual' })
      for (const [k, v] of Object.entries(this.tokens.headersFor(family))) req.setHeader(k, v)
      req.setHeader(OWN_REQUEST_HEADER, '1')
      const timer = setTimeout(() => {
        req.abort()
        finish(() => reject(new Error('Zeitüberschreitung')))
      }, timeout)
      req.on('redirect', (_status, _method, location) => {
        req.abort()
        finish(() => resolve(location))
      })
      req.on('response', (res) => {
        res.on('data', () => undefined)
        req.abort()
        finish(() => reject(Object.assign(new Error(`${family} ${res.statusCode}`), { status: res.statusCode })))
      })
      req.on('error', (e) => finish(() => reject(e)))
      req.end()
    })
  }

  destroy(): void {
    this.quitting = true
  }

  async clearData(): Promise<void> {
    await this.ses.clearStorageData()
    await this.ses.clearCache()
  }
}

export function engineSession(accountId: string): Session {
  return session.fromPartition(`persist:acct-${accountId}`)
}
