// TURN-Zugang für Anrufe, wie die Teams-Web-App ihn holt: GET /trap/tokens mit dem Skype-Token liefert
// Benutzername und Kennwort für die Relays von Teams (Realm „rtcmedia“). Daraus wird ein RTCIceServer.
// Die Zugangsdaten bleiben im Speicher und gehen nie ins Log.

export const TRAP_URL = 'https://teams.microsoft.com/trap/tokens'
const TURN_HOST = 'default.relay.teams.microsoft.com'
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

interface TrapEntry {
  realm?: unknown
  username?: unknown
  password?: unknown
  expires?: unknown
}

// Antwort lesen: { expires, tokens: [{ realm, username, password }] } oder ein einzelnes Objekt mit realm
export function parseTrap(json: unknown): TrapToken | null {
  if (!json || typeof json !== 'object') return null
  const reply = json as TrapEntry & { tokens?: unknown }
  const list: (TrapEntry | null)[] = Array.isArray(reply.tokens) ? reply.tokens : reply.realm ? [reply] : []
  const tok = list.find((t) => String(t?.realm ?? '').replace(/"/g, '') === 'rtcmedia') ?? list[0]
  if (typeof tok?.username !== 'string' || typeof tok.password !== 'string') return null
  return { username: tok.username, password: tok.password, expires: Number(reply.expires) || Number(tok.expires) || 0 }
}

// UDP 3478, TCP 443 und TLS 443 am Relay von Teams
export function iceServers(tok: TrapToken | null): IceServer[] {
  if (!tok) return []
  return [
    {
      urls: [`turn:${TURN_HOST}:3478?transport=udp`, `turn:${TURN_HOST}:443?transport=tcp`, `turns:${TURN_HOST}:443?transport=tcp`],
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
