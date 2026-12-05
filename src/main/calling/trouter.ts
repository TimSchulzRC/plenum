/* eslint-disable @typescript-eslint/no-explicit-any */
// Trouter-Verbindung für Anrufe, so wie der Anruf-Stack der Teams-Web-App sie öffnet (eigene Verbindung neben
// der des Chat-Dienstes, registriert als SkypeSpacesWeb). Über sie kommen eingehende Anrufe (evt 107) und alle
// Rückrufe des Anrufdienstes an die callAgent-Adressen, die Plenum in seinen Anfragen angibt.
//
// Zwei Wege wie in der Trouter-Bibliothek der Web-App (Socket.io 0.9 über WebSocket):
//  v4c (Standard mit Skype-Token): WebSocket direkt auf wss://<trouter>/v4/c?tc=…&timeout=40&epid=…&cor_id=…&con_num=…
//     ohne Anmeldung und ohne Handshake. Nach „1::“ schickt der Client user.authenticate mit dem Skype-Token
//     (und den connectparams der letzten Verbindung), der Server antwortet mit dem Ereignis trouter.connected:
//     surl (Adresse dieses Endpunkts), ccid, signierte connectparams. Dann surl beim Registrar eintragen.
//  v4a (Rückfall, wenn der WebSocket von v4c scheitert):
//   1. POST <trouter>/v4/a?epid=…&tc=… mit X-Skypetoken: socketio, surl, ccid, connectparams.
//   2. GET <socketio>socket.io/1/?<connectparams>&v=v4&tc=…&epid=…&auth=true&timeout=40 liefert die Sitzungs-ID.
//   3. WebSocket auf <socketio>socket.io/1/websocket/<Sitzung>?<dieselbe Abfrage>.
//   4. Server sendet „1::“, Client meldet sich mit user.authenticate an und registriert surl beim Registrar.
//  Danach für beide:
//  5. Anfragen kommen als „3:::{id, method, url, headers, body}“ und bekommen „3:::{id, status, headers, body}“.
//     Ohne Antwort binnen 5 s antwortet Trouter selbst mit 504 und stellt erneut zu.
//  6. Lebenszeichen: „5:<n>+::{"name":"ping"}“ alle 30 s.
//
// Ohne Electron-Abhängigkeit: Netz, WebSocket und Uhr kommen von außen, damit node --test die Datei lädt.
// Tokens gehen nur an Hosts von Microsoft und nie ins Log.
import { gunzipSync } from 'node:zlib'
import { mayReceiveTokens } from '../engine/hosts'

export const CALLS_TROUTER_URL = 'https://go.trouter.teams.microsoft.com/v4/a'
export type TrouterProtocol = 'v4c' | 'v4a'
export const CALLS_REGISTRAR_URL = 'https://teams.microsoft.com/registrar/prod/V2/registrations'
// Registrierung des Anruf-Stacks im Browser (notificationStack.incomingCalls in der Web-App)
export const CALLS_APP_ID = 'SkypeSpacesWeb'
export const CALLS_TEMPLATE = 'SkypeSpacesWeb_2.6'
export const CALLS_PRODUCT = 'SkypeSpaces'
export const REGISTRATION_TTL_S = 3600
// So viel früher erneuern (reregistrationTimeBeforeEndOfTtlInMs)
const RENEW_BEFORE = 5 * 60_000
const TROUTER_CLIENT_VERSION = '2026.42.01.1'
export const PING_EVERY = 30_000
export const DEAD_AFTER = 95_000
const SETUP_TIMEOUT = 30_000
const REFRESH_BEFORE = 5 * 60_000

export interface TrouterInfo {
  socketio: string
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

// Antwort von /v4/a prüfen. Nur Adressen bei Microsoft, sonst null.
export function parseTrouterInfo(json: any): TrouterInfo | null {
  if (!json || typeof json !== 'object') return null
  const socketio = typeof json.socketio === 'string' ? json.socketio : 'https://go.trouter.teams.microsoft.com/'
  const surl = json.surl
  if (typeof surl !== 'string' || !mayReceiveTokens(socketio) || !mayReceiveTokens(surl)) return null
  const cp = json.connectparams
  if (!cp || typeof cp !== 'object') return null
  const connectparams: Record<string, string> = {}
  for (const [k, v] of Object.entries(cp)) if (typeof v === 'string' || typeof v === 'number') connectparams[k] = String(v)
  return { socketio: socketio.endsWith('/') ? socketio : `${socketio}/`, surl: surl.endsWith('/') ? surl : `${surl}/`, ccid: typeof json.ccid === 'string' ? json.ccid : undefined, connectparams }
}

// Ablauf der signierten connectparams in ms, undefined wenn unbekannt
export function connectExpiry(info: TrouterInfo): number | undefined {
  const se = Number(info.connectparams.se)
  if (!Number.isFinite(se) || se <= 0) return undefined
  return se > 1e12 ? se : se * 1000
}

function clientInfo(clientVersion: string): string {
  return JSON.stringify({ cv: TROUTER_CLIENT_VERSION, ua: CALLS_PRODUCT, hr: '', v: clientVersion })
}

export function allocateUrl(base: string, epid: string, clientVersion: string): string {
  const q = new URLSearchParams({ epid, tc: clientInfo(clientVersion) })
  return `${base}${base.includes('?') ? '&' : '?'}${q.toString()}`
}

export function connectQuery(info: TrouterInfo, epid: string, clientVersion: string, conNum: string): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(info.connectparams)) q.set(k, v)
  q.set('v', 'v4')
  q.set('tc', clientInfo(clientVersion))
  q.set('timeout', '40')
  q.set('auth', 'true')
  q.set('epid', epid)
  if (info.ccid) q.set('ccid', info.ccid)
  q.set('con_num', conNum)
  return q.toString()
}

// Adresse für v4c: /v3/c (Konfiguration des Chat-Dienstes) und /v4/a werden zu /v4/c, https zu wss
export function v4cBase(base: string): string {
  return base
    .replace(/\/v3\/c\/?$/, '/v4/c')
    .replace(/\/v4\/a\b/, '/v4/c')
    .replace(/^https:\/\//, 'wss://')
    .replace(/^http:\/\//, 'ws://')
}

export function v4cUrl(base: string, epid: string, clientVersion: string, conNum: string, corId: string, ccid?: string): string {
  const q = new URLSearchParams()
  q.set('tc', clientInfo(clientVersion))
  q.set('timeout', '40')
  q.set('epid', epid)
  if (ccid) q.set('ccid', ccid)
  q.set('cor_id', corId)
  q.set('con_num', conNum)
  const b = v4cBase(base)
  return `${b}${b.includes('?') ? '&' : '?'}${q.toString()}`
}

export function handshakeUrl(info: TrouterInfo, query: string): string {
  return `${info.socketio}socket.io/1/?${query}`
}

export function websocketUrl(info: TrouterInfo, sessionId: string, query: string): string {
  return `${info.socketio.replace(/^http/, 'ws')}socket.io/1/websocket/${encodeURIComponent(sessionId)}?${query}`
}

export function parseHandshake(text: string): { sessionId: string } | null {
  const parts = text.trim().split(':')
  if (parts.length < 2 || !/^[\w.-]+$/.test(parts[0])) return null
  if (parts[3] !== undefined && !parts[3].split(',').includes('websocket')) return null
  return { sessionId: parts[0] }
}

// Aufbau einer unlesbaren Handshake-Antwort fürs Log, ohne Inhalt
export function handshakeShape(text: string): string {
  const t = (text ?? '').trim()
  const parts = t.split(':')
  const json = /^[[{]/.test(t)
  return `${t.length} Zeichen, ${parts.length} Teile, Sitzung lesbar ${/^[\w.-]+$/.test(parts[0] ?? '')}, websocket ${t.includes('websocket')}, JSON ${json}, HTML ${/^</.test(t)}`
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
  if (type === '3') {
    const req = safeJson(data)
    return req && typeof req === 'object' && typeof req.id === 'number' ? { type: 'request', request: req as TrouterRequest } : { type: 'other' }
  }
  if (type === '5') {
    const ev = safeJson(data)
    return ev && typeof ev.name === 'string' ? { type: 'event', name: ev.name, args: Array.isArray(ev.args) ? ev.args : [] } : { type: 'other' }
  }
  return { type: 'other' }
}

export function header(headers: Record<string, unknown> | undefined, name: string): string | undefined {
  if (!headers) return undefined
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === lower && typeof v === 'string') return v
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
  const list = (arg as { droppedIndicators?: unknown })?.droppedIndicators
  if (!Array.isArray(list)) return []
  return list.filter((d) => d && typeof d === 'object' && typeof d.tag === 'string').map((d) => (typeof d.etag === 'string' ? { tag: d.tag, etag: d.etag } : { tag: d.tag }))
}

export function registrationBody(epid: string, surl: string, clientVersion: string, platform = 'chrome', languageId = 'en-US'): Record<string, unknown> {
  return {
    clientDescription: { appId: CALLS_APP_ID, aesKey: '', languageId, platform, templateKey: CALLS_TEMPLATE, platformUIVersion: clientVersion },
    registrationId: epid,
    nodeId: '',
    transports: { TROUTER: [{ context: '', path: surl, ttl: REGISTRATION_TTL_S }] }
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

export interface HttpResult {
  status: number
  text: string
}

// Antwort des Empfängers auf eine Anfrage. Ohne Rückgabe: 200 ohne Körper.
export interface RequestReply {
  status: number
  body?: string
}

export interface CallsTrouterDeps {
  epid: string
  skypeToken(): string | undefined
  clientVersion(): string
  trouterUrl?: () => string | undefined
  registrarUrl?: () => string | undefined
  // Erster Weg, Standard v4c wie die Web-App mit Skype-Token
  protocol?: TrouterProtocol
  http(url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<HttpResult>
  socket(url: string, headers: Record<string, string>): SocketLike
  // Jede Anfrage einmal. Die Antwort geht sofort zurück, daher synchron.
  onRequest(req: TrouterRequest, body: string | undefined): RequestReply | void
  // Registriert (surl ist die Basis der callAgent-Adressen) oder nicht mehr
  onUp?(surl: string | undefined): void
  log(line: string): void
  userAgent?: string
  now?: () => number
  random?: () => number
}

class Conn {
  socket?: SocketLike
  info?: TrouterInfo
  proto: TrouterProtocol = 'v4c'
  // Was der Server während des Aufbaus geschickt hat (nur Rahmenarten und Ereignisnamen), fürs Log
  seen: string[] = []
  registered = false
  closed = false
  lastFrameAt = 0
  ackNo = 1
  timers: ReturnType<typeof setTimeout>[] = []
  readonly no: number
  constructor(no: number) {
    this.no = no
  }
}

export class CallsTrouter {
  private running = false
  private suspended = false
  private current?: Conn
  private next?: Conn
  private conNo = 0
  private retryTimer?: ReturnType<typeof setTimeout>
  private everUp = false
  private lastFailure?: string
  // Nächster Versuch über v4a, weil der WebSocket von v4c beim Aufbau scheiterte (wie fallbackReason in der Web-App)
  private fallback = false
  // Von der letzten v4c-Verbindung, für user.authenticate und ccid beim nächsten Aufbau
  private lastParams?: TrouterInfo
  private readonly corId: string
  private readonly backoff: Backoff
  private readonly now: () => number
  private readonly startedAt: number
  private readonly deps: CallsTrouterDeps

  constructor(deps: CallsTrouterDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.backoff = new Backoff(deps.random)
    this.startedAt = this.now()
    this.corId = randomId(deps.random ?? Math.random)
  }

  get epid(): string {
    return this.deps.epid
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
    void this.open(false)
  }

  async stop(): Promise<void> {
    if (!this.running) return
    this.running = false
    clearTimeout(this.retryTimer)
    const wasUp = this.everUp
    this.drop(this.next)
    this.drop(this.current)
    this.next = this.current = undefined
    this.deps.onUp?.(undefined)
    if (wasUp) await this.unregister()
  }

  suspend(): void {
    if (!this.running || this.suspended) return
    this.suspended = true
    clearTimeout(this.retryTimer)
    this.drop(this.next)
    this.drop(this.current)
    this.next = this.current = undefined
    this.deps.onUp?.(undefined)
  }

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

  // Token ist (wieder) da: Wartet der Client darauf, jetzt verbinden
  tokensChanged(): void {
    if (!this.running || this.suspended || this.current || this.next || this.lastFailure !== 'token') return
    clearTimeout(this.retryTimer)
    void this.open(false)
  }

  private fail(conn: Conn, stage: string, detail?: string): void {
    if (conn.closed) return
    const wasCurrent = conn === this.current
    const wasNext = conn === this.next
    // Eine ausgemusterte alte Verbindung nach dem Wechsel: nichts weiter zu tun
    if (!wasCurrent && !wasNext) {
      this.drop(conn)
      return
    }
    this.lastFailure = stage
    // v4c kam nicht hoch: nächster Versuch über v4a, danach wieder v4c
    if (conn.proto === 'v4c' && !conn.registered && stage !== 'token') this.fallback = true
    if (!conn.registered && conn.seen.length && (stage === 'timeout' || stage === 'closed' || stage === 'socket')) {
      detail = `${detail ? `${detail}, ` : ''}gesehen: ${conn.seen.join(' ')}`
    }
    this.drop(conn)
    if (wasNext) this.next = undefined
    if (wasCurrent) {
      this.current = undefined
      this.deps.onUp?.(undefined)
    }
    if (!this.running || this.suspended) return
    // Ersatzverbindung gescheitert, die alte läuft noch: Wechsel später erneut versuchen
    if (wasNext && this.current) {
      this.later(this.current, () => void this.open(true), 60_000)
      return
    }
    if (this.current || this.next) return
    const wait = this.backoff.next()
    if (this.backoff.attempts <= 3 || this.backoff.attempts % 10 === 0) {
      this.deps.log(`Anruf-Trouter (${conn.proto}): ${stage}${detail ? ` (${detail})` : ''}, neuer Versuch in ${Math.round(wait / 1000)} s`)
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

  private async open(planned: boolean): Promise<void> {
    if (!this.running || this.suspended) return
    if (planned ? this.next : this.current) return
    const conn = new Conn(++this.conNo)
    if (planned) this.next = conn
    else this.current = conn
    this.later(conn, () => this.fail(conn, 'timeout'), SETUP_TIMEOUT)
    const skype = this.deps.skypeToken()
    if (!skype) return this.fail(conn, 'token', 'kein Skype-Token')
    const version = this.deps.clientVersion()
    let base = this.deps.trouterUrl?.() || CALLS_TROUTER_URL
    base = base.replace(/\/v3\/c\/?$/, '/v4/a')
    if (!mayReceiveTokens(base)) base = CALLS_TROUTER_URL
    conn.proto = this.fallback ? 'v4a' : (this.deps.protocol ?? 'v4c')
    this.fallback = false
    if (conn.proto === 'v4c') return this.openV4c(conn, base, version)

    let info: TrouterInfo | null = null
    try {
      const res = await this.deps.http(allocateUrl(base, this.epid, version), { method: 'POST', headers: { 'X-Skypetoken': skype, 'Content-Type': 'text/plain' } })
      if (conn.closed) return
      if (res.status < 200 || res.status >= 300) return this.fail(conn, 'info', `HTTP ${res.status}`)
      info = parseTrouterInfo(safeJson(res.text))
    } catch (e) {
      return this.fail(conn, 'info', errName(e))
    }
    if (!info) return this.fail(conn, 'info', 'Antwort unlesbar')
    conn.info = info

    const query = connectQuery(info, this.epid, version, `${this.startedAt}_${conn.no}`)
    let sessionId: string
    try {
      const res = await this.deps.http(handshakeUrl(info, query), { method: 'GET', headers: { 'X-Skypetoken': skype, accept: '*/*' } })
      if (conn.closed) return
      const ok = res.status >= 200 && res.status < 300
      const hs = ok ? parseHandshake(res.text) : null
      if (!hs) return this.fail(conn, 'handshake', ok ? `HTTP ${res.status}, ${handshakeShape(res.text)}` : `HTTP ${res.status}`)
      sessionId = hs.sessionId
    } catch (e) {
      return this.fail(conn, 'handshake', errName(e))
    }

    const url = websocketUrl(info, sessionId, query)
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

  // v4c: WebSocket ohne Anmeldung, die Anmeldung folgt nach „1::“ als Ereignis
  private openV4c(conn: Conn, base: string, version: string): void {
    const prev = this.lastParams
    const url = v4cUrl(base, this.epid, version, `${this.startedAt}_${conn.no}`, this.corId, prev?.ccid)
    if (!mayReceiveTokens(url.replace(/^ws/, 'http'))) return this.fail(conn, 'socket', 'fremder Host')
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
    if (f.type === 'connect') return conn.proto === 'v4c' ? this.authenticateV4c(conn) : void this.onConnected(conn)
    if (f.type === 'event' && f.name === 'trouter.connected') return this.onTrouterConnected(conn, f.args[0])
    if (f.type === 'heartbeat') return this.send(conn, '2::')
    if (f.type === 'disconnect') return this.fail(conn, 'closed', 'Server')
    if (f.type === 'request') return this.onRequest(conn, f.request)
    // Wie die Web-App: verlorene Ereignisse als verarbeitet bestätigen, sonst meldet der Server sie erneut.
    // Einen Abgleich braucht der Anruf-Stack nicht, laufende Anrufe erneuern ihre Rückrufe selbst.
    if (f.type === 'event' && f.name === 'trouter.message_loss') {
      const dropped = droppedIndicators(f.args[0])
      this.deps.log(`Anruf-Trouter: Server meldet verlorene Ereignisse (${dropped.length})`)
      if (dropped.length) this.send(conn, eventFrame(conn.ackNo++, 'trouter.processed_message_loss', { droppedIndicators: dropped }))
    }
  }

  private authenticateV4c(conn: Conn): void {
    const skype = this.deps.skypeToken()
    if (!skype) return this.fail(conn, 'token', 'kein Skype-Token')
    // connectparams der letzten Verbindung nur, solange sie noch mindestens eine Stunde gelten (wie die Web-App)
    const prev = this.lastParams
    const exp = prev ? connectExpiry(prev) : undefined
    this.send(conn, authenticateFrame(skype, prev && exp && exp > this.now() + 3_600_000 ? prev.connectparams : undefined))
  }

  // trouter.connected: bei v4c die Adresse dieses Endpunkts, bei v4a nur neue connectparams
  private onTrouterConnected(conn: Conn, arg: unknown): void {
    const info = parseTrouterInfo(arg)
    if (conn.proto !== 'v4c') {
      if (info && conn.info) conn.info = { ...conn.info, connectparams: info.connectparams, ccid: info.ccid ?? conn.info.ccid }
      return
    }
    if (conn.info) return
    if (!info) return this.fail(conn, 'connected', 'Antwort unlesbar')
    conn.info = info
    this.lastParams = info
    void this.onConnected(conn)
  }

  private async onConnected(conn: Conn): Promise<void> {
    const skype = this.deps.skypeToken()
    if (!skype || !conn.info) return this.fail(conn, 'token', 'kein Skype-Token')
    if (conn.proto === 'v4a') this.send(conn, authenticateFrame(skype, conn.info.connectparams))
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
    const renew = (): void => {
      if (conn.closed) return
      void this.register(conn)
      this.later(conn, renew, REGISTRATION_TTL_S * 1000 - RENEW_BEFORE)
    }
    this.later(conn, renew, REGISTRATION_TTL_S * 1000 - RENEW_BEFORE)
    const exp = connectExpiry(conn.info)
    if (exp) this.later(conn, () => void this.open(true), Math.max(60_000, exp - REFRESH_BEFORE - this.now()))

    const old = this.current !== conn ? this.current : undefined
    if (conn === this.next) {
      this.next = undefined
      this.current = conn
      if (old) setTimeout(() => this.drop(old), 3_000)
    } else {
      this.backoff.reset()
      this.deps.log(this.everUp ? 'Anruf-Trouter: wieder verbunden' : 'Anruf-Trouter: verbunden und registriert')
    }
    this.everUp = true
    this.lastFailure = undefined
    this.deps.onUp?.(conn.info.surl)
  }

  private registrar(): string {
    const url = this.deps.registrarUrl?.()
    return url && mayReceiveTokens(url) ? url : CALLS_REGISTRAR_URL
  }

  private async register(conn: Conn): Promise<boolean> {
    const skype = this.deps.skypeToken()
    if (!skype || !conn.info) {
      if (!conn.registered) this.fail(conn, 'token', 'Token fehlt beim Registrieren')
      return false
    }
    try {
      const res = await this.deps.http(this.registrar(), {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/javascript', 'X-Skypetoken': skype },
        body: JSON.stringify(registrationBody(this.epid, conn.info.surl, this.deps.clientVersion()))
      })
      if (res.status >= 200 && res.status < 300) return true
      if (!conn.registered) this.fail(conn, 'register', `HTTP ${res.status}`)
      else this.deps.log(`Anruf-Trouter: Erneuern der Registrierung HTTP ${res.status}`)
      return false
    } catch (e) {
      if (!conn.registered) this.fail(conn, 'register', errName(e))
      return false
    }
  }

  private async unregister(): Promise<void> {
    const skype = this.deps.skypeToken()
    if (!skype) return
    try {
      const res = await this.deps.http(`${this.registrar()}/${encodeURIComponent(this.epid)}`, { method: 'DELETE', headers: { 'X-Skypetoken': skype, accept: 'application/json, text/javascript' } })
      this.deps.log(`Anruf-Trouter: abgemeldet (HTTP ${res.status})`)
    } catch (e) {
      this.deps.log(`Anruf-Trouter: Abmelden gescheitert (${errName(e)})`)
    }
  }

  private onRequest(conn: Conn, req: TrouterRequest): void {
    const t0 = this.now()
    let reply: RequestReply | void
    try {
      reply = this.deps.onRequest(req, decodeBody(req))
    } catch (e) {
      this.deps.log(`Anruf-Trouter: Fehler beim Bearbeiten (${errName(e)})`)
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

function safeJson(s: string): any {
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
