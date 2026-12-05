// Skype-Token und Dienstadressen selbst holen, so wie die Teams-Web-App beim Start: Der Auth-Dienst von
// Teams (authsvc, POST …/v1.0/authz mit dem Bearer für api.spaces.skype.com) antwortet mit dem
// Skype-Token samt Laufzeit und den Adressen der Dienste in der Region des Kontos (regionGtms).
// Ohne Electron-Abhängigkeit: Netzweg und Uhr kommen von außen, damit die Tests sie ersetzen können.
//
// Der Skype-Token bleibt im Speicher und geht nur an Hosts von Microsoft (mayReceiveTokens).
import { mayReceiveTokens } from './hosts'
import { classify, decodeJwt, type Family } from './tokens'

// Audiences der Teams-Dienste, die der Hauptprozess selbst abfragt
export const CHATSVCAGG_AUDIENCE = 'https://chatsvcagg.teams.microsoft.com'
export const SPACES_AUDIENCE = 'https://api.spaces.skype.com'
export const PRESENCE_AUDIENCE = 'https://presence.teams.microsoft.com'
export const SUBSTRATE_AUDIENCE = 'https://substrate.office.com'
export const TEAMS_AUDIENCES = [CHATSVCAGG_AUDIENCE, SPACES_AUDIENCE, PRESENCE_AUDIENCE, SUBSTRATE_AUDIENCE]

// PLENUM_OWN_TEAMS=0: Teams wie bisher nur mit den Werten der Web-App (Vergleich vorher/nachher)
export function ownTeamsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PLENUM_OWN_TEAMS !== '0'
}

export const AUTHZ_URL = 'https://teams.microsoft.com/api/authsvc/v1.0/authz'

// Welche Schlüssel aus regionGtms welche Familie liefern, der erste vorhandene gewinnt. So wählt die
// Web-App selbst: Chat-Dienst und CSA über teams.microsoft.com/api/<dienst>/<region> (Schlüssel mit „Afd“).
const GTMS_KEYS: Partial<Record<Family, string[]>> = {
  chatsvc: ['chatServiceAfd', 'chatService'],
  csa: ['chatSvcAggAfd'],
  mt: ['middleTier'],
  presence: ['unifiedPresence'],
  ams: ['amsV2', 'ams']
}
// Ohne chatSvcAggAfd nimmt die Web-App diese Adresse mit der Region
const CSA_FALLBACK = 'https://teams.microsoft.com/api/csa/'

export interface AuthzResult {
  skypeToken: string
  // Ablauf in ms seit 1970
  exp: number
  region?: string
  bases: Partial<Record<Family, string>>
  // Adressen für Anrufe in der Region (Unterhaltungsdienst, Trouter, Registrar), nur Hosts von Microsoft
  calling?: { conversationService?: string; trouter?: string; registrar?: string }
}

const CALLING_KEYS = { conversationService: 'calling_conversationServiceUrl', trouter: 'calling_trouterUrl', registrar: 'calling_registrarUrl' } as const

function callingUrls(gtms: Record<string, unknown>): AuthzResult['calling'] {
  const out: NonNullable<AuthzResult['calling']> = {}
  for (const [k, key] of Object.entries(CALLING_KEYS) as [keyof typeof CALLING_KEYS, string][]) {
    const v = gtms[key]
    if (typeof v !== 'string') continue
    // Der Trouter für Anrufe spricht /v4/a (wie die Web-App: /v3/c wird ersetzt)
    const url = k === 'trouter' ? v.replace(/^wss:/, 'https:').replace(/\/v3\/c\/?$/, '/v4/a') : v
    if (mayReceiveTokens(url)) out[k] = url
  }
  return Object.keys(out).length ? out : undefined
}

// Antwort von /authz lesen. undefined, wenn kein Skype-Token drin ist. Adressen nur, wenn sie zu einer
// bekannten Familie passen und an einen Host von Microsoft gehen.
export function parseAuthz(json: unknown, now: number): AuthzResult | undefined {
  if (!json || typeof json !== 'object') return undefined
  const j = json as Record<string, any>
  const tokens = j.tokens ?? {}
  const skypeToken = typeof tokens.skypeToken === 'string' ? tokens.skypeToken : undefined
  if (!skypeToken) return undefined
  // Ablauf wie die Web-App: exp im Token, sonst expiresIn ab der Anfrage
  const expiresIn = Number(tokens.expiresIn)
  const exp = decodeJwt(skypeToken)?.exp ?? now + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : 3600_000)
  const gtms: Record<string, unknown> = j.regionGtms && typeof j.regionGtms === 'object' ? j.regionGtms : {}
  const bases: Partial<Record<Family, string>> = {}
  for (const [family, keys] of Object.entries(GTMS_KEYS) as [Family, string[]][]) {
    for (const k of keys) {
      const base = baseFor(family, gtms[k])
      if (base) {
        bases[family] = base
        break
      }
    }
  }
  // Schlüssel, die die Liste nicht kennt: jede Adresse, die zu einer Familie ohne Wert passt
  for (const v of Object.values(gtms)) {
    if (typeof v !== 'string') continue
    for (const family of ['chatsvc', 'csa', 'mt'] as Family[]) if (!bases[family]) {
      const base = baseFor(family, v)
      if (base) bases[family] = base
    }
  }
  const region = typeof j.region === 'string' && /^[a-z0-9-]+$/i.test(j.region) ? j.region : undefined
  if (!bases.csa && region) bases.csa = CSA_FALLBACK + region
  return { skypeToken, exp, region, bases, calling: callingUrls(gtms) }
}

// Basis-URL einer Familie aus einer Adresse in regionGtms, so wie classify sie aus Anfragen der
// Web-App ableitet. Ein Probepfad dahinter zeigt, ob die Adresse zur Familie gehört.
const PROBE_PATH: Partial<Record<Family, string>> = {
  chatsvc: '/v1/users/ME/conversations',
  csa: '/api/v3/teams/users/me',
  mt: '/beta/users/tenantsv2',
  presence: '/v1/presence/getpresence/',
  ams: '/v1/objects'
}
function baseFor(family: Family, value: unknown): string | undefined {
  if (typeof value !== 'string' || !mayReceiveTokens(value)) return undefined
  const base = value.replace(/\/+$/, '')
  const cls = classify(base + (PROBE_PATH[family] ?? '/'))
  if (cls?.family !== family) return undefined
  // Familien mit Dienst im Pfad (/api/chatsvc/<region>): genau diese Basis. Hosts der Region (ng.msg,
  // asm.skype.com): Origin.
  return cls.base
}

// Header einer eigenen Anfrage an eine Familie, solange die Web-App keine Vorlage geliefert hat. So wie
// die Web-App: Chat-Dienst mit Skype-Token, CSA nur mit Bearer (chatsvcagg), Middle Tier mit Bearer
// (api.spaces.skype.com) und Skype-Token, Präsenz mit Bearer.
export function ownHeaders(family: Family, creds: { skype?: string; bearer?: string; clientVersion?: string }): Record<string, string> | undefined {
  const h: Record<string, string> = {}
  switch (family) {
    case 'chatsvc':
      if (!creds.skype) return undefined
      h['authentication'] = `skypetoken=${creds.skype}`
      // Falsche Region: 404 mit Location statt Weiterleitung
      h['behavioroverride'] = 'redirectAs404'
      break
    case 'csa':
      if (!creds.bearer) return undefined
      h['authorization'] = `Bearer ${creds.bearer}`
      h['x-ms-migration'] = 'True'
      break
    case 'mt':
      if (!creds.bearer || !creds.skype) return undefined
      h['authorization'] = `Bearer ${creds.bearer}`
      h['x-skypetoken'] = creds.skype
      break
    case 'presence':
      if (!creds.bearer) return undefined
      h['authorization'] = `Bearer ${creds.bearer}`
      h['behavioroverride'] = 'redirectAs404'
      break
    case 'substrate':
      if (!creds.bearer) return undefined
      h['authorization'] = `Bearer ${creds.bearer}`
      break
    case 'ams':
      if (!creds.skype) return undefined
      h['authorization'] = `skype_token ${creds.skype}`
      break
    default:
      return undefined
  }
  h['x-ms-client-type'] = 'web'
  h['x-ms-client-version'] = creds.clientVersion ?? TEAMS_CLIENT_VERSION
  return h
}

// Versionskennung, mit der sich die App gegenüber den Diensten von Teams meldet, bis die Web-App ihre
// eigene gezeigt hat (Stand der Web-App 2026-12)
export const TEAMS_CLIENT_VERSION = '1415/26110100716'

// Header für /authz wie bei der Web-App: erste Anmeldung oder Erneuerung
export function authzHeaders(bearer: string, refresh: boolean, clientVersion = TEAMS_CLIENT_VERSION): Record<string, string> {
  return {
    authorization: `Bearer ${bearer}`,
    'ms-teams-authz-type': refresh ? 'TokenRefresh' : 'ExplicitLogin',
    'x-ms-migration': 'True',
    'x-ms-client-type': 'web',
    'x-ms-client-version': clientVersion
  }
}

// Fehler von /authz einordnen: 401/403 mit frischem Spaces-Token heißt, Teams lässt das Konto so nicht
// (z. B. keine Lizenz), dann nicht dauernd wiederholen
export type AuthzFailure = 'denied' | 'transient'
export function classifyAuthzStatus(status: number): AuthzFailure {
  return status === 401 || status === 403 ? 'denied' : 'transient'
}

const RENEW_BEFORE = 10 * 60_000
const MIN_DELAY = 30_000
const BACKOFF_BASE = 30_000
const BACKOFF_MAX = 15 * 60_000
const DENIED_PAUSE = 30 * 60_000

export interface AuthzOptions {
  // Bearer für api.spaces.skype.com (eigener Token), undefined: gerade keiner
  bearer: () => Promise<string | undefined>
  // POST an /authz, Antwort als JSON
  post: (url: string, headers: Record<string, string>) => Promise<{ status: number; json: unknown }>
  // Versionskennung der Web-App, sobald bekannt
  clientVersion?: () => string | undefined
  onResult: (r: AuthzResult) => void
  log?: (line: string) => void
  now?: () => number
}

// Skype-Token und Adressen holen und vor Ablauf erneuern. Fehler: wachsende Pause, jeder Grund einmal ins Log.
export class TeamsAuthz {
  private timer?: NodeJS.Timeout
  private stopped = true
  private failures = 0
  private lastState = ''
  private running?: Promise<AuthzResult | undefined>
  current?: AuthzResult
  private readonly now: () => number
  private readonly opts: AuthzOptions

  constructor(opts: AuthzOptions) {
    this.opts = opts
    this.now = opts.now ?? Date.now
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    void this.tick()
  }

  stop(): void {
    this.stopped = true
    clearTimeout(this.timer)
    this.timer = undefined
  }

  clear(): void {
    this.stop()
    this.current = undefined
    this.failures = 0
    this.lastState = ''
  }

  // Jetzt holen (gleichzeitige Aufrufe teilen sich eine Anfrage)
  fetch(): Promise<AuthzResult | undefined> {
    this.running ??= this.run().finally(() => (this.running = undefined))
    return this.running
  }

  private async tick(): Promise<void> {
    const r = await this.fetch()
    if (this.stopped) return
    const now = this.now()
    let delay: number
    if (r) delay = Math.max(MIN_DELAY, r.exp - RENEW_BEFORE - now)
    else if (this.lastState.startsWith('denied')) delay = DENIED_PAUSE
    else delay = Math.min(BACKOFF_MAX, BACKOFF_BASE * 2 ** Math.max(0, this.failures - 1))
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.tick(), delay)
    this.timer.unref?.()
  }

  private async run(): Promise<AuthzResult | undefined> {
    try {
      const bearer = await this.opts.bearer()
      if (!bearer) {
        this.failures++
        this.note('no-bearer', 'Skype-Token: noch kein eigener Token für api.spaces.skype.com')
        return undefined
      }
      const res = await this.opts.post(AUTHZ_URL, authzHeaders(bearer, !!this.current, this.opts.clientVersion?.()))
      if (res.status !== 200) {
        const kind = classifyAuthzStatus(res.status)
        if (kind === 'transient') this.failures++
        this.note(`${kind}:${res.status}`, `Skype-Token: authz antwortet mit HTTP ${res.status}, Teams nutzt den Skype-Token der Web-App`)
        return undefined
      }
      const r = parseAuthz(res.json, this.now())
      if (!r) {
        this.failures++
        this.note('no-token', 'Skype-Token: authz-Antwort ohne Skype-Token, Teams nutzt den Skype-Token der Web-App')
        return undefined
      }
      this.failures = 0
      this.current = r
      this.note('ok', '')
      this.opts.onResult(r)
      return r
    } catch (e) {
      this.failures++
      this.note(`error:${(e as Error).message}`, `Skype-Token: authz nicht erreichbar (${String((e as Error).message).slice(0, 80)})`)
      return undefined
    }
  }

  private note(state: string, line: string): void {
    if (state === this.lastState) return
    this.lastState = state
    if (line) this.opts.log?.(line)
  }
}
