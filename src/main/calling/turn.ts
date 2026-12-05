/* eslint-disable @typescript-eslint/no-explicit-any */
// TURN-Zugang für Anrufe, wie die Teams-Web-App ihn holt: GET /trap/tokens mit dem Skype-Token liefert
// Benutzername und Kennwort für die Relays von Teams (Realm „rtcmedia“). Daraus wird ein RTCIceServer.
// Die Zugangsdaten bleiben im Speicher und gehen nie ins Log.

export const TRAP_URL = 'https://teams.microsoft.com/trap/tokens'
export const TURN_HOST = 'default.relay.teams.microsoft.com'
const UDP_PORT = 3478
const TCP_PORT = 443
const TLS_PORT = 443
// Erneuern wie die Web-App: max(Laufzeit − 9720 min, 4 % der Laufzeit) nach dem Abruf
const EARLY_REFRESH_MIN = 9720
const EARLY_REFRESH_PERCENT = 4

export interface IceServer {
  urls: string[]
  username?: string
  credential?: string
}

export interface TrapToken {
  username: string
  password: string
  // Laufzeit in Sekunden ab Abruf
  expires: number
}

// Antwort lesen: { expires, tokens: [{ realm, username, password }] } oder ein einzelnes Objekt mit realm
export function parseTrap(json: any): TrapToken | null {
  if (!json || typeof json !== 'object') return null
  const expires = Number(json.expires) || 0
  const list: any[] = Array.isArray(json.tokens) ? json.tokens : json.realm ? [json] : []
  const clean = (r: unknown) => String(r ?? '').replace(/"/g, '')
  const tok = list.find((t) => clean(t?.realm) === 'rtcmedia') ?? list[0]
  if (!tok || typeof tok.username !== 'string' || typeof tok.password !== 'string') return null
  return { username: tok.username, password: tok.password, expires: expires || Number(tok.expires) || 0 }
}

export function iceServers(tok: TrapToken | null, host = TURN_HOST): IceServer[] {
  if (!tok) return []
  return [
    {
      urls: [`turn:${host}:${UDP_PORT}?transport=udp`, `turn:${host}:${TCP_PORT}?transport=tcp`, `turns:${host}:${TLS_PORT}?transport=tcp`],
      username: tok.username,
      credential: tok.password
    }
  ]
}

// Wann neu holen (ms ab Abruf)
export function refreshAfter(expiresS: number): number {
  if (!expiresS) return 30 * 60_000
  const s = Math.max(expiresS - 60 * EARLY_REFRESH_MIN, (expiresS * EARLY_REFRESH_PERCENT) / 100)
  return Math.max(60_000, s * 1000)
}

// Hält den TURN-Zugang eines Kontos frisch. Holt erst bei Bedarf (erster Anruf), danach nach der Frist aus refreshAfter.
export class TurnCredentials {
  private current?: { tok: TrapToken; until: number }
  private pending?: Promise<TrapToken | null>

  private readonly fetchTrap: () => Promise<{ status: number; json?: unknown }>
  private readonly log: (line: string) => void
  private readonly now: () => number

  // Ohne Parameter-Eigenschaften, damit die Tests die Datei mit reiner Typ-Entfernung laden
  constructor(fetchTrap: () => Promise<{ status: number; json?: unknown }>, log: (line: string) => void, now: () => number = Date.now) {
    this.fetchTrap = fetchTrap
    this.log = log
    this.now = now
  }

  async get(): Promise<IceServer[]> {
    if (this.current && this.current.until > this.now()) return iceServers(this.current.tok)
    this.pending ??= this.load().finally(() => (this.pending = undefined))
    return iceServers(await this.pending)
  }

  private async load(): Promise<TrapToken | null> {
    try {
      const res = await this.fetchTrap()
      if (res.status !== 200) {
        this.log(`TURN: trap antwortet mit HTTP ${res.status}`)
        return this.current?.tok ?? null
      }
      const tok = parseTrap(res.json)
      if (!tok) {
        this.log('TURN: Antwort ohne Zugang')
        return null
      }
      this.current = { tok, until: this.now() + refreshAfter(tok.expires) }
      return tok
    } catch (e) {
      this.log(`TURN: nicht erreichbar (${String((e as Error).message).slice(0, 80)})`)
      return this.current?.tok ?? null
    }
  }
}
