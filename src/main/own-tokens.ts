// Eigene Tokens eines Kontos: holt sie mit SilentAuth gleich nach dem Start und vor Ablauf und legt sie in
// den TokenStore der Engine. Mit dem Spaces-Token holt TeamsAuthz Skype-Token und Dienstadressen. Damit
// läuft das Konto ohne Teams-Web-App.
//
// Hauptkonto: Teams-Dienste, Mail und Kalender im Heimatmandanten, über die eigene Sitzung.
// Gastmandant (guest): nur die Teams-Dienste, im Gastmandanten, über die Sitzung des Hauptkontos (dort liegen
// die Anmelde-Cookies). Ein Token aus einem anderen Mandanten zählt als Fehler.
import type { Session } from 'electron'
import type { Engine } from './engine/engine'
import { GRAPH_AUDIENCE, OUTLOOK_AUDIENCE, SilentAuth, TEAMS_WEB_CLIENT_ID, TEAMS_WEB_REDIRECT_URIS } from './engine/silent-auth'
import { sessionTransport } from './engine/silent-auth-transport'
import { SPACES_AUDIENCE, TEAMS_AUDIENCES, TeamsAuthz, type AuthzResult } from './engine/teams-auth'
import { log } from './log'

export const MAIL_AUDIENCES = [GRAPH_AUDIENCE, OUTLOOK_AUDIENCE]

// Warum der eigene Weg für das Konto nicht geht: Eingabe nötig, Anmeldung abgelehnt, Teams lehnt ab, Token
// aus einem anderen Mandanten
export type OwnFailure = 'interaction' | 'config' | 'denied' | 'identity'

export interface OwnTokensOptions {
  // Gastmandant: Sitzung des Hauptkontos für die stille Anmeldung
  guest?: { session: () => Session }
  // Netzfehler zählen nicht, die wiederholt SilentAuth selbst
  onFailure?: (kind: OwnFailure, detail: string) => void
}

export class OwnTokens {
  private auth?: SilentAuth
  private authz?: TeamsAuthz
  private startedAt = 0
  private first = false
  private firstSkype = false
  private readonly audiences: string[]

  constructor(
    private readonly engine: Engine,
    private readonly accountId: string,
    private readonly opts: OwnTokensOptions = {}
  ) {
    this.audiences = opts.guest ? TEAMS_AUDIENCES : [...TEAMS_AUDIENCES, ...MAIL_AUDIENCES]
  }

  get tenant(): string | undefined {
    return this.auth?.tenant
  }

  // Für diesen Mandanten starten. Ein anderer Mandant ersetzt den alten Stand ganz.
  start(tenant: string | undefined, loginHint: () => string | undefined): void {
    if (!tenant) return
    const tid = tenant.toLowerCase()
    if (this.auth?.tenant === tid) return
    if (this.auth) this.clear()
    this.startedAt = this.engine.startedAt || Date.now()
    this.first = false
    this.firstSkype = false
    const auth = new SilentAuth(sessionTransport(this.opts.guest?.session() ?? this.engine.ses), {
      tenant: tid,
      loginHint,
      redirectUris: () => {
        const seen = this.engine.tokens.authRedirects.get(TEAMS_WEB_CLIENT_ID)
        return seen ? [seen, ...TEAMS_WEB_REDIRECT_URIS] : TEAMS_WEB_REDIRECT_URIS
      },
      log: (line) => log.info(`[${this.accountId}] ${line}`),
      onFailure: (f) => {
        if (this.auth === auth) this.opts.onFailure?.(f.kind === 'config' ? 'config' : 'interaction', f.reason)
      },
      onToken: (t) => {
        // Verspätete Antwort nach clear() oder einem Mandantenwechsel
        if (this.auth !== auth) return
        // Entra ID stellt für den Mandanten in der Adresse aus. Kommt beim Gastmandanten doch ein anderer, nicht übernehmen.
        if (this.opts.guest && t.tid?.toLowerCase() !== tid) return this.opts.onFailure?.('identity', 'Mandant')
        this.engine.tokens.addOwn(t)
        if (!this.first) {
          this.first = true
          log.info(`[${this.accountId}] Erster eigener Token nach ${this.elapsed()} s`)
        }
        if (norm(t.aud) === SPACES_AUDIENCE) this.authz?.start()
      }
    })
    this.auth = auth
    this.authz = new TeamsAuthz({
      bearer: async () => (await auth.get(SPACES_AUDIENCE))?.token,
      post: async (url, headers) => {
        const res = await this.engine.request('authsvc', url, { method: 'POST', headers, timeout: 20_000 })
        return { status: res.status, json: await res.json().catch(() => undefined) }
      },
      clientVersion: () => this.engine.tokens.clientVersion,
      onResult: (r) => {
        if (this.auth === auth) this.onAuthz(r, auth.current(SPACES_AUDIENCE)?.tid)
      },
      onDenied: (status) => {
        if (this.auth === auth) this.opts.onFailure?.('denied', `HTTP ${status}`)
      },
      log: (line) => log.info(`[${this.accountId}] ${line}`)
    })
    auth.keep(this.audiences)
  }

  stop(): void {
    this.auth?.stop()
    this.authz?.stop()
  }

  // Alles vergessen: Tokens im Speicher und im TokenStore
  clear(): void {
    this.auth?.clear()
    this.authz?.clear()
    this.auth = undefined
    this.authz = undefined
    this.engine.tokens.clearOwn()
  }

  // Wieder aufnehmen nach stop(), mit dem Stand im Speicher
  resume(): void {
    this.auth?.keep(this.audiences)
    this.authz?.start()
  }

  private onAuthz(r: AuthzResult, tid: string | undefined): void {
    this.engine.tokens.setOwnAuthz({ ...r, tid })
    if (this.firstSkype) return
    this.firstSkype = true
    const families = Object.keys(r.bases)
    log.info(`[${this.accountId}] Skype-Token und Dienstadressen nach ${this.elapsed()} s: ${families.length} Adressen (${families.join(', ') || 'keine'}), gültig ${Math.round((r.exp - Date.now()) / 60_000)} min`)
  }

  private elapsed(): string {
    return ((Date.now() - this.startedAt) / 1000).toFixed(1)
  }
}

function norm(aud: string): string {
  return aud.replace(/\/$/, '')
}
