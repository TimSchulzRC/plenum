// Eigene Tokens für Mail und Kalender eines Hauptkontos: holt sie mit SilentAuth über die Sitzung des
// Kontos, gleich nach dem Start und vor Ablauf, und legt sie in den TokenStore der Engine. Dort zählen
// sie neben den mitgelesenen Tokens der Web-App, eigene Anfragen nehmen den, der länger gilt.
// Graph und Outlook gehören zum Heimatmandanten, deshalb nur für Hauptkonten, nicht je Gastmandant.
import type { Engine } from './engine/engine'
import { GRAPH_AUDIENCE, OUTLOOK_AUDIENCE, SilentAuth, TEAMS_WEB_CLIENT_ID, TEAMS_WEB_REDIRECT_URIS } from './engine/silent-auth'
import { sessionTransport } from './engine/silent-auth-transport'
import { decodeJwt } from './engine/tokens'
import { log } from './log'

export const MAIL_AUDIENCES = [GRAPH_AUDIENCE, OUTLOOK_AUDIENCE]

export class OwnTokens {
  private auth?: SilentAuth
  private startedAt = 0
  private first = false
  // Audiences, deren Scopes schon mit denen der Web-App verglichen im Log stehen
  private compared = new Set<string>()

  constructor(
    private readonly engine: Engine,
    private readonly accountId: string,
    private readonly audiences: string[] = MAIL_AUDIENCES
  ) {}

  get tenant(): string | undefined {
    return this.auth?.tenant
  }

  // Für diesen Heimatmandanten starten. Ein anderer Mandant ersetzt den alten Stand ganz.
  start(tenant: string | undefined, loginHint: () => string | undefined): void {
    if (!tenant) return
    if (this.auth?.tenant === tenant.toLowerCase()) return
    this.auth?.clear()
    this.startedAt = Date.now()
    this.first = false
    this.compared.clear()
    this.auth = new SilentAuth(sessionTransport(this.engine.ses), {
      tenant: tenant.toLowerCase(),
      loginHint,
      redirectUris: () => {
        const seen = this.engine.tokens.authRedirects.get(TEAMS_WEB_CLIENT_ID)
        return seen ? [seen, ...TEAMS_WEB_REDIRECT_URIS] : TEAMS_WEB_REDIRECT_URIS
      },
      log: (line) => log.info(`[${this.accountId}] ${line}`),
      onToken: (t) => {
        this.engine.tokens.addOwn(t)
        if (!this.first) {
          this.first = true
          log.info(`[${this.accountId}] Erster eigener Token nach ${((Date.now() - this.startedAt) / 1000).toFixed(1)} s`)
        }
        this.compareScopes()
      }
    })
    this.auth.keep(this.audiences)
  }

  stop(): void {
    this.auth?.stop()
  }

  // Wieder aufnehmen nach stop(), mit dem Stand im Speicher
  resume(): void {
    this.auth?.keep(this.audiences)
  }

  // Einmal je Audience ins Log: Darf der eigene Token dasselbe wie der der Web-App? Nur Zahlen und
  // Scope-Namen. Ruft der Takt des Kontos, bis beide Tokens einmal da waren.
  compareScopes(): void {
    const auth = this.auth
    if (!auth || this.compared.size >= this.audiences.length) return
    for (const aud of this.audiences) {
      if (this.compared.has(aud)) continue
      const mine = auth.current(aud)
      const host = new URL(aud).hostname
      const theirs = this.engine.tokens.capturedScopes((a) => a.replace(/\/$/, '') === aud || (aud === GRAPH_AUDIENCE && a === '00000003-0000-0000-c000-000000000000'))
      if (!mine || !theirs) continue
      const own = new Set((decodeJwt(mine.token)?.scp ?? '').split(/\s+/).filter(Boolean).map((s) => s.toLowerCase()))
      const web = new Set(theirs.map((s) => s.toLowerCase()))
      const missing = [...web].filter((s) => !own.has(s))
      const extra = [...own].filter((s) => !web.has(s))
      log.info(`[${this.accountId}] Scopes ${host}: eigener Token ${own.size}, Web-App ${web.size}, fehlen ${missing.length}${missing.length ? ` (${missing.join(' ')})` : ''}, zusätzlich ${extra.length}${extra.length ? ` (${extra.join(' ')})` : ''}`)
      this.compared.add(aud)
    }
  }
}

