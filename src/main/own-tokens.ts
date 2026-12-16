// Eigene Tokens eines Kontos: holt sie mit SilentAuth gleich nach dem Start und vor Ablauf und legt sie in
// den TokenStore der Engine. Mit dem Spaces-Token holt TeamsAuthz Skype-Token und Dienstadressen. Damit
// läuft das Konto ohne Teams-Web-App.
//
// Hauptkonto: Teams-Dienste, Mail und Kalender im Heimatmandanten, über die eigene Sitzung. Solange der
// Heimatmandant nicht bekannt ist (neues Konto), über ORGANIZATIONS: Entra ID stellt dann für den Mandanten
// aus, in dem das Konto Mitglied ist.
// Gastmandant (guest): nur die Teams-Dienste, im Gastmandanten, über die Sitzung des Hauptkontos (dort liegen
// die Anmelde-Cookies). Ein Token aus einem anderen Mandanten zählt als Fehler.
//
// Ohne Electron, damit die iPhone-App dieselbe Logik nimmt: Den Netzweg der Anmeldung (AuthTransport) und den
// der Dienste (ApiEngine) reicht das Konto herein. Am Desktop sind das die Sitzung (silent-auth-transport.ts)
// und die Engine, in der iPhone-App fetch und eine versteckte WebView für /authorize.
import type { ApiEngine } from './engine/api-engine'
import type { Logger } from './engine/logger'
import { GRAPH_AUDIENCE, otherAccount, OUTLOOK_AUDIENCE, SilentAuth, type AuthCrypto, type AuthTransport } from './engine/silent-auth'
import { SPACES_AUDIENCE, TEAMS_AUDIENCES, TeamsAuthz, type AuthzResult } from './engine/teams-auth'

export const MAIL_AUDIENCES = [GRAPH_AUDIENCE, OUTLOOK_AUDIENCE]
// Mandant für ein Konto, dessen Heimatmandant noch nicht bekannt ist
export const ORGANIZATIONS = 'organizations'

// Warum der eigene Weg für das Konto nicht geht: Eingabe nötig, Anmeldung abgelehnt, Teams lehnt ab, Token
// aus einem anderen Mandanten
export type OwnFailure = 'interaction' | 'config' | 'denied' | 'identity'

export interface OwnTokensOptions {
  // Netzweg der stillen Anmeldung, je Start neu geholt. Beim Gastmandanten über die Sitzung des Hauptkontos.
  transport: () => AuthTransport
  crypto: AuthCrypto
  log: Logger
  // Gastmandant: nur die Teams-Dienste, nur Tokens aus seinem Mandanten
  guest?: boolean
  // Netzfehler zählen nicht, die wiederholt SilentAuth selbst
  onFailure?: (kind: OwnFailure, detail: string) => void
}

// Was OwnTokens von der Engine braucht: den TokenStore, authz über request und die Startzeit fürs Log
export type OwnTokensEngine = ApiEngine & { readonly startedAt: number }

export class OwnTokens {
  private auth?: SilentAuth
  private authz?: TeamsAuthz
  private startedAt = 0
  private first = false
  private firstSkype = false
  private readonly audiences: string[]
  private readonly engine: OwnTokensEngine
  private readonly accountId: string
  private readonly opts: OwnTokensOptions

  constructor(engine: OwnTokensEngine, accountId: string, opts: OwnTokensOptions) {
    this.engine = engine
    this.accountId = accountId
    this.opts = opts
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
    const log = this.opts.log
    const auth = new SilentAuth(this.opts.transport(), {
      tenant: tid,
      crypto: this.opts.crypto,
      loginHint,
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
          this.opts.log.info(`[${this.accountId}] Erster eigener Token nach ${this.elapsed()} s`)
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

  // Token für eine Zusatzfunktion bei Bedarf, nur im Hauptkonto (Heimatmandant). Fehlt er, bleibt das Konto
  // angemeldet und fragt nicht nach einer neuen Anmeldung.
  async token(audience: string): Promise<string | undefined> {
    if (this.opts.guest) return undefined
    return (await this.auth?.get(audience, true))?.token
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

  // Anmeldung im Anmeldefenster im Mandanten des Kontos. Das Fenster muss die Sitzung nehmen, deren Cookies die
  // stille Anmeldung nimmt (beim Gastmandanten die des Hauptkontos). undefined: noch nicht gestartet.
  signIn(): { url: string; redirectUri: string; complete: (location: string) => Promise<boolean> } | undefined {
    const auth = this.auth
    if (!auth) return undefined
    // Die Audience, an der es hing (andere holt danach der Refresh-Token). Nur dasselbe Konto: Wählt man im
    // Fenster ein anderes, gehörten Skype-Token und die übrigen Tokens zu zwei Personen.
    const req = auth.interactive(auth.blockedAudience ?? SPACES_AUDIENCE, (t) => (otherAccount(t, this.engine.tokens.identity()) ? 'anderes Konto gewählt' : undefined))
    return {
      ...req,
      complete: async (location) => {
        const ok = await req.complete(location)
        if (ok && this.auth === auth) void this.authz?.fetch()
        return ok
      }
    }
  }

  // Die Dienste lehnen die Tokens ab („Neu verbinden“ oder 401): neu holen, auch den Skype-Token
  renew(): void {
    this.auth?.renew()
    void this.authz?.fetch()
  }

  private onAuthz(r: AuthzResult, tid: string | undefined): void {
    this.engine.tokens.setOwnAuthz({ ...r, tid })
    if (this.firstSkype) return
    this.firstSkype = true
    const families = Object.keys(r.bases)
    this.opts.log.info(`[${this.accountId}] Skype-Token und Dienstadressen nach ${this.elapsed()} s: ${families.length} Adressen (${families.join(', ') || 'keine'}), gültig ${Math.round((r.exp - Date.now()) / 60_000)} min`)
  }

  private elapsed(): string {
    return ((Date.now() - this.startedAt) / 1000).toFixed(1)
  }
}

function norm(aud: string): string {
  return aud.replace(/\/$/, '')
}
