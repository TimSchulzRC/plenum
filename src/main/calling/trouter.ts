// Trouter-Verbindung, so wie die Teams-Web-App sie öffnet: eine je Registrierung beim Registrar. Plenum braucht
// zwei je Konto, wie die Web-App: Anrufe (SkypeSpacesWeb, eingehende Anrufe und alle Rückrufe des Anrufdienstes
// an die callAgent-Adressen) und Chat (TeamsCDLWebWorker, Nachrichten, Tippen, Lesebestätigungen).
//
// Weg v4c der Trouter-Bibliothek der Web-App (Socket.io 0.9 über WebSocket):
//  1. WebSocket auf wss://<trouter>/v4/c?tc=…&timeout=40&epid=…&cor_id=…&con_num=… ohne Anmeldung.
//  2. Nach „1::“ schickt der Client user.authenticate mit dem Skype-Token (und den connectparams der letzten
//     Verbindung), der Server antwortet mit dem Ereignis trouter.connected: surl (Adresse dieses Endpunkts),
//     ccid, signierte connectparams. Dann surl beim Registrar eintragen.
//  3. Anfragen kommen als „3:::{id, method, url, headers, body}“ und bekommen „3:::{id, status, headers, body}“.
//     Ohne Antwort binnen 5 s antwortet Trouter selbst mit 504 und stellt erneut zu.
//  4. Lebenszeichen: „5:<n>+::{"name":"ping"}“ alle 30 s.
// Den Rückfall der Bibliothek über /v4/a mit Handshake hat Plenum nicht: Dessen Antwort war live unlesbar.
//
// Ohne Electron-Abhängigkeit: Netz, WebSocket und Uhr kommen von außen, damit node --test die Datei lädt.
// Tokens gehen nur an Hosts von Microsoft und nie ins Log.
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { mayReceiveTokens } from '../engine/hosts'

export const TROUTER_URL = 'wss://go.trouter.teams.microsoft.com/v4/c'
export const REGISTRAR_URL = 'https://teams.microsoft.com/registrar/prod/V2/registrations'

// Registrierung beim Registrar. product ist ua im tc-Parameter.
export interface TrouterApp {
  name: string
  appId: string
  templateKey: string
  product: string
  ttlS: number
}

// Anruf-Stack im Browser (notificationStack.incomingCalls in der Web-App)
export const CALLS_APP: TrouterApp = { name: 'Anruf-Trouter', appId: 'SkypeSpacesWeb', templateKey: 'SkypeSpacesWeb_2.6', product: 'SkypeSpaces', ttlS: 3600 }
// Chat-Dienst (CDL-Worker der Web-App)
export const CHAT_APP: TrouterApp = { name: 'Chat-Trouter', appId: 'TeamsCDLWebWorker', templateKey: 'TeamsCDLWebWorker_2.7', product: 'TeamsCDL', ttlS: 3600 }

// So viel früher erneuern (reregistrationTimeBeforeEndOfTtlInMs)
const RENEW_BEFORE = 5 * 60_000
const TROUTER_CLIENT_VERSION = '2026.42.01.1'
export const PING_EVERY = 30_000
export const DEAD_AFTER = 95_000
const SETUP_TIMEOUT = 30_000
const REFRESH_BEFORE = 5 * 60_000

// Kennung eines Endpunkts, gleich über Neustarts, ohne sie speichern zu müssen
export function stableEndpointId(seed: string): string {
  const h = createHash('sha256').update(seed).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export interface TrouterInfo {
  surl: string
  ccid?: string
  connectparams: Record<string, string>
}

export interface TrouterRequest {
  id: number
  method?: string
  url?: string
  headers?: Record<string, unknown>
  body?: string
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

// Argument von trouter.connected prüfen. Nur Adressen bei Microsoft, sonst null.
export function parseTrouterInfo(json: unknown): TrouterInfo | null {
  if (!isRecord(json) || typeof json.surl !== 'string' || !mayReceiveTokens(json.surl) || !isRecord(json.connectparams)) return null
  const connectparams: Record<string, string> = {}
  for (const [k, v] of Object.entries(json.connectparams)) if (typeof v === 'string' || typeof v === 'number') connectparams[k] = String(v)
  const surl = json.surl.endsWith('/') ? json.surl : `${json.surl}/`
  return { surl, ccid: typeof json.ccid === 'string' ? json.ccid : undefined, connectparams }
}

// Ablauf der signierten connectparams in ms, undefined wenn unbekannt
export function connectExpiry(info: TrouterInfo): number | undefined {
  const se = Number(info.connectparams.se)
  if (!Number.isFinite(se) || se <= 0) return undefined
  return se > 1e12 ? se : se * 1000
}

// Adresse für v4c: /v3/c (Konfiguration des Chat-Dienstes) und /v4/a werden zu /v4/c, https zu wss
export function v4cBase(base: string): string {
  return base
    .replace(/\/v3\/c\/?$/, '/v4/c')
    .replace(/\/v4\/a\b/, '/v4/c')
    .replace(/^https:\/\//, 'wss://')
    .replace(/^http:\/\//, 'ws://')
}

export function v4cUrl(base: string, o: { epid: string; product: string; clientVersion: string; conNum: string; corId: string; ccid?: string }): string {
  const q = new URLSearchParams()
  q.set('tc', JSON.stringify({ cv: TROUTER_CLIENT_VERSION, ua: o.product, hr: '', v: o.clientVersion }))
  q.set('timeout', '40')
  q.set('epid', o.epid)
  if (o.ccid) q.set('ccid', o.ccid)
  q.set('cor_id', o.corId)
  q.set('con_num', o.conNum)
  const b = v4cBase(base)
  return `${b}${b.includes('?') ? '&' : '?'}${q.toString()}`
}

export type Frame =
  | { type: 'disconnect' }
  | { type: 'connect' }
  | { type: 'heartbeat' }
  | { type: 'event'; name: string; args: unknown[] }
  | { type: 'request'; request: TrouterRequest }
  | { type: 'other' }

export function parseFrame(text: string): Frame {
  const m = /^(\d):([^:]*):([^:]*):?([\s\S]*)$/.exec(text)
  if (!m) return { type: 'other' }
  const [, type, , , data] = m
  if (type === '0') return { type: 'disconnect' }
  if (type === '1') return { type: 'connect' }
  if (type === '2') return { type: 'heartbeat' }
  const json = safeJson(data)
  if (type === '3' && isRecord(json) && typeof json.id === 'number') return { type: 'request', request: json as unknown as TrouterRequest }
  if (type === '5' && isRecord(json) && typeof json.name === 'string') return { type: 'event', name: json.name, args: Array.isArray(json.args) ? json.args : [] }
  return { type: 'other' }
}

export function header(headers: Record<string, unknown> | undefined, name: string): string | undefined {
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(headers ?? {})) if (k.toLowerCase() === lower && typeof v === 'string') return v
  return undefined
}

// Antwort auf eine Anfrage: MS-CV mit „.0“, trouter-request und trouter-is-broadcast unverändert zurück,
// trouter-client mit der Bearbeitungszeit. body: Text der Antwort (z. B. callAcceptanceAcknowledgement).
export function responseFrame(req: TrouterRequest, status = 200, tookMs = 0, body = '', extra: Record<string, string> = {}): string {
  const headers: Record<string, string> = { ...extra }
  const cv = header(req.headers, 'MS-CV')
  if (cv) headers['MS-CV'] = `${cv}.0`
  for (const k of ['trouter-request', 'trouter-is-broadcast']) {
    const v = header(req.headers, k)
    if (v) headers[k] = v
  }
  headers['trouter-client'] = JSON.stringify({ cd: Math.max(0, Math.round(tookMs)) })
  return `3:::${JSON.stringify({ id: req.id, status, headers, body })}`
}

export function authenticateFrame(skypeToken: string, connectparams?: Record<string, string>): string {
  const arg: Record<string, unknown> = { headers: { 'X-Skypetoken': skypeToken } }
  if (connectparams) arg.connectparams = connectparams
  return `5:::${JSON.stringify({ name: 'user.authenticate', args: [arg] })}`
}

export function eventFrame(n: number, name: string, arg?: unknown): string {
  return `5:${n}+::${JSON.stringify(arg === undefined ? { name } : { name, args: [arg] })}`
}

// Verlorene Ereignisse aus trouter.message_loss: [{tag, etag}]
export function droppedIndicators(arg: unknown): { tag: string; etag?: string }[] {
  const list = isRecord(arg) ? arg.droppedIndicators : undefined
  if (!Array.isArray(list)) return []
  return list.filter((d): d is { tag: string; etag?: unknown } => isRecord(d) && typeof d.tag === 'string').map((d) => (typeof d.etag === 'string' ? { tag: d.tag, etag: d.etag } : { tag: d.tag }))
}

export function registrationBody(app: TrouterApp, epid: string, surl: string, clientVersion: string): Record<string, unknown> {
  return {
    clientDescription: { appId: app.appId, aesKey: '', languageId: 'en-US', platform: 'chrome', templateKey: app.templateKey, platformUIVersion: clientVersion },
    registrationId: epid,
    nodeId: '',
    transports: { TROUTER: [{ context: '', path: surl, ttl: app.ttlS }] }
  }
}

// Körper einer Anfrage als Text, gzip-komprimierte (X-Microsoft-Skype-Content-Encoding) entpackt
export function decodeBody(req: TrouterRequest): string | undefined {
  if (typeof req.body !== 'string') return undefined
  if (header(req.headers, 'X-Microsoft-Skype-Content-Encoding')?.toLowerCase() !== 'gzip') return req.body
  try {
    return gunzipSync(Buffer.from(req.body, 'base64')).toString('utf8')
  } catch {
    return undefined
  }
}

// Wartezeit vor dem nächsten Versuch: ab 2 s verdoppelt bis 5 min, ±20 % gestreut
export class Backoff {
  private attempt = 0
  private readonly random: () => number
  constructor(random: () => number = Math.random) {
    this.random = random
  }
  get attempts(): number {
    return this.attempt
  }
  next(): number {
    const base = Math.min(5 * 60_000, 2_000 * 2 ** this.attempt)
    this.attempt++
    return Math.round(base * (0.8 + 0.4 * this.random()))
  }
  reset(): void {
    this.attempt = 0
  }
}

export interface SocketLike {
  send(data: string): void
  close(code?: number, reason?: string): void
  onopen: (() => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onclose: ((ev: { code?: number }) => void) | null
  onerror: ((ev: unknown) => void) | null
}

// WebSocket von Node (undici) im Hauptprozess: Er kann Kopfzeilen beim Aufbau, der des Browsers nicht
export function openSocket(url: string, headers: Record<string, string>): SocketLike {
  return new WebSocket(url, { headers } as unknown as string[]) as unknown as SocketLike
}

export interface HttpResult {
  status: number
  text: string
}

// Antwort des Empfängers auf eine Anfrage. Ohne Rückgabe: 200 ohne Körper.
export interface RequestReply {
  status: number
  body?: string
}

export interface TrouterDeps {
  app: TrouterApp
  epid: string
  skypeToken(): string | undefined
  clientVersion(): string
  trouterUrl?: () => string | undefined
  registrarUrl?: () => string | undefined
  http(url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<HttpResult>
  socket(url: string, headers: Record<string, string>): SocketLike
  // Jede Anfrage einmal. Die Antwort geht sofort zurück, daher synchron.
  onRequest(req: TrouterRequest, body: string | undefined): RequestReply | void
  // Registriert (surl ist die Basis der callAgent-Adressen) oder nicht mehr
  onUp?(surl: string | undefined): void
  // Ereignisse können fehlen: wieder verbunden oder der Server meldet verlorene
  onGap?(): void
  log(line: string): void
  userAgent?: string
  now?: () => number
  random?: () => number
}

type Stage = 'token' | 'timeout' | 'socket' | 'closed' | 'connected' | 'register' | 'dead'

class Conn {
  socket?: SocketLike
  info?: TrouterInfo
  // Was der Server während des Aufbaus geschickt hat (nur Rahmenarten und Ereignisnamen), fürs Log
  seen: string[] = []
  registered = false
  // Server meldete vor der Registrierung verlorene Ereignisse
  lost = false
  closed = false
  lastFrameAt = 0
  ackNo = 1
  timers: ReturnType<typeof setTimeout>[] = []
  readonly no: number
  constructor(no: number) {
    this.no = no
  }
}

export class Trouter {
  private running = false
  private suspended = false
  private current?: Conn
  private next?: Conn
  private conNo = 0
  private retryTimer?: ReturnType<typeof setTimeout>
  private everUp = false
  private lastFailure?: Stage
  // Von der letzten Verbindung, für user.authenticate und ccid beim nächsten Aufbau
  private lastParams?: TrouterInfo
  private readonly corId: string
  private readonly backoff: Backoff
  private readonly now: () => number
  private readonly startedAt: number
  private readonly name: string
  private readonly deps: TrouterDeps

  constructor(deps: TrouterDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.backoff = new Backoff(deps.random)
    this.startedAt = this.now()
    this.corId = randomId(deps.random ?? Math.random)
    this.name = deps.app.name
  }

  get up(): boolean {
    return !!this.current?.registered && !this.current.closed
  }

  // Basis der callAgent-Adressen, solange registriert
  get surl(): string | undefined {
    return this.up ? this.current?.info?.surl : undefined
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.suspended = false
    this.backoff.reset()
    this.open(false)
  }

  async stop(): Promise<void> {
    if (!this.running) return
    this.running = false
    clearTimeout(this.retryTimer)
    this.halt()
    if (this.everUp) await this.unregister()
  }

  suspend(): void {
    if (!this.running || this.suspended) return
    this.suspended = true
    clearTimeout(this.retryTimer)
    this.halt()
  }

  // Nach dem Aufwachen: gleich neu verbinden, nicht erst nach dem Backoff
  resume(): void {
    if (!this.running) return
    const was = this.suspended
    this.suspended = false
    this.backoff.reset()
    if (!was && this.current) return
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => this.open(false), 1_000)
  }

  // Token ist (wieder) da: Wartet der Client darauf, jetzt verbinden
  tokensChanged(): void {
    if (!this.running || this.suspended || this.current || this.next || this.lastFailure !== 'token') return
    clearTimeout(this.retryTimer)
    this.open(false)
  }

  private halt(): void {
    this.drop(this.next)
    this.drop(this.current)
    this.next = this.current = undefined
    this.deps.onUp?.(undefined)
  }

  private fail(conn: Conn, stage: Stage, detail?: string): void {
    if (conn.closed) return
    const wasCurrent = conn === this.current
    const wasNext = conn === this.next
    this.drop(conn)
    // Eine ausgemusterte alte Verbindung nach dem Wechsel: nichts weiter zu tun
    if (!wasCurrent && !wasNext) return
    this.lastFailure = stage
    if (!conn.registered && conn.seen.length && (stage === 'timeout' || stage === 'closed' || stage === 'socket')) {
      detail = `${detail ? `${detail}, ` : ''}gesehen: ${conn.seen.join(' ')}`
    }
    if (wasNext) this.next = undefined
    if (wasCurrent) {
      this.current = undefined
      this.deps.onUp?.(undefined)
    }
    if (!this.running || this.suspended) return
    // Ersatzverbindung gescheitert, die alte läuft noch: Wechsel später erneut versuchen
    if (wasNext && this.current) return this.later(this.current, () => this.open(true), 60_000)
    if (this.current || this.next) return
    const wait = this.backoff.next()
    if (this.backoff.attempts <= 3 || this.backoff.attempts % 10 === 0) {
      this.deps.log(`${this.name}: ${stage}${detail ? ` (${detail})` : ''}, neuer Versuch in ${Math.round(wait / 1000)} s`)
    }
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => this.open(false), wait)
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
    if (!s) return
    s.onopen = s.onmessage = s.onclose = s.onerror = null
    try {
      s.close(1000)
    } catch {
      /* schon zu */
    }
  }

  // planned: Wechsel vor Ablauf der connectparams, die alte Verbindung bleibt bis zur Registrierung offen
  private open(planned: boolean): void {
    if (!this.running || this.suspended) return
    if (planned ? this.next : this.current) return
    const conn = new Conn(++this.conNo)
    if (planned) this.next = conn
    else this.current = conn
    this.later(conn, () => this.fail(conn, 'timeout'), SETUP_TIMEOUT)
    if (!this.deps.skypeToken()) return this.fail(conn, 'token', 'kein Skype-Token')
    const configured = this.deps.trouterUrl?.()
    const base = configured && mayReceiveTokens(configured) ? configured : TROUTER_URL
    const prev = this.lastParams
    const url = v4cUrl(base, { epid: this.deps.epid, product: this.deps.app.product, clientVersion: this.deps.clientVersion(), conNum: `${this.startedAt}_${conn.no}`, corId: this.corId, ccid: prev?.ccid })
    let socket: SocketLike
    try {
      const headers: Record<string, string> = { Origin: 'https://teams.microsoft.com' }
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
    if (!conn.registered && conn.seen.length < 8) conn.seen.push(f.type === 'event' ? `ev:${/^[\w.-]{1,40}$/.test(f.name) ? f.name : '?'}` : f.type)
    switch (f.type) {
      case 'connect':
        return this.authenticate(conn)
      case 'heartbeat':
        return this.send(conn, '2::')
      case 'disconnect':
        return this.fail(conn, 'closed', 'Server')
      case 'request':
        return this.onRequest(conn, f.request)
      case 'event':
        if (f.name === 'trouter.connected') return this.onTrouterConnected(conn, f.args[0])
        // Wie die Web-App: verlorene Ereignisse als verarbeitet bestätigen, sonst meldet der Server sie erneut
        if (f.name === 'trouter.message_loss') {
          const dropped = droppedIndicators(f.args[0])
          if (dropped.length) this.send(conn, eventFrame(conn.ackNo++, 'trouter.processed_message_loss', { droppedIndicators: dropped }))
          if (dropped.length && conn.registered) this.deps.onGap?.()
          else if (dropped.length) conn.lost = true
        }
    }
  }

  private authenticate(conn: Conn): void {
    const skype = this.deps.skypeToken()
    if (!skype) return this.fail(conn, 'token', 'kein Skype-Token')
    // connectparams der letzten Verbindung nur, solange sie noch mindestens eine Stunde gelten (wie die Web-App)
    const prev = this.lastParams
    const exp = prev ? connectExpiry(prev) : undefined
    this.send(conn, authenticateFrame(skype, prev && exp && exp > this.now() + 3_600_000 ? prev.connectparams : undefined))
  }

  private onTrouterConnected(conn: Conn, arg: unknown): void {
    if (conn.info) return
    const info = parseTrouterInfo(arg)
    if (!info) return this.fail(conn, 'connected', 'Antwort unlesbar')
    conn.info = info
    this.lastParams = info
    void this.onConnected(conn, info)
  }

  private async onConnected(conn: Conn, info: TrouterInfo): Promise<void> {
    const ok = await this.register(conn)
    if (!ok || conn.closed) return
    conn.registered = true
    for (const t of conn.timers.splice(0)) clearTimeout(t)
    const tick = (): void => {
      if (conn.closed) return
      if (this.now() - conn.lastFrameAt > DEAD_AFTER) return this.fail(conn, 'dead')
      this.send(conn, eventFrame(conn.ackNo++, 'ping'))
      this.later(conn, tick, PING_EVERY)
    }
    this.later(conn, tick, PING_EVERY)
    const renewEvery = this.deps.app.ttlS * 1000 - RENEW_BEFORE
    const renew = (): void => {
      if (conn.closed) return
      void this.register(conn)
      this.later(conn, renew, renewEvery)
    }
    this.later(conn, renew, renewEvery)
    const exp = connectExpiry(info)
    if (exp) this.later(conn, () => this.open(true), Math.max(60_000, exp - REFRESH_BEFORE - this.now()))

    const old = this.current !== conn ? this.current : undefined
    if (conn === this.next) {
      this.next = undefined
      this.current = conn
      if (old) setTimeout(() => this.drop(old), 3_000)
    } else {
      this.backoff.reset()
      this.deps.log(this.everUp ? `${this.name}: wieder verbunden` : `${this.name}: verbunden und registriert`)
    }
    // Bis zur Registrierung kann etwas gefehlt haben (erster Aufbau, Neuaufbau, alte Verbindung beim Wechsel weg,
    // verlorene Ereignisse gemeldet)
    if (!old || conn.lost) this.deps.onGap?.()
    this.everUp = true
    this.lastFailure = undefined
    this.deps.onUp?.(info.surl)
  }

  private registrar(): string {
    const url = this.deps.registrarUrl?.()
    return url && mayReceiveTokens(url) ? url : REGISTRAR_URL
  }

  private async register(conn: Conn): Promise<boolean> {
    // Scheitert auch das Erneuern, neu verbinden: Sonst liefe die Registrierung ab und nichts käme mehr an
    const skype = this.deps.skypeToken()
    if (!skype || !conn.info) {
      this.fail(conn, 'token', 'Token fehlt beim Registrieren')
      return false
    }
    try {
      const res = await this.deps.http(this.registrar(), {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/javascript', 'X-Skypetoken': skype },
        body: JSON.stringify(registrationBody(this.deps.app, this.deps.epid, conn.info.surl, this.deps.clientVersion()))
      })
      if (res.status >= 200 && res.status < 300) return true
      this.fail(conn, 'register', `HTTP ${res.status}`)
    } catch (e) {
      this.fail(conn, 'register', errName(e))
    }
    return false
  }

  private async unregister(): Promise<void> {
    const skype = this.deps.skypeToken()
    if (!skype) return
    try {
      const res = await this.deps.http(`${this.registrar()}/${encodeURIComponent(this.deps.epid)}`, { method: 'DELETE', headers: { 'X-Skypetoken': skype, accept: 'application/json, text/javascript' } })
      this.deps.log(`${this.name}: abgemeldet (HTTP ${res.status})`)
    } catch (e) {
      this.deps.log(`${this.name}: Abmelden gescheitert (${errName(e)})`)
    }
  }

  private onRequest(conn: Conn, req: TrouterRequest): void {
    const t0 = this.now()
    let reply: RequestReply | void
    try {
      reply = this.deps.onRequest(req, decodeBody(req))
    } catch (e) {
      this.deps.log(`${this.name}: Fehler beim Bearbeiten (${errName(e)})`)
      reply = { status: 500 }
    }
    const status = reply?.status ?? 200
    const body = reply?.body ?? ''
    this.send(conn, responseFrame(req, status, this.now() - t0, body, body ? { 'Content-Type': 'application/json' } : {}))
  }
}

function randomId(random: () => number): string {
  const hex = Array.from({ length: 32 }, () => Math.floor(random() * 16).toString(16)).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s)
  } catch {
    return undefined
  }
}

// Nur die Art des Fehlers, keine Adresse
export function errName(e: unknown): string {
  const err = e as { name?: string; code?: string; cause?: { code?: string } }
  return err?.cause?.code || err?.code || err?.name || 'Fehler'
}
