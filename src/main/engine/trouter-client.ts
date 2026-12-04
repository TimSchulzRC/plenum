// Eigener Trouter-Client eines Kontos (Protokoll in trouter.ts). Hält eine Verbindung mit eigener
// Endpoint-ID, registriert sie nur für den Chat-Dienst und gibt dessen Ereignisse als Frames weiter, in der
// Form, die parseRealtimeFrame vom Mitlesen der Web-App kennt.
//
// Robust:
// - Neuverbindung mit wachsender Wartezeit (Backoff), nach einer gesunden Verbindung wieder kurz.
// - Lebenszeichen alle 30 s, kommt 95 s lang nichts, gilt die Verbindung als tot.
// - suspend()/resume() für Ruhezustand und Aufwachen: zu, und danach sofort neu.
// - Vor Ablauf der signierten connectparams eine zweite Verbindung mit derselben Endpoint-ID aufbauen und
//   erst danach die alte schließen. Ereignisse, die währenddessen über beide kommen, gehen nur einmal raus.
// - Die Registrierung wird alle 5 min mit den aktuellen Tokens erneuert, so wirken neue Tokens ohne Abbruch.
// - Nach einer Lücke (Neuverbindung, trouter.message_loss) meldet onGap, dass Ereignisse fehlen können.
//
// Tokens gehen nur an Hosts von Microsoft (mayReceiveTokens) und nie ins Log.
// Ohne Electron-Abhängigkeit: Netz, WebSocket und Uhr kommen von außen.
import { mayReceiveTokens } from './hosts'
import { realtimeKeys } from './realtime'
import {
  authenticateFrame,
  Backoff,
  connectExpiry,
  connectQuery,
  eventFrame,
  handshakeUrl,
  infoUrl,
  parseFrame,
  parseHandshake,
  parseTrouterInfo,
  realtimePayload,
  REGISTRAR_URL,
  registrationBody,
  responseFrame,
  unregisterUrl,
  websocketUrl,
  type TrouterInfo,
  type TrouterRequest
} from './trouter'

export const PING_EVERY = 30_000
export const DEAD_AFTER = 95_000
export const REGISTER_EVERY = 5 * 60_000
// So lange vor Ablauf der connectparams beginnt der Wechsel auf eine neue Verbindung
export const REFRESH_BEFORE = 5 * 60_000
// So lange darf der Aufbau bis zur Registrierung dauern
const SETUP_TIMEOUT = 30_000
// So lange gelten Ereignis-Schlüssel als gesehen (gegen doppelte Zustellung beim Wechsel)
const DEDUPE_FOR = 2 * 60_000

export interface SocketLike {
  send(data: string): void
  close(code?: number, reason?: string): void
  onopen: (() => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onclose: ((ev: { code?: number }) => void) | null
  onerror: ((ev: unknown) => void) | null
}

export interface HttpResult {
  status: number
  text: string
}

export interface TrouterDeps {
  epid: string
  skypeToken(): string | undefined
  // Bearer für api.spaces.skype.com (user.authenticate, Registrar)
  spacesToken(): string | undefined
  clientVersion(): string | undefined
  http(url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<HttpResult>
  socket(url: string, headers: Record<string, string>): SocketLike
  // Frame des Chat-Dienstes (einmal je Ereignis)
  onPayload(payload: string): void
  // Ereignisse können gefehlt haben (nach Neuverbindung oder Meldung des Servers)
  onGap?(): void
  // Registriert und bereit, oder nicht mehr
  onUp?(up: boolean): void
  log(line: string): void
  userAgent?: string
  now?: () => number
  random?: () => number
}

export type Stage = 'token' | 'info' | 'handshake' | 'socket' | 'register' | 'timeout' | 'dead' | 'closed'

export interface ClientStats {
  connects: number
  // Abbrüche ohne Absicht (ohne geplanten Wechsel und Ruhezustand)
  drops: number
  swaps: number
  failures: Partial<Record<Stage, number>>
  requests: number
  payloads: number
  duplicates: number
  registrations: number
  // Sekunden mit registrierter Verbindung
  upSeconds: number
}

function emptyStats(): ClientStats {
  return { connects: 0, drops: 0, swaps: 0, failures: {}, requests: 0, payloads: 0, duplicates: 0, registrations: 0, upSeconds: 0 }
}

class Conn {
  socket?: SocketLike
  info?: TrouterInfo
  registered = false
  closed = false
  lastFrameAt = 0
  ackNo = 1
  timers: ReturnType<typeof setTimeout>[] = []
  readonly no: number
  readonly planned: boolean

  constructor(no: number, planned: boolean) {
    this.no = no
    this.planned = planned
  }
}

export class TrouterClient {
  private running = false
  private suspended = false
  private current?: Conn
  private next?: Conn
  private conNo = 0
  private everUp = false
  private upSince = 0
  private retryTimer?: ReturnType<typeof setTimeout>
  private seen = new Map<string, number>()
  private stats = emptyStats()
  private readonly backoff: Backoff
  private readonly now: () => number
  private readonly startedAt: number
  private readonly deps: TrouterDeps

  // Ohne Parameter-Properties: Die Tests laden die Datei ohne Übersetzung (node --test)
  constructor(deps: TrouterDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.backoff = new Backoff(2_000, 5 * 60_000, deps.random)
    this.startedAt = this.now()
  }

  get epid(): string {
    return this.deps.epid
  }

  // Registriert und offen
  get up(): boolean {
    return !!this.current?.registered && !this.current.closed
  }

  get isRunning(): boolean {
    return this.running
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.suspended = false
    this.backoff.reset()
    void this.open(false)
  }

  // Beenden und beim Registrar abmelden
  async stop(): Promise<void> {
    if (!this.running) return
    this.running = false
    clearTimeout(this.retryTimer)
    const wasUp = this.up
    this.drop(this.next)
    this.drop(this.current)
    this.next = undefined
    this.current = undefined
    this.setUp(false)
    if (wasUp || this.stats.registrations > 0 || this.everUp) await this.unregister()
  }

  // Ruhezustand: Verbindung zu, keine Neuverbindung bis resume()
  suspend(): void {
    if (!this.running || this.suspended) return
    this.suspended = true
    clearTimeout(this.retryTimer)
    this.drop(this.next)
    this.drop(this.current)
    this.next = undefined
    this.current = undefined
    this.setUp(false)
  }

  // Aufgewacht oder Netz wieder da: gleich neu verbinden
  resume(): void {
    if (!this.running) return
    const was = this.suspended
    this.suspended = false
    this.backoff.reset()
    if (was || !this.current) {
      clearTimeout(this.retryTimer)
      this.retryTimer = setTimeout(() => void this.open(false), 1_000)
    }
  }

  // Tokens sind (wieder) da: Wartet der Client darauf, jetzt verbinden
  tokensChanged(): void {
    if (!this.running || this.suspended || this.current || this.next) return
    if (this.lastFailure !== 'token') return
    clearTimeout(this.retryTimer)
    void this.open(false)
  }

  // Zahlen seit dem letzten Aufruf
  takeStats(): ClientStats {
    if (this.up) {
      const t = this.now()
      this.stats.upSeconds += (t - this.upSince) / 1000
      this.upSince = t
    }
    const s = this.stats
    s.upSeconds = Math.round(s.upSeconds)
    this.stats = emptyStats()
    return s
  }

  private lastFailure?: Stage

  private fail(conn: Conn, stage: Stage, detail?: string): void {
    if (conn.closed) return
    this.stats.failures[stage] = (this.stats.failures[stage] ?? 0) + 1
    this.lastFailure = stage
    const wasCurrent = conn === this.current
    const wasUp = wasCurrent && conn.registered
    this.drop(conn)
    if (conn === this.next) this.next = undefined
    if (wasCurrent) {
      this.current = undefined
      if (wasUp) this.stats.drops++
      this.setUp(false)
    }
    if (!this.running || this.suspended) return
    // Scheitert nur der geplante Wechsel, läuft die alte Verbindung weiter; der nächste Versuch kommt gleich
    if (!wasCurrent && this.current) {
      this.deps.log(`Trouter: Wechsel auf neue Verbindung gescheitert (${stage}${detail ? `, ${detail}` : ''})`)
      this.later(this.current, () => this.open(true), 60_000)
      return
    }
    if (this.current || this.next) return
    const wait = this.backoff.next()
    if (this.backoff.attempts <= 3 || this.backoff.attempts % 10 === 0) {
      this.deps.log(`Trouter: ${stage}${detail ? ` (${detail})` : ''}, neuer Versuch in ${Math.round(wait / 1000)} s (Versuch ${this.backoff.attempts})`)
    }
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => void this.open(false), wait)
  }

  private later(conn: Conn, fn: () => void, ms: number): void {
    conn.timers.push(setTimeout(fn, ms))
  }

  private drop(conn: Conn | undefined): void {
    if (!conn || conn.closed) return
    conn.closed = true
    for (const t of conn.timers) clearTimeout(t)
    conn.timers = []
    const s = conn.socket
    if (s) {
      s.onopen = s.onmessage = s.onclose = s.onerror = null
      try {
        s.close(1000)
      } catch {
        /* schon zu */
      }
    }
  }

  private setUp(up: boolean): void {
    const t = this.now()
    if (!up && this.upSince) {
      this.stats.upSeconds += (t - this.upSince) / 1000
      this.upSince = 0
    }
    if (up && !this.upSince) this.upSince = t
    this.deps.onUp?.(up)
  }

  // Neue Verbindung aufbauen. planned: Wechsel vor Ablauf, die alte bleibt bis zur Registrierung offen.
  private async open(planned: boolean): Promise<void> {
    if (!this.running || this.suspended) return
    if (planned ? this.next : this.current) return
    const conn = new Conn(++this.conNo, planned)
    if (planned) this.next = conn
    else this.current = conn
    this.stats.connects++
    this.later(conn, () => this.fail(conn, 'timeout'), SETUP_TIMEOUT)

    const skype = this.deps.skypeToken()
    const spaces = this.deps.spacesToken()
    if (!skype || !spaces) return this.fail(conn, 'token', !skype ? 'kein Skype-Token' : 'kein Spaces-Token')

    let info: TrouterInfo | null = null
    try {
      const res = await this.deps.http(infoUrl(this.epid), { method: 'POST', headers: { 'x-skypetoken': skype, 'content-length': '0' } })
      if (conn.closed) return
      if (res.status < 200 || res.status >= 300) return this.fail(conn, 'info', `HTTP ${res.status}`)
      info = parseTrouterInfo(safeJson(res.text))
    } catch (e) {
      return this.fail(conn, 'info', errName(e))
    }
    if (!info) return this.fail(conn, 'info', 'Antwort unlesbar')
    conn.info = info

    const query = connectQuery(info, this.epid, this.deps.clientVersion(), `${this.startedAt}_${conn.no}`)
    let sessionId: string
    try {
      const res = await this.deps.http(handshakeUrl(info, query), { method: 'GET', headers: { 'x-skypetoken': skype } })
      if (conn.closed) return
      const hs = res.status >= 200 && res.status < 300 ? parseHandshake(res.text) : null
      if (!hs) return this.fail(conn, 'handshake', `HTTP ${res.status}`)
      sessionId = hs.sessionId
    } catch (e) {
      return this.fail(conn, 'handshake', errName(e))
    }

    const url = websocketUrl(info, sessionId, query)
    // Nur an Microsoft (parseTrouterInfo prüft socketio schon, hier noch einmal für die fertige Adresse)
    if (!mayReceiveTokens(url.replace(/^ws/, 'http'))) return this.fail(conn, 'socket', 'fremder Host')
    let socket: SocketLike
    try {
      const headers: Record<string, string> = { 'X-Skypetoken': skype }
      if (this.deps.userAgent) headers['User-Agent'] = this.deps.userAgent
      socket = this.deps.socket(url, headers)
    } catch (e) {
      return this.fail(conn, 'socket', errName(e))
    }
    conn.socket = socket
    conn.lastFrameAt = this.now()
    socket.onmessage = (ev) => this.onFrame(conn, typeof ev.data === 'string' ? ev.data : String(ev.data))
    socket.onclose = (ev) => this.fail(conn, 'closed', ev?.code ? `Code ${ev.code}` : undefined)
    socket.onerror = () => this.fail(conn, 'socket', 'Fehler')
  }

  private send(conn: Conn, text: string): void {
    try {
      conn.socket?.send(text)
    } catch {
      /* onclose folgt */
    }
  }

  private onFrame(conn: Conn, text: string): void {
    if (conn.closed) return
    conn.lastFrameAt = this.now()
    const f = parseFrame(text)
    switch (f.type) {
      case 'connect':
        return void this.onConnected(conn)
      case 'heartbeat':
        return this.send(conn, '2::')
      case 'disconnect':
        return this.fail(conn, 'closed', 'Server')
      case 'request':
        return this.onRequest(conn, f.request)
      case 'event':
        if (f.name === 'trouter.message_loss') {
          this.deps.log('Trouter: Server meldet verlorene Ereignisse')
          this.deps.onGap?.()
          void this.register(conn)
        }
        return
      default:
        return
    }
  }

  private async onConnected(conn: Conn): Promise<void> {
    const spaces = this.deps.spacesToken()
    if (!spaces || !conn.info) return this.fail(conn, 'token', 'kein Spaces-Token')
    this.send(conn, authenticateFrame(spaces, conn.info.connectparams))
    const ok = await this.register(conn)
    if (!ok || conn.closed) return
    conn.registered = true
    for (const t of conn.timers.splice(0)) clearTimeout(t)
    // Lebenszeichen und Wächter
    const tick = (): void => {
      if (conn.closed) return
      if (this.now() - conn.lastFrameAt > DEAD_AFTER) return this.fail(conn, 'dead')
      this.send(conn, eventFrame(conn.ackNo++, 'ping'))
      this.later(conn, tick, PING_EVERY)
    }
    this.later(conn, tick, PING_EVERY)
    const renew = (): void => {
      if (conn.closed) return
      void this.register(conn)
      this.later(conn, renew, REGISTER_EVERY)
    }
    this.later(conn, renew, REGISTER_EVERY)
    const exp = connectExpiry(conn.info!)
    if (exp) this.later(conn, () => void this.open(true), Math.max(60_000, exp - REFRESH_BEFORE - this.now()))

    const old = this.current !== conn ? this.current : undefined
    if (conn === this.next) {
      this.next = undefined
      this.current = conn
      this.stats.swaps++
      // Die alte noch kurz offen lassen: Was schon unterwegs ist, kommt noch an
      if (old) setTimeout(() => this.drop(old), 3_000)
    } else {
      const reconnect = this.everUp
      this.backoff.reset()
      if (reconnect) this.deps.onGap?.()
      if (!this.everUp) this.deps.log(`Trouter: verbunden und registriert`)
      else this.deps.log(`Trouter: wieder verbunden`)
    }
    this.everUp = true
    this.lastFailure = undefined
    this.setUp(true)
  }

  private async register(conn: Conn): Promise<boolean> {
    const skype = this.deps.skypeToken()
    const spaces = this.deps.spacesToken()
    if (!skype || !spaces || !conn.info) {
      if (!conn.registered) this.fail(conn, 'token', 'Token fehlt beim Registrieren')
      return false
    }
    try {
      const res = await this.deps.http(REGISTRAR_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-skypetoken': skype, authorization: `Bearer ${spaces}`, 'x-ms-migration': 'True' },
        body: JSON.stringify(registrationBody(this.epid, conn.info.surl, this.deps.clientVersion()))
      })
      if (res.status >= 200 && res.status < 300) {
        this.stats.registrations++
        return true
      }
      if (!conn.registered) this.fail(conn, 'register', `HTTP ${res.status}`)
      else this.deps.log(`Trouter: Erneuern der Registrierung HTTP ${res.status}`)
      return false
    } catch (e) {
      if (!conn.registered) this.fail(conn, 'register', errName(e))
      return false
    }
  }

  private async unregister(): Promise<void> {
    const skype = this.deps.skypeToken()
    const spaces = this.deps.spacesToken()
    if (!skype || !spaces) return
    try {
      const res = await this.deps.http(unregisterUrl(this.epid), {
        method: 'DELETE',
        headers: { 'x-skypetoken': skype, authorization: `Bearer ${spaces}`, 'x-ms-migration': 'True' }
      })
      this.deps.log(`Trouter: abgemeldet (HTTP ${res.status})`)
    } catch (e) {
      this.deps.log(`Trouter: Abmelden gescheitert (${errName(e)})`)
    }
  }

  private onRequest(conn: Conn, req: TrouterRequest): void {
    const t0 = this.now()
    this.stats.requests++
    const payload = realtimePayload(req)
    this.send(conn, responseFrame(req, 200, this.now() - t0))
    if (!payload) return
    if (this.duplicate(payload)) {
      this.stats.duplicates++
      return
    }
    this.stats.payloads++
    try {
      this.deps.onPayload(payload)
    } catch (e) {
      this.deps.log(`Trouter: Fehler beim Weitergeben (${errName(e)})`)
    }
  }

  // Schon über die andere Verbindung (Wechsel) gekommen? Nur, wenn alle Ereignisse des Frames bekannt sind.
  private duplicate(payload: string): boolean {
    const t = this.now()
    for (const [k, at] of this.seen) if (t - at > DEDUPE_FOR) this.seen.delete(k)
    const keys = realtimeKeys(payload)
    if (keys.length === 0) return false
    const dup = keys.every((k) => this.seen.has(k.key))
    for (const k of keys) this.seen.set(k.key, t)
    return dup
  }
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s)
  } catch {
    return undefined
  }
}

// Nur die Art des Fehlers, keine Adresse (könnte Parameter enthalten)
function errName(e: unknown): string {
  const err = e as { name?: string; code?: string; cause?: { code?: string } }
  return err?.cause?.code || err?.code || err?.name || 'Fehler'
}
