/* eslint-disable @typescript-eslint/no-explicit-any */
// Anrufe eines Kontos ohne Web-App: eigener Trouter für Anrufe (SkypeSpacesWeb), Verteilung der Rückrufe
// an die laufenden Sitzungen und eingehende Anrufe aus den Pushes. Netz, WebSocket und Tokens kommen von
// außen (calls.ts), damit die Tests sie ersetzen können.
//
// Tokens gehen nur an Hosts von Microsoft (mayReceiveTokens) und nie ins Log.
import { mayReceiveTokens } from '../engine/hosts'
import { CALLS_APP, header, Trouter, type RequestReply, type SocketLike, type TrouterRequest } from './trouter'
import { ACTIVE_CALL_EVENTS, DEFAULT_CONVERSATION_SERVICE, INCOMING_CALL_EVENTS, decodePush, parseIncoming, requestHeaders, sessionOfUrl, type IncomingInvite, type LocalParticipant } from './ngc'
import { CallSession, type HttpReply, type SessionDeps, type SessionKind } from './session'

export interface CallingUrls {
  conversationService?: string
  trouter?: string
  registrar?: string
}

export interface FetchInit {
  method: string
  headers: Record<string, string>
  body?: string
  timeout?: number
}

export interface CallingEngineDeps {
  accountId: string
  // Kennung dieses Endpunkts beim Registrar (bleibt je Konto gleich)
  epid: string
  skypeToken(): string | undefined
  clientVersion(): string
  // Wert für X-Microsoft-Skype-Client
  clientInfo(): string
  urls(): CallingUrls
  fetch(url: string, init: FetchInit): Promise<{ status: number; text: string }>
  socket(url: string, headers: Record<string, string>): SocketLike
  log(line: string): void
  onIncoming(invite: IncomingInvite): void
  onUp?(up: boolean): void
  userAgent?: string
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

// Wiederholungen wie die Web-App: nach 200 ms, 1 s und 5 s, höchstens vier Versuche
const RETRY_DELAYS = [200, 1000, 5000]
const ATTEMPT_TIMEOUT = 15_000

function retriable(status: number): boolean {
  return status === 0 || status === 429 || status >= 500
}

function parseJson(text: string): any {
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export class CallingEngine {
  readonly sessions = new Map<string, CallSession>()
  readonly trouter: Trouter
  private readonly deps: CallingEngineDeps
  // Eingehende Anrufe, die schon gemeldet sind (Anruf-ID), damit doppelte Pushes nicht zweimal klingeln
  private readonly announced = new Map<string, number>()
  private lastSurl?: string

  constructor(deps: CallingEngineDeps) {
    this.deps = deps
    this.trouter = new Trouter({
      app: CALLS_APP,
      epid: deps.epid,
      skypeToken: deps.skypeToken,
      clientVersion: deps.clientVersion,
      trouterUrl: () => deps.urls().trouter,
      registrarUrl: () => deps.urls().registrar,
      http: async (url, init) => deps.fetch(url, { ...init, timeout: 20_000 }),
      socket: deps.socket,
      onRequest: (req, body) => this.onRequest(req, body),
      onUp: (surl) => this.onUp(surl),
      log: deps.log,
      userAgent: deps.userAgent
    })
  }

  get epid(): string {
    return this.deps.epid
  }

  get up(): boolean {
    return this.trouter.up
  }

  get surl(): string | undefined {
    return this.trouter.surl
  }

  start(): void {
    this.trouter.start()
  }

  // Auflegen und Abmelden zugleich: Beim Beenden bleiben dafür nur 2 s
  async stop(): Promise<void> {
    const hangups = [...this.sessions.values()].map((s) => s.hangup().catch(() => undefined))
    this.sessions.clear()
    await Promise.all([...hangups, this.trouter.stop()])
  }

  tokensChanged(): void {
    this.trouter.tokensChanged()
  }

  suspend(): void {
    this.trouter.suspend()
  }

  resume(): void {
    this.trouter.resume()
  }

  // Wartet, bis der Trouter registriert ist (Anruf direkt nach dem Start der App)
  async waitUp(ms = 15_000): Promise<string | undefined> {
    const sleep = this.deps.sleep ?? ((t: number) => new Promise((r) => setTimeout(r, t)))
    const now = this.deps.now ?? Date.now
    const until = now() + ms
    while (!this.trouter.surl && now() < until) await sleep(250)
    return this.trouter.surl
  }

  createSession(kind: SessionKind, d: Pick<SessionDeps, 'self' | 'applyAnswer' | 'answerOffer' | 'onEvent'>): CallSession {
    const s = new CallSession(kind, {
      ...d,
      surl: () => this.trouter.surl,
      conversationServiceUrl: () => this.deps.urls().conversationService || DEFAULT_CONVERSATION_SERVICE,
      http: (method, url, body, opts) => this.http(method, url, body, opts),
      log: this.deps.log,
      onEvent: (e) => {
        if (e.type === 'ended') this.sessions.delete(s.sessionId)
        d.onEvent(e)
      }
    })
    this.sessions.set(s.sessionId, s)
    return s
  }

  // Lokaler Teilnehmer dieses Endpunkts. participantId ist je Anruf neu (eingehend: vom Dienst vorgegeben).
  participant(mri: string, displayName: string | undefined, participantId: string, languageId = 'en-US'): LocalParticipant {
    return { id: mri, displayName, endpointId: this.deps.epid, participantId, languageId }
  }

  // Anfrage an den Anrufdienst mit Skype-Token und den Kopfzeilen der Web-App
  async http(method: 'POST' | 'DELETE', url: string, body: unknown, opts: { callId: string; name: string }): Promise<HttpReply> {
    if (!mayReceiveTokens(url)) {
      this.deps.log(`Anruf: Adresse für ${opts.name} ist kein Host von Microsoft, Anfrage verworfen`)
      return { status: 0 }
    }
    const json = body !== undefined && body !== null
    for (let attempt = 0; ; attempt++) {
      const token = this.deps.skypeToken()
      if (!token) return { status: 401 }
      const headers = requestHeaders({ skypeToken: token, callId: opts.callId, client: this.deps.clientInfo(), json })
      let status = 0
      let text = ''
      try {
        const res = await this.deps.fetch(url, { method, headers, body: json ? JSON.stringify(body) : undefined, timeout: ATTEMPT_TIMEOUT })
        status = res.status
        text = res.text
      } catch (e) {
        this.deps.log(`Anruf: ${opts.name} nicht erreichbar (${String((e as Error).message ?? e).slice(0, 60)})`)
      }
      if (!retriable(status) || attempt >= RETRY_DELAYS.length) {
        if (status >= 300 || status === 0) this.deps.log(`Anruf: ${opts.name} → HTTP ${status}`)
        return { status, json: parseJson(text) }
      }
      const sleep = this.deps.sleep ?? ((t: number) => new Promise((r) => setTimeout(r, t)))
      await sleep(RETRY_DELAYS[attempt])
    }
  }

  private onUp(surl: string | undefined): void {
    const changed = !!surl && !!this.lastSurl && surl !== this.lastSurl
    if (surl) this.lastSurl = surl
    this.deps.onUp?.(!!surl)
    // Neue Trouter-Adresse: laufenden Anrufen die neuen Rückruf-Adressen nennen
    if (changed) for (const s of this.sessions.values()) void s.refreshConversationLinks()
  }

  private onRequest(req: TrouterRequest, raw: string | undefined): RequestReply {
    const body = parseJson(raw ?? '')
    const url = req.url ?? ''
    const messageId = header(req.headers, 'X-Microsoft-Skype-Message-ID')
    const session = sessionOfUrl(url)
    if (session) {
      const s = this.sessions.get(session)
      if (!s) return { status: 404 }
      return s.handle(url, body, messageId)
    }
    const evt = Number(body?.evt ?? body?.eventId)
    if (INCOMING_CALL_EVENTS.has(evt)) {
      const payload = decodePush(body)
      const inv = payload ? parseIncoming(payload) : null
      if (!inv) {
        this.deps.log(`Anruf: eingehender Anruf (evt ${evt}) ohne lesbaren Inhalt`)
        return { status: 200 }
      }
      const now = Date.now()
      for (const [id, at] of this.announced) if (now - at > 10 * 60_000) this.announced.delete(id)
      if (this.announced.has(inv.callId)) return { status: 200 }
      this.announced.set(inv.callId, now)
      this.deps.log(`Anruf: eingehend (evt ${evt}, ${inv.video ? 'Video' : 'Audio'}, ${inv.multiParty ? 'Gruppe' : '1:1'}${inv.meeting ? ', Besprechung' : ''})`)
      // Erst antworten, dann bearbeiten: Trouter wartet höchstens 5 s
      queueMicrotask(() => this.deps.onIncoming(inv))
      return { status: 200 }
    }
    if (ACTIVE_CALL_EVENTS.has(evt)) return { status: 200 }
    this.deps.log(`Anruf-Trouter: unbekannte Anfrage (${redactPath(url)}, evt ${Number.isFinite(evt) ? evt : '-'})`)
    return { status: 200 }
  }
}

// Letzte Pfadteile fürs Log, IDs (auch base64url) als {id}
export function redactPath(url: string): string {
  const parts = url.split('?')[0].split('/').slice(-3)
  return parts.map((p) => (/^[\w=+.%-]{12,}$/.test(p) || /\d{4,}/.test(p) ? '{id}' : p)).join('/') || '-'
}
