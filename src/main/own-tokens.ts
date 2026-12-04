// Eigene Tokens eines Hauptkontos: holt sie mit SilentAuth über die Sitzung des Kontos, gleich nach dem
// Start und vor Ablauf, und legt sie in den TokenStore der Engine. Dort zählen sie neben den mitgelesenen
// Tokens der Web-App, eigene Anfragen nehmen den, der länger gilt.
//
// Mail und Kalender (Graph, Outlook) und die Teams-Dienste (Chat-Aggregator, Spaces, Präsenz, Substrate).
// Mit dem Spaces-Token holt TeamsAuthz Skype-Token und Dienstadressen. So kann der erste Abgleich laufen,
// bevor die Web-App geladen ist.
//
// Hauptkonto: alles im Heimatmandanten. Gastmandant ohne Web-App (guest): nur die Teams-Dienste, im
// Gastmandanten, über die Sitzung des Hauptkontos (dort liegen die Anmelde-Cookies). Tokens aus einem
// anderen Mandanten verwirft der TokenStore (ownTenant), dann fällt der Gastmandant auf die Web-App zurück.
//
// PLENUM_OWN_TEAMS=0 schaltet den Teams-Teil beim Hauptkonto ab (Vergleich vorher/nachher im Log).
import type { Session } from 'electron'
import type { Engine } from './engine/engine'
import { GRAPH_AUDIENCE, OUTLOOK_AUDIENCE, SilentAuth, TEAMS_WEB_CLIENT_ID, TEAMS_WEB_REDIRECT_URIS, type Failure } from './engine/silent-auth'
import { sessionTransport } from './engine/silent-auth-transport'
import { CHATSVCAGG_AUDIENCE, ownTeamsEnabled, SPACES_AUDIENCE, TEAMS_AUDIENCES, TeamsAuthz, type AuthzResult } from './engine/teams-auth'
import { decodeJwt, type Family } from './engine/tokens'
import { log } from './log'

export const MAIL_AUDIENCES = [GRAPH_AUDIENCE, OUTLOOK_AUDIENCE]

export interface OwnTokensOptions {
  teams?: boolean
  // Gastmandant ohne Web-App: Sitzung des Hauptkontos für die stille Anmeldung
  guest?: { session: () => Session }
  // Der eigene Weg geht nicht (Eingabe nötig, abgelehnt, falscher Mandant). Netzfehler zählen nicht.
  onFailure?: (kind: 'interaction' | 'config' | 'denied' | 'identity', detail: string) => void
}

export class OwnTokens {
  private auth?: SilentAuth
  private authz?: TeamsAuthz
  private startedAt = 0
  private first = false
  private firstSkype = false
  private readonly logged = new Set<string>()
  // Audiences, deren Scopes schon mit denen der Web-App verglichen im Log stehen
  private compared = new Set<string>()
  private readonly audiences: string[]
  private readonly teams: boolean
  private readonly guest: boolean

  constructor(
    private readonly engine: Engine,
    private readonly accountId: string,
    private readonly opts: OwnTokensOptions = {}
  ) {
    this.guest = !!opts.guest
    this.teams = this.guest || (opts.teams ?? ownTeamsEnabled())
    // Mail und Kalender gibt es nur beim Hauptkonto
    this.audiences = this.guest ? TEAMS_AUDIENCES : this.teams ? [...TEAMS_AUDIENCES, ...MAIL_AUDIENCES] : MAIL_AUDIENCES
  }

  get tenant(): string | undefined {
    return this.auth?.tenant
  }

  // Für diesen Mandanten starten (Heimat- oder Gastmandant). Ein anderer Mandant ersetzt den alten Stand ganz.
  start(tenant: string | undefined, loginHint: () => string | undefined): void {
    if (!tenant) return
    if (this.auth?.tenant === tenant.toLowerCase()) return
    const replaced = !!this.auth
    this.auth?.clear()
    this.authz?.clear()
    if (replaced) this.engine.tokens.clearOwn()
    this.startedAt = this.engine.startedAt || Date.now()
    this.first = false
    this.firstSkype = false
    this.logged.clear()
    this.compared.clear()
    const auth = new SilentAuth(sessionTransport(this.opts.guest?.session() ?? this.engine.ses), {
      tenant: tenant.toLowerCase(),
      loginHint,
      redirectUris: () => {
        const seen = this.engine.tokens.authRedirects.get(TEAMS_WEB_CLIENT_ID)
        return seen ? [seen, ...TEAMS_WEB_REDIRECT_URIS] : TEAMS_WEB_REDIRECT_URIS
      },
      log: (line) => log.info(`[${this.accountId}] ${line}`),
      onFailure: (f: Failure) => this.opts.onFailure?.(f.kind === 'config' ? 'config' : 'interaction', f.reason),
      onToken: (t) => {
        // Entra ID stellt für den Mandanten in der Adresse aus. Kommt doch ein anderer, nicht übernehmen.
        if (this.guest && t.tid?.toLowerCase() !== tenant.toLowerCase()) {
          this.once('identity', `Eigener Token aus einem anderen Mandanten verworfen (${hostOf(t.aud)})`)
          this.opts.onFailure?.('identity', 'Mandant')
          return
        }
        this.engine.tokens.addOwn(t)
        if (!this.first) {
          this.first = true
          log.info(`[${this.accountId}] Erster eigener Token nach ${this.elapsed()} s`)
        }
        this.once(`token:${t.aud}`, `Eigener Token ${hostOf(t.aud)} nach ${this.elapsed()} s`)
        if (this.teams && norm(t.aud) === SPACES_AUDIENCE) this.authz?.start()
        this.compareScopes()
      }
    })
    this.auth = auth
    if (this.teams) {
      this.authz = new TeamsAuthz({
        bearer: async () => (await auth.get(SPACES_AUDIENCE))?.token,
        post: async (url, headers) => {
          const res = await this.engine.request('authsvc', url, { method: 'POST', headers, timeout: 20_000 })
          return { status: res.status, json: await res.json().catch(() => undefined) }
        },
        clientVersion: () => this.engine.tokens.clientVersion,
        onResult: (r) => this.onAuthz(r, auth.current(SPACES_AUDIENCE)?.tid),
        onDenied: (status) => this.opts.onFailure?.('denied', `HTTP ${status}`),
        log: (line) => log.info(`[${this.accountId}] ${line}`)
      })
    }
    auth.keep(this.audiences)
  }

  stop(): void {
    this.auth?.stop()
    this.authz?.stop()
  }

  // Alles vergessen (Gastmandant wieder mit Web-App): Tokens im Speicher und im TokenStore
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

  private once(key: string, line: string): void {
    if (this.logged.has(key)) return
    this.logged.add(key)
    log.info(`[${this.accountId}] ${line}`)
  }

  // Einmal je Audience ins Log: Darf der eigene Token dasselbe wie der der Web-App? Nur Zahlen und
  // Scope-Namen. Dazu, ob Identität, Skype-Token und Adressen zu denen der Web-App passen (true/false).
  // Ruft der Takt des Kontos, bis alles einmal verglichen ist.
  compareScopes(): void {
    const auth = this.auth
    if (!auth) return
    for (const aud of this.audiences) {
      if (this.compared.has(aud)) continue
      const mine = auth.current(aud)
      const theirs = this.engine.tokens.capturedScopes((a) => norm(a) === aud || (aud === GRAPH_AUDIENCE && a === '00000003-0000-0000-c000-000000000000'))
      if (!mine || !theirs) continue
      const own = new Set((decodeJwt(mine.token)?.scp ?? '').split(/\s+/).filter(Boolean).map((s) => s.toLowerCase()))
      const web = new Set(theirs.map((s) => s.toLowerCase()))
      const missing = [...web].filter((s) => !own.has(s))
      const extra = [...own].filter((s) => !web.has(s))
      log.info(`[${this.accountId}] Scopes ${hostOf(aud)}: eigener Token ${own.size}, Web-App ${web.size}, fehlen ${missing.length}${missing.length ? ` (${missing.join(' ')})` : ''}, zusätzlich ${extra.length}${extra.length ? ` (${extra.join(' ')})` : ''}`)
      this.compared.add(aud)
    }
    if (this.teams) this.compareTeams()
  }

  // Passen eigene Werte zu denen der Web-App? Nur true/false ins Log, keine Werte.
  private compareTeams(): void {
    const tokens = this.engine.tokens
    if (!this.logged.has('cmp:identity')) {
      const mine = this.auth?.current(CHATSVCAGG_AUDIENCE)
      const web = [...tokens.bearers.values()].filter((t) => t.aud.includes('chatsvcagg')).sort((a, b) => (b.exp ?? 0) - (a.exp ?? 0))[0]
      if (mine && web) {
        const a = decodeJwt(mine.token)
        const b = decodeJwt(web.token)
        const same = !!a?.oid && a.oid === b?.oid && a.tid?.toLowerCase() === b?.tid?.toLowerCase()
        this.once('cmp:identity', `Identität eigener Token = Web-App: ${same}, Gast im eigenen Token: ${!!a?.idp}, Gast in der Web-App: ${!!b?.idp}`)
      }
    }
    if (!this.logged.has('cmp:skype') && tokens.ownSkype && tokens.skypeToken) {
      const a = skypeIdOf(tokens.ownSkype.token)
      const b = skypeIdOf(tokens.skypeToken.token)
      this.once('cmp:skype', `Skype-Token eigene Identität = Web-App: ${!!a && a === b}`)
    }
    // Welche Header die Web-App schickt (nur Namen) und mit welcher Versionskennung, für Abweichungen
    for (const f of ['chatsvc', 'csa', 'mt'] as Family[]) {
      const tpl = tokens.templates.get(f)
      if (tpl) this.once(`hdr:${f}`, `Header der Web-App ${f}: ${Object.keys(tpl.headers).sort().join(' ')}`)
    }
    if (tokens.clientVersion) this.once('hdr:version', `Versionskennung der Web-App: ${tokens.clientVersion.replace(/[^\w./-]/g, '').slice(0, 40)}`)
    if (!this.logged.has('cmp:bases') && tokens.ownBases.size) {
      const families: Family[] = ['chatsvc', 'csa', 'mt', 'presence', 'ams']
      // Präsenz und AMS fragt die Web-App nicht immer gleich ab, dann steht dort „unbekannt“
      if ((['chatsvc', 'csa', 'mt'] as Family[]).every((f) => !tokens.ownBases.has(f) || tokens.templates.has(f))) {
        const parts = families.filter((f) => tokens.ownBases.has(f)).map((f) => `${f} ${sameBase(tokens.ownBases.get(f), tokens.templates.get(f)?.base)}`)
        this.once('cmp:bases', `Dienstadressen eigene = Web-App: ${parts.join(', ')}`)
      }
    }
  }
}

// Gleiche Adresse? Region und Dienst zählen, nicht ob die Web-App /part/<partition> nimmt
function sameBase(a: string | undefined, b: string | undefined): string {
  if (!a || !b) return 'unbekannt'
  if (a === b) return 'true'
  const strip = (u: string) => u.replace(/\/part\/[^/]+$/, '').replace(/\/$/, '')
  return strip(a) === strip(b) ? 'true' : `false (${a.split('/').length - b.split('/').length} Pfadteile)`
}

// Wessen Skype-Token das ist (Claim skypeid), nur zum Vergleich, nie ins Log
function skypeIdOf(token: string): string | undefined {
  try {
    const part = token.split('.')[1]
    const c = JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))
    return typeof c.skypeid === 'string' ? c.skypeid : undefined
  } catch {
    return undefined
  }
}

function norm(aud: string): string {
  return aud.replace(/\/$/, '')
}

function hostOf(aud: string): string {
  try {
    return new URL(aud).hostname
  } catch {
    return aud
  }
}
