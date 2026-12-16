// Netzweg eines Kontos, ohne Electron: Was TeamsApi, OwnTokens und TeamsAccountCore von einer Engine brauchen.
// Am Desktop ist das die Engine mit ihrer Electron-Sitzung (engine.ts), in der iPhone-App ein Netzweg über fetch.
// Die Header eigener Aufrufe baut für beide ownRequest.
import type { AccountStatus } from '@shared/types'
import type { Family, TokenStore } from './tokens'

// Origin, mit dem eigene Aufrufe an die Teams-Dienste gehen
export const TEAMS_ORIGIN = 'https://teams.microsoft.com'

// bare: nur die übergebenen Header, ohne Origin und ohne Cookies. Für Dienste, die den Origin von Teams
// ablehnen (Outlook-Einstellungen), timeout in ms.
export interface RequestOptions {
  method?: string
  body?: unknown
  headers?: Record<string, string>
  raw?: boolean
  omitCookies?: boolean
  bare?: boolean
  timeout?: number
}

export interface ApiEngine {
  readonly tokens: TokenStore
  // HTTP-Aufruf mit den eigenen Auth-Headern (ownRequest)
  request(family: Family, url: string, init?: RequestOptions): Promise<Response>
}

// Was ein Konto zusätzlich liest: Zustand fürs Konto (info) und seit wann es startet (Log)
export interface AccountEngine extends ApiEngine {
  readonly status: AccountStatus
  readonly statusDetail?: string
  readonly startedAt: number
}

export interface OwnRequest {
  method: string
  headers: Record<string, string>
  body?: string | Uint8Array
  credentials: 'omit' | 'include'
  signal?: AbortSignal
}

// Anfrage eines eigenen Aufrufs: Auth-Header der Familie, Körper als JSON oder Bytes, Origin von Teams
export function ownRequest(tokens: TokenStore, family: Family, init: RequestOptions = {}): OwnRequest {
  const headers: Record<string, string> = { ...(init.bare ? {} : tokens.headersFor(family)), ...(init.headers ?? {}) }
  let body: string | Uint8Array | undefined
  if (init.body instanceof Uint8Array) {
    body = init.body
    if (!headers['content-type']) headers['content-type'] = 'application/octet-stream'
  } else if (init.body !== undefined) {
    body = typeof init.body === 'string' && init.raw ? init.body : JSON.stringify(init.body)
    if (!headers['content-type']) headers['content-type'] = 'application/json'
  }
  if (!headers['accept']) headers['accept'] = 'application/json'
  if (!init.bare) {
    headers['origin'] = TEAMS_ORIGIN
    headers['referer'] = TEAMS_ORIGIN + '/'
  }
  // Graph und Outlook antworten mit Access-Control-Allow-Origin: *. Mit Cookies lehnt Chromium das
  // ab (net::ERR_FAILED), und sie brauchen nur den Bearer-Token.
  const credentials = init.bare || family === 'graph' || family === 'outlook' || init.omitCookies ? 'omit' : 'include'
  const signal = init.timeout ? AbortSignal.timeout(init.timeout) : undefined
  return { method: init.method ?? 'GET', headers, body, credentials, signal }
}
