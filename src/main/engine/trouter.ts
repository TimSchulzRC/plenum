/* eslint-disable @typescript-eslint/no-explicit-any */
// Trouter-Protokoll, so wie die Teams-Web-App es spricht (öffentliche Referenz: der Trouter-Client im
// Pidgin-Plugin purple-teams). Ablauf:
//
//  1. POST https://go.trouter.teams.microsoft.com/v4/a?epid=<Endpoint-ID> mit dem Skype-Token. Antwort:
//     socketio (Host für die Verbindung), surl (Adresse dieses Endpunkts für den Registrar), ccid und
//     signierte connectparams.
//  2. GET <socketio>socket.io/1/?v=v4&<connectparams>&tc=…&con_num=…&epid=…&ccid=…&auth=true&timeout=40
//     liefert „<Sitzungs-ID>:<Herzschlag s>:<Schluss s>:websocket,…“ (Socket.io 0.9).
//  3. WebSocket auf <socketio>socket.io/1/websocket/<Sitzungs-ID>?<dieselbe Abfrage>.
//  4. Server sendet „1::“, Client antwortet mit user.authenticate (Bearer api.spaces.skype.com und die
//     connectparams) und meldet surl beim Registrar an (POST …/registrar/prod/V2/registrations).
//  5. Ereignisse kommen als „3:::{id, method, url, headers, body}“. Jede Anfrage bekommt eine Antwort
//     „3:::{id, status: 200, headers, body: ''}“, sonst stellt Trouter sie erneut zu.
//  6. Lebenszeichen: Client sendet alle 30 s „5:<n>+::{"name":"ping"}“, Server antwortet „6:::<n>+[…]“.
//
// Registriert wird nur TeamsCDLWebWorker (Chat-Dienst: Nachrichten, Tippen, Lesebestätigungen, Unterhaltungen).
// Anrufe kommen über eigene Registrierungen (NextGenCalling, SkypeSpacesWeb), die dieser Client nie anlegt.
// Eingehende Anrufe klingeln deshalb weiter nur in der Web-App.
//
// Ohne Electron-Abhängigkeit, damit node --test die Datei direkt laden kann.
import { gunzipSync } from 'node:zlib'
import { mayReceiveTokens } from './hosts'

export const TROUTER_INFO_URL = 'https://go.trouter.teams.microsoft.com/v4/a'
export const REGISTRAR_URL = 'https://teams.microsoft.com/registrar/prod/V2/registrations'
// Registrierung für den Chat-Dienst, wie die Web-App (CDL-Worker). Keine für Anrufe.
export const MESSAGING_APP_ID = 'TeamsCDLWebWorker'
export const MESSAGING_TEMPLATE = 'TeamsCDLWebWorker_2.1'
// Laufzeit einer Registrierung beim Registrar in s, erneuert wird viel früher (REGISTER_EVERY)
export const REGISTRATION_TTL = 86400
// Version des Trouter-Clients im tc-Parameter (wie die Referenz)
const TROUTER_CLIENT_VERSION = '2024.23.01.2'
// Ohne Kennung der Web-App (clientVersion aus ihren Aufrufen) diese
const FALLBACK_CLIENT_VERSION = '49/25113001312'

export interface TrouterInfo {
  socketio: string
  surl: string
  ccid?: string
  connectparams: Record<string, string>
}

// Antwort von /v4/a prüfen. Nur Adressen bei Microsoft, sonst null (Tokens gehen nirgends anders hin).
export function parseTrouterInfo(json: any): TrouterInfo | null {
  if (!json || typeof json !== 'object') return null
  const socketio = typeof json.socketio === 'string' ? json.socketio : 'https://go.trouter.teams.microsoft.com/'
  const surl = json.surl
  if (typeof surl !== 'string' || !mayReceiveTokens(socketio) || !mayReceiveTokens(surl)) return null
  const cp = json.connectparams
  if (!cp || typeof cp !== 'object') return null
  const connectparams: Record<string, string> = {}
  for (const [k, v] of Object.entries(cp)) if (typeof v === 'string' || typeof v === 'number') connectparams[k] = String(v)
  return {
    socketio: socketio.endsWith('/') ? socketio : `${socketio}/`,
    surl,
    ccid: typeof json.ccid === 'string' ? json.ccid : undefined,
    connectparams
  }
}

// Ablauf der signierten connectparams (se, Sekunden seit 1970) in ms, undefined wenn unbekannt
export function connectExpiry(info: TrouterInfo): number | undefined {
  const se = Number(info.connectparams.se)
  if (!Number.isFinite(se) || se <= 0) return undefined
  // Manche Antworten geben ms statt s
  return se > 1e12 ? se : se * 1000
}

export function infoUrl(epid: string): string {
  return `${TROUTER_INFO_URL}?epid=${encodeURIComponent(epid)}`
}

// Abfrage für Handshake und WebSocket. conNum zählt die Verbindungen dieses Starts.
export function connectQuery(info: TrouterInfo, epid: string, clientVersion: string | undefined, conNum: string): string {
  const q = new URLSearchParams()
  q.set('v', 'v4')
  for (const [k, v] of Object.entries(info.connectparams)) q.set(k, v)
  q.set('tc', JSON.stringify({ cv: TROUTER_CLIENT_VERSION, ua: 'TeamsCDL', hr: '', v: clientVersion || FALLBACK_CLIENT_VERSION }))
  q.set('con_num', conNum)
  q.set('epid', epid)
  if (info.ccid) q.set('ccid', info.ccid)
  q.set('auth', 'true')
  q.set('timeout', '40')
  return q.toString()
}

export function handshakeUrl(info: TrouterInfo, query: string): string {
  return `${info.socketio}socket.io/1/?${query}`
}

export function websocketUrl(info: TrouterInfo, sessionId: string, query: string): string {
  const base = info.socketio.replace(/^http/, 'ws')
  return `${base}socket.io/1/websocket/${encodeURIComponent(sessionId)}?${query}`
}

// „<Sitzungs-ID>:<Herzschlag>:<Schluss>:<Transporte>“
export function parseHandshake(text: string): { sessionId: string; heartbeatS?: number; closeS?: number } | null {
  const parts = text.trim().split(':')
  if (parts.length < 2 || !/^[\w.-]+$/.test(parts[0])) return null
  if (parts[3] !== undefined && !parts[3].split(',').includes('websocket')) return null
  const num = (s: string | undefined) => (s && /^\d+$/.test(s) ? Number(s) : undefined)
  return { sessionId: parts[0], heartbeatS: num(parts[1]), closeS: num(parts[2]) }
}

export interface TrouterRequest {
  id: number
  method?: string
  url?: string
  headers?: Record<string, unknown>
  body?: string
}

export type Frame =
  | { type: 'disconnect' }
  | { type: 'connect' }
  | { type: 'heartbeat' }
  | { type: 'event'; name: string; args: unknown[]; ack?: string }
  | { type: 'request'; request: TrouterRequest }
  | { type: 'ack'; id: string; data: unknown }
  | { type: 'other' }

// Socket.io-0.9-Frame „<Typ>:<ID>:<Endpunkt>:<Daten>“ zerlegen
export function parseFrame(text: string): Frame {
  const m = /^(\d):([^:]*):([^:]*):?([\s\S]*)$/.exec(text)
  if (!m) return { type: 'other' }
  const [, type, id, , data] = m
  switch (type) {
    case '0':
      return { type: 'disconnect' }
    case '1':
      return { type: 'connect' }
    case '2':
      return { type: 'heartbeat' }
    case '3': {
      const req = safeJson(data)
      if (!req || typeof req !== 'object' || typeof req.id !== 'number') return { type: 'other' }
      return { type: 'request', request: req as TrouterRequest }
    }
    case '5': {
      const ev = safeJson(data)
      if (!ev || typeof ev.name !== 'string') return { type: 'other' }
      return { type: 'event', name: ev.name, args: Array.isArray(ev.args) ? ev.args : [], ack: id.endsWith('+') ? id.slice(0, -1) : undefined }
    }
    case '6': {
      // „6:::<n>+[…]“
      const a = /^(\d+)\+?([\s\S]*)$/.exec(data)
      return a ? { type: 'ack', id: a[1], data: safeJson(a[2]) } : { type: 'other' }
    }
    default:
      return { type: 'other' }
  }
}

function safeJson(s: string): any {
  try {
    return JSON.parse(s)
  } catch {
    return undefined
  }
}

// Kopfzeile ohne Rücksicht auf Groß- und Kleinschreibung
function header(headers: Record<string, unknown> | undefined, name: string): string | undefined {
  if (!headers) return undefined
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === lower && typeof v === 'string') return v
  return undefined
}

// Antwort auf eine Anfrage, wie die Web-App sie sendet: MS-CV mit „.0“, trouter-request unverändert zurück,
// trouter-client mit der Bearbeitungszeit. Ohne diese Kopfzeilen stellt Trouter dieselbe Anfrage erneut zu.
export function responseFrame(req: TrouterRequest, status = 200, tookMs = 0): string {
  const headers: Record<string, string> = {}
  const cv = header(req.headers, 'MS-CV')
  if (cv) headers['MS-CV'] = `${cv}.0`
  const treq = header(req.headers, 'trouter-request')
  if (treq) headers['trouter-request'] = treq
  headers['trouter-client'] = JSON.stringify({ cd: Math.max(0, Math.round(tookMs)) })
  return `3:::${JSON.stringify({ id: req.id, status, headers, body: '' })}`
}

// Anmeldung auf der offenen Verbindung (ohne Bestätigung, „5:::“)
export function authenticateFrame(spacesToken: string, connectparams: Record<string, string>): string {
  const ev = {
    name: 'user.authenticate',
    args: [{ headers: { 'X-Ms-Test-User': 'False', Authorization: `Bearer ${spacesToken}`, 'X-MS-Migration': 'True' }, connectparams }]
  }
  return `5:::${JSON.stringify(ev)}`
}

// Ereignis mit Bestätigung („5:<n>+::“), z. B. ping
export function eventFrame(n: number, name: string, args?: unknown[]): string {
  return `5:${n}+::${JSON.stringify(args ? { name, args } : { name })}`
}

// Körper der Registrierung beim Registrar. registrationId = Endpoint-ID, sonst ist der Endpunkt kein Ziel.
export function registrationBody(epid: string, surl: string, clientVersion: string | undefined, languageId = 'en-US'): Record<string, unknown> {
  return {
    clientDescription: {
      appId: MESSAGING_APP_ID,
      aesKey: '',
      languageId,
      platform: 'edge',
      templateKey: MESSAGING_TEMPLATE,
      platformUIVersion: clientVersion || FALLBACK_CLIENT_VERSION
    },
    registrationId: epid,
    nodeId: '',
    transports: { TROUTER: [{ context: '', path: surl, ttl: REGISTRATION_TTL }] }
  }
}

export function unregisterUrl(epid: string): string {
  return `${REGISTRAR_URL}/${encodeURIComponent(epid)}`
}

// Körper einer Anfrage als Text. Manche kommen gzip-komprimiert in Base64 (X-Microsoft-Skype-Content-Encoding).
export function decodeBody(req: TrouterRequest): string | undefined {
  if (typeof req.body !== 'string') return undefined
  if (header(req.headers, 'X-Microsoft-Skype-Content-Encoding')?.toLowerCase() !== 'gzip') return req.body
  try {
    return gunzipSync(Buffer.from(req.body, 'base64')).toString('utf8')
  } catch {
    return undefined
  }
}

// Pfad der Anfrage ohne den Endpunkt-Teil (/v4/f/<id>/messaging -> messaging)
export function requestTopic(url: string | undefined): string {
  if (!url) return ''
  const m = /^\/v\d+\/f\/[^/]+\/?(.*)$/.exec(url.split('?')[0])
  return m ? m[1] : url
}

// Anfrage des Chat-Dienstes? Nur die gehen an die App weiter.
export function isMessaging(req: TrouterRequest): boolean {
  return requestTopic(req.url) === 'messaging'
}

// Anfrage als Frame in der Form, die parseRealtimeFrame aus dem Mitlesen kennt, mit entpacktem Körper.
// null für alles außer dem Chat-Dienst oder einen unlesbaren Körper.
export function realtimePayload(req: TrouterRequest): string | null {
  if (!isMessaging(req)) return null
  const body = decodeBody(req)
  if (!body) return null
  return `3:::${JSON.stringify({ id: req.id, method: req.method ?? 'POST', url: req.url, body })}`
}

// Wartezeiten bis zur nächsten Verbindung: verdoppelt sich von MIN bis MAX, mit Streuung, damit nicht alle
// Konten nach dem Aufwachen zugleich anklopfen. reset() nach einer gesunden Verbindung.
export class Backoff {
  private attempt = 0
  private readonly min: number
  private readonly max: number
  private readonly random: () => number

  constructor(min = 2_000, max = 5 * 60_000, random: () => number = Math.random) {
    this.min = min
    this.max = max
    this.random = random
  }

  get attempts(): number {
    return this.attempt
  }

  next(): number {
    const base = Math.min(this.max, this.min * 2 ** this.attempt)
    this.attempt++
    // ±20 %
    return Math.round(base * (0.8 + 0.4 * this.random()))
  }

  reset(): void {
    this.attempt = 0
  }
}
