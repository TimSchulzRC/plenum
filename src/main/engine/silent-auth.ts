// Eigene Tokens für die schon angemeldete Sitzung eines Kontos: stille Anmeldung bei Entra ID
// (Authorization Code mit PKCE, prompt=none) mit den Anmelde-Cookies der Konto-Partition, so wie es die
// Teams-Web-App intern macht. Danach erneuert der Refresh-Token weitere Audiences ohne neue Anmeldung.
// Ohne Electron- und Node-Abhängigkeit: den Netzweg liefert ein AuthTransport (silent-auth-transport.ts),
// Zufall und SHA-256 für PKCE ein AuthCrypto (auth-crypto.ts am Desktop).
//
// Tokens, Codes und Refresh-Tokens bleiben im Speicher, kein Wert geht ins Log. Verlangt Microsoft
// eine Eingabe (Anmeldung, MFA, Richtlinien), wird nichts umgangen: Das Konto zeigt dann „Anmeldung nötig“,
// die Anmeldung läuft im Anmeldefenster (sign-in.ts), danach geht es mit retry() still weiter.
import { bytesToBase64Url, utf8Encode } from '@shared/base64'
import { decodeJwt } from './tokens'

// Client der Teams-Web-App und Redirect-URIs für die stille Anmeldung, in dieser Reihenfolge versucht.
// Als Single-Page-App gilt der Code nur mit dem Origin der Redirect-URI. Die Redirect-URI, die die Web-App
// selbst nimmt, kommt zuerst (TokenStore.authRedirectUri).
export const TEAMS_WEB_CLIENT_ID = '5e3ce6c0-2b1f-4285-8d4b-75ee78787346'
export const TEAMS_WEB_REDIRECT_URIS = ['https://teams.microsoft.com/v2', 'https://teams.microsoft.com/v2/', 'https://teams.microsoft.com/go', 'https://teams.microsoft.com/']
export const LOGIN_ORIGIN = 'https://login.microsoftonline.com'

// Audiences, die die App selbst holt
export const GRAPH_AUDIENCE = 'https://graph.microsoft.com'
export const OUTLOOK_AUDIENCE = 'https://outlook.office.com'

export interface OwnToken {
  token: string
  aud: string
  tid?: string
  exp: number
}

// Ergebnis der Anfrage an /authorize: die Weiterleitung an die Redirect-URI (mit Code oder Fehler) oder
// eine Seite, die eine Eingabe will
export type AuthorizeResult = { location: string } | { page: number; aadsts?: string } | { failed: string }

export interface AuthTransport {
  // GET mit den Cookies der Sitzung, Weiterleitungen nur innerhalb der Anmelde-Hosts folgen, bei der
  // Redirect-URI anhalten (nicht laden)
  authorize(url: string, redirectUri: string): Promise<AuthorizeResult>
  // POST an den Token-Endpunkt, ohne Cookies, mit diesem Origin
  token(url: string, body: string, origin: string): Promise<{ status: number; json: Record<string, unknown> }>
}

// Zufall und Hash für PKCE, state und nonce. Am Desktop node:crypto, in der iPhone-App expo-crypto und sha256
// aus src/shared/sha256.ts (synchron, Hermes hat kein crypto.subtle).
export interface AuthCrypto {
  randomBytes(n: number): Uint8Array
  sha256(data: Uint8Array): Uint8Array
  randomUUID(): string
}

export interface SilentAuthOptions {
  tenant: string
  crypto: AuthCrypto
  loginHint?: () => string | undefined
  clientId?: string
  // Kandidaten für die Redirect-URI, die erste passende bleibt
  redirectUris?: () => string[]
  now?: () => number
  log?: (line: string) => void
  onToken?: (t: OwnToken) => void
  // Microsoft will eine Eingabe oder lehnt die Anmeldung ab (nicht bei Netzfehlern)
  onFailure?: (f: Failure) => void
}

// Ein Token gilt als frisch, solange er noch mindestens so lange läuft
export const FRESH_MARGIN = 5 * 60_000
// Erneuern so lange vor Ablauf, frühestens nach dieser Zeit
export const RENEW_BEFORE = 10 * 60_000
const MIN_DELAY = 30_000
// Nach Fehlern im Netz: 1, 2, 4 … Minuten, höchstens 15
const BACKOFF_BASE = 60_000
const BACKOFF_MAX = 15 * 60_000
// Microsoft will eine Eingabe: so lange nicht still versuchen (nach dem Anmeldefenster sofort, retry())
export const INTERACTION_PAUSE = 30 * 60_000
// Falsche Einstellung (Redirect-URI, Client): bis zum nächsten Start nicht mehr versuchen
const CONFIG_PAUSE = 24 * 3600_000
// Refresh-Tokens einer Single-Page-App laufen nach 24 Stunden ab, egal wie oft man sie nutzt
const SPA_REFRESH_LIFETIME = 24 * 3600_000

export type Failure = { kind: 'interaction' | 'config' | 'transient'; reason: string }

const INTERACTION_ERRORS = new Set(['interaction_required', 'login_required', 'consent_required', 'account_selection_required'])
// AADSTS-Codes, bei denen eine stille Anmeldung nie klappt, weil eine Einstellung nicht passt
const CONFIG_CODES = new Set(['AADSTS50011', 'AADSTS700016', 'AADSTS9002326', 'AADSTS9002327', 'AADSTS9002325', 'AADSTS50148', 'AADSTS900144', 'AADSTS90014'])

export function aadstsOf(text: unknown): string | undefined {
  return typeof text === 'string' ? text.match(/AADSTS\d+/)?.[0] : undefined
}

// Fehler von Entra ID einordnen: Eingabe nötig, falsche Einstellung oder vorübergehend
export function classifyAuthError(error: string | undefined, aadsts: string | undefined): Failure['kind'] {
  if (aadsts && CONFIG_CODES.has(aadsts)) return 'config'
  if (error && INTERACTION_ERRORS.has(error)) return 'interaction'
  if (error === 'invalid_client' || error === 'unauthorized_client' || error === 'invalid_request') return 'config'
  if (error === 'invalid_grant') return 'interaction'
  if (error === 'temporarily_unavailable' || error === 'server_error') return 'transient'
  return error ? 'interaction' : 'transient'
}

export function pkcePair(crypto: AuthCrypto): { verifier: string; challenge: string } {
  const verifier = bytesToBase64Url(crypto.randomBytes(32))
  return { verifier, challenge: bytesToBase64Url(crypto.sha256(utf8Encode(verifier))) }
}

export function scopeFor(audience: string): string {
  return `${audience.replace(/\/$/, '')}/.default openid profile offline_access`
}

// interactive: ohne prompt=none, Entra ID zeigt dann die Anmeldung, wenn sie eine Eingabe braucht
export function authorizeUrl(p: { tenant: string; clientId: string; redirectUri: string; audience: string; challenge: string; state: string; nonce: string; loginHint?: string; interactive?: boolean }): string {
  const q = new URLSearchParams({
    client_id: p.clientId,
    response_type: 'code',
    redirect_uri: p.redirectUri,
    response_mode: 'fragment',
    scope: scopeFor(p.audience),
    code_challenge: p.challenge,
    code_challenge_method: 'S256',
    state: p.state,
    nonce: p.nonce,
    client_info: '1'
  })
  if (!p.interactive) q.set('prompt', 'none')
  if (p.loginHint) q.set('login_hint', p.loginHint)
  return `${LOGIN_ORIGIN}/${encodeURIComponent(p.tenant)}/oauth2/v2.0/authorize?${q}`
}

export function tokenUrl(tenant: string): string {
  return `${LOGIN_ORIGIN}/${encodeURIComponent(tenant)}/oauth2/v2.0/token`
}

// Weiterleitung an die Redirect-URI lesen. Ein fremder state zählt wie ein Fehler: Dann gehört die
// Antwort nicht zu dieser Anfrage. undefined: keine Weiterleitung an die Redirect-URI.
export function parseAuthRedirect(location: string, redirectUri: string, state: string): { code: string } | { error: string; aadsts?: string } | undefined {
  if (!sameRedirect(location, redirectUri)) return undefined
  const u = new URL(location)
  const p = new URLSearchParams(u.hash.slice(1) || u.search.slice(1))
  if (p.get('state') !== state) return { error: 'state_mismatch' }
  const code = p.get('code')
  if (code) return { code }
  return { error: p.get('error') || 'no_code', aadsts: aadstsOf(p.get('error_description')) }
}

// Zeigt die Adresse auf die Redirect-URI? Nur Origin und Pfad zählen, Code und state stehen im Fragment.
export function sameRedirect(location: string, redirectUri: string): boolean {
  try {
    const a = new URL(location)
    const b = new URL(redirectUri)
    return a.origin === b.origin && a.pathname.replace(/\/$/, '') === b.pathname.replace(/\/$/, '')
  } catch {
    return false
  }
}

// Adressen mit Codes oder Tokens fürs Log: Werte der heiklen Parameter (Query und Fragment) ersetzen
const SECRET_PARAMS = /([?#&](?:code|id_token|access_token|refresh_token|client_info|session_state|code_verifier|login_hint|state|nonce)=)[^&#]*/gi
export function redactAuthUrl(url: string): string {
  return url.replace(SECRET_PARAMS, '$1…')
}

// Wann ein Token erneuert werden soll (Wartezeit ab jetzt)
export function renewDelay(exp: number, now: number): number {
  return Math.max(MIN_DELAY, exp - RENEW_BEFORE - now)
}

export function backoffDelay(failures: number): number {
  return Math.min(BACKOFF_MAX, BACKOFF_BASE * 2 ** Math.max(0, failures - 1))
}

class AuthFailure extends Error {
  readonly failure: Failure
  constructor(failure: Failure) {
    super(failure.reason)
    this.failure = failure
  }
}

// Gehört der Token aus dem Anmeldefenster zu einer anderen Person als die Identität der Sitzung (aus den
// eigenen Tokens, TokenStore.identity)? Objekt-IDs gelten je Mandant, ein anderer Mandant ist also auch eine
// andere Person. Ohne Identität (neues Konto, noch kein eigener Token): nein.
export function otherAccount(t: OwnToken, me: { oid?: string; tid?: string }): boolean {
  if (!me.oid) return false
  if (me.tid && t.tid?.toLowerCase() !== me.tid.toLowerCase()) return true
  return decodeJwt(t.token)?.oid !== me.oid
}

// Eigene Tokens eines Kontos in einem Mandanten, je Audience. Gleichzeitige Anfragen für dieselbe Audience
// teilen sich eine Anmeldung, ein Refresh-Token im Speicher bedient alle Audiences.
export class SilentAuth {
  private readonly tokens = new Map<string, OwnToken>()
  private readonly running = new Map<string, Promise<OwnToken | undefined>>()
  private queue: Promise<unknown> = Promise.resolve()
  private refresh?: { value: string; exp: number }
  private pausedUntil = 0
  private failures = 0
  // Zuletzt geloggter Zustand, damit jede Ursache nur einmal im Log steht
  private lastState = ''
  private readonly loggedOk = new Set<string>()
  private readonly clientId: string
  // Redirect-URI, mit der es geklappt hat
  private redirectUri?: string
  private readonly now: () => number
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private stopped = false
  // Zählt clear(): Ein Austausch, der davor begann, speichert danach nichts mehr
  private cleared = 0
  // Audience, für die Microsoft zuletzt eine Eingabe wollte (die nimmt das Anmeldefenster)
  private blocked?: string

  private readonly transport: AuthTransport
  private readonly opts: SilentAuthOptions

  constructor(transport: AuthTransport, opts: SilentAuthOptions) {
    this.transport = transport
    this.opts = opts
    this.clientId = opts.clientId ?? TEAMS_WEB_CLIENT_ID
    this.now = opts.now ?? Date.now
  }

  get tenant(): string {
    return this.opts.tenant
  }

  get blockedAudience(): string | undefined {
    return this.blocked
  }

  // Gültiger eigener Token dieser Audience (läuft noch mindestens FRESH_MARGIN), sonst undefined
  current(audience: string): OwnToken | undefined {
    const t = this.tokens.get(norm(audience))
    return t && t.exp - this.now() > FRESH_MARGIN ? t : undefined
  }

  // Grund, warum es gerade keine eigenen Tokens gibt (für Diagnose), undefined: kein Problem
  get pausedReason(): string | undefined {
    return this.now() < this.pausedUntil ? this.lastState.replace(/^\w+:/, '') : undefined
  }

  // Token holen: frischer im Speicher, sonst Refresh-Token, sonst stille Anmeldung. undefined, wenn es
  // gerade nicht geht. optional: eine Ressource nur für eine Zusatzfunktion (Transkription). Ihr Fehler pausiert
  // die übrigen Tokens nicht und verlangt keine neue Anmeldung.
  get(audience: string, optional = false): Promise<OwnToken | undefined> {
    const aud = norm(audience)
    const fresh = this.current(aud)
    if (fresh) return Promise.resolve(fresh)
    const run = this.running.get(aud)
    if (run) return run
    if (this.now() < this.pausedUntil) return Promise.resolve(undefined)
    // Audiences nacheinander: Die zweite nimmt dann den Refresh-Token der ersten statt einer zweiten Anmeldung
    const p = this.queue
      // Nach stop() oder clear() startet auch eine schon eingereihte Anfrage nicht mehr
      .then(() => this.current(aud) ?? (this.stopped || this.now() < this.pausedUntil ? undefined : this.acquire(aud, optional)))
      .finally(() => this.running.delete(aud))
    this.running.set(aud, p)
    this.queue = p.catch(() => undefined)
    return p
  }

  // Diese Audiences frisch halten: sofort holen, vor Ablauf erneuern, nach Fehlern später wieder
  keep(audiences: string[]): void {
    this.stopped = false
    for (const a of audiences) void this.tick(norm(a))
  }

  stop(): void {
    this.stopped = true
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
  }

  // Gleich wieder versuchen, etwa nach der Anmeldung im Anmeldefenster: Pause und Fehlerzähler zurücksetzen,
  // die frisch gehaltenen Audiences neu holen
  retry(): void {
    this.pausedUntil = 0
    this.failures = 0
    this.lastState = ''
    if (this.stopped) return
    for (const aud of [...this.timers.keys()]) void this.tick(aud)
  }

  // Tokens im Speicher verwerfen (Dienste lehnen sie ab, etwa nach einem Widerruf): neu per Refresh-Token
  // oder stiller Anmeldung holen
  renew(): void {
    this.tokens.clear()
    this.retry()
  }

  // Alles vergessen, etwa beim Abmelden
  clear(): void {
    this.stop()
    this.cleared++
    this.tokens.clear()
    this.refresh = undefined
  }

  private async tick(aud: string): Promise<void> {
    const t = await this.get(aud)
    if (this.stopped) return
    const now = this.now()
    const delay = t ? renewDelay(t.exp, now) : Math.max(MIN_DELAY, this.pausedUntil - now)
    clearTimeout(this.timers.get(aud))
    const timer = setTimeout(() => void this.tick(aud), delay)
    timer.unref?.()
    this.timers.set(aud, timer)
  }

  // Anmeldung im Anmeldefenster: Adresse für /authorize mit Eingabe. complete() löst die Weiterleitung an die
  // Redirect-URI ein (Code mit PKCE) und holt danach alle frisch gehaltenen Audiences über den Refresh-Token.
  // false: abgebrochen, abgelehnt oder von check verworfen (anderes Konto), der Grund steht im Log.
  interactive(audience: string, check?: (t: OwnToken) => string | undefined): { url: string; redirectUri: string; complete: (location: string) => Promise<boolean> } {
    const aud = norm(audience)
    const redirectUri = this.redirectUri ?? this.opts.redirectUris?.()[0] ?? TEAMS_WEB_REDIRECT_URIS[0]
    const { verifier, challenge } = pkcePair(this.opts.crypto)
    const state = this.opts.crypto.randomUUID()
    const url = authorizeUrl({ tenant: this.opts.tenant, clientId: this.clientId, redirectUri, audience: aud, challenge, state, nonce: this.opts.crypto.randomUUID(), loginHint: this.opts.loginHint?.(), interactive: true })
    const complete = async (location: string): Promise<boolean> => {
      const r = parseAuthRedirect(location, redirectUri, state)
      if (!r || 'error' in r) {
        this.opts.log?.(`Anmeldung im Fenster ohne Code (${r ? (r.aadsts ?? r.error) : 'fremde Adresse'})`)
        return false
      }
      const body = new URLSearchParams({ client_id: this.clientId, grant_type: 'authorization_code', code: r.code, redirect_uri: redirectUri, code_verifier: verifier, scope: scopeFor(aud), client_info: '1' })
      // In die Reihe der stillen Versuche: Ein älterer, der noch läuft, kann danach die Anmeldung nicht mehr verwerfen
      const run = this.queue.then(async () => {
        // Nach stop() oder clear() (Konto entfernt, anderer Mandant) nichts mehr einlösen oder speichern
        if (this.stopped) throw new Error('beendet')
        const before = this.refresh
        const cleared = this.cleared
        const t = await this.redeem(aud, body, redirectUri)
        if (this.cleared !== cleared || this.stopped) {
          this.refresh = this.cleared !== cleared ? undefined : before
          throw new Error('beendet')
        }
        const bad = check?.(t)
        if (bad) {
          this.refresh = before
          throw new Error(bad)
        }
        // Gleich hier, ohne await dazwischen: Ein clear() danach verwirft den Token wieder
        this.redirectUri = redirectUri
        this.accept(aud, t)
      })
      this.queue = run.catch(() => undefined)
      try {
        await run
        this.opts.log?.('Anmeldung im Fenster abgeschlossen')
        this.retry()
        return true
      } catch (e) {
        this.opts.log?.(`Anmeldung im Fenster: Code nicht eingelöst (${e instanceof AuthFailure ? e.failure.reason : String((e as Error).message).slice(0, 80)})`)
        return false
      }
    }
    return { url, redirectUri, complete }
  }

  private accept(aud: string, t: OwnToken): void {
    this.failures = 0
    if (this.blocked === aud) this.blocked = undefined
    this.tokens.set(aud, t)
    this.note(`ok:${aud}`, `Eigener Token für ${hostOf(aud)} geholt, gültig ${Math.round((t.exp - this.now()) / 60_000)} min`)
    this.opts.onToken?.(t)
  }

  private async acquire(aud: string, optional: boolean): Promise<OwnToken | undefined> {
    try {
      const t = (await this.viaRefresh(aud, optional)) ?? (await this.viaAuthorize(aud))
      this.accept(aud, t)
      return t
    } catch (e) {
      const f: Failure = e instanceof AuthFailure ? e.failure : { kind: 'transient', reason: (e as Error).message?.slice(0, 120) || 'Fehler' }
      if (optional) {
        this.opts.log?.(`Eigener Token für ${hostOf(aud)} nicht verfügbar (${f.reason})`)
        return undefined
      }
      const now = this.now()
      if (f.kind === 'interaction') {
        this.refresh = undefined
        this.blocked = aud
        this.pausedUntil = now + INTERACTION_PAUSE
        this.note(`interaction:${f.reason}`, `Eigene Tokens: Microsoft verlangt eine Eingabe (${f.reason})`)
      } else if (f.kind === 'config') {
        this.pausedUntil = now + CONFIG_PAUSE
        this.note(`config:${f.reason}`, `Eigene Tokens: Anmeldung abgelehnt (${f.reason})`)
      } else {
        this.failures++
        this.pausedUntil = now + backoffDelay(this.failures)
        this.note(`transient:${f.reason}`, `Eigene Tokens: nicht erreichbar (${f.reason}), neuer Versuch in ${Math.round(backoffDelay(this.failures) / 60_000)} min`)
      }
      if (f.kind !== 'transient') this.opts.onFailure?.(f)
      return undefined
    }
  }

  private async viaRefresh(aud: string, optional: boolean): Promise<OwnToken | undefined> {
    const rt = this.refresh
    if (!rt || !this.redirectUri || rt.exp - this.now() < FRESH_MARGIN) return undefined
    const body = new URLSearchParams({ client_id: this.clientId, grant_type: 'refresh_token', refresh_token: rt.value, scope: scopeFor(aud), client_info: '1' })
    try {
      return await this.redeem(aud, body, this.redirectUri)
    } catch (e) {
      // Refresh-Token verbraucht oder widerrufen: noch einmal still anmelden. Netzfehler gehen nach oben.
      if (e instanceof AuthFailure && e.failure.kind !== 'transient') {
        // Lehnt Entra ID nur die Zusatz-Ressource ab, bleibt der Refresh-Token für die übrigen
        if (!optional) this.refresh = undefined
        return undefined
      }
      throw e
    }
  }

  // Redirect-URIs der Reihe nach, bis Entra ID eine annimmt (AADSTS50011: passt nicht zum Client)
  private async viaAuthorize(aud: string): Promise<OwnToken> {
    const candidates = this.redirectUri ? [this.redirectUri] : [...new Set(this.opts.redirectUris?.() ?? TEAMS_WEB_REDIRECT_URIS)]
    let last: unknown
    for (const redirectUri of candidates) {
      try {
        const t = await this.authorizeWith(aud, redirectUri)
        if (this.redirectUri !== redirectUri) this.opts.log?.(`Eigene Tokens: Redirect-URI ${redirectUri}`)
        this.redirectUri = redirectUri
        return t
      } catch (e) {
        last = e
        if (!(e instanceof AuthFailure && e.failure.reason === 'AADSTS50011')) throw e
      }
    }
    throw last
  }

  private async authorizeWith(aud: string, redirectUri: string): Promise<OwnToken> {
    const { verifier, challenge } = pkcePair(this.opts.crypto)
    const state = this.opts.crypto.randomUUID()
    const url = authorizeUrl({ tenant: this.opts.tenant, clientId: this.clientId, redirectUri, audience: aud, challenge, state, nonce: this.opts.crypto.randomUUID(), loginHint: this.opts.loginHint?.() })
    const res = await this.transport.authorize(url, redirectUri)
    if ('failed' in res) throw new AuthFailure({ kind: 'transient', reason: res.failed })
    // Eine Seite statt der Weiterleitung will etwas vom Menschen (Kontoauswahl, MFA, Richtlinie)
    if ('page' in res) throw new AuthFailure({ kind: res.aadsts && CONFIG_CODES.has(res.aadsts) ? 'config' : 'interaction', reason: res.aadsts ?? `Seite ${res.page}` })
    const r = parseAuthRedirect(res.location, redirectUri, state)
    if (!r) throw new AuthFailure({ kind: 'transient', reason: 'Weiterleitung an fremde Adresse' })
    if ('error' in r) throw new AuthFailure({ kind: classifyAuthError(r.error, r.aadsts), reason: r.aadsts ?? r.error })
    const body = new URLSearchParams({
      client_id: this.clientId,
      grant_type: 'authorization_code',
      code: r.code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      scope: scopeFor(aud),
      client_info: '1'
    })
    return this.redeem(aud, body, redirectUri)
  }

  private async redeem(aud: string, body: URLSearchParams, redirectUri: string): Promise<OwnToken> {
    const res = await this.transport.token(tokenUrl(this.opts.tenant), body.toString(), new URL(redirectUri).origin)
    const j = res.json
    const access = typeof j.access_token === 'string' ? j.access_token : undefined
    if (res.status !== 200 || !access) {
      const error = typeof j.error === 'string' ? j.error : undefined
      const aadsts = aadstsOf(j.error_description)
      if (!error && res.status >= 500) throw new AuthFailure({ kind: 'transient', reason: `HTTP ${res.status}` })
      throw new AuthFailure({ kind: classifyAuthError(error ?? 'invalid_request', aadsts), reason: aadsts ?? error ?? `HTTP ${res.status}` })
    }
    const info = decodeJwt(access)
    const expiresIn = Number(j.expires_in)
    const exp = info?.exp ?? this.now() + (Number.isFinite(expiresIn) ? expiresIn * 1000 : 3600_000)
    if (typeof j.refresh_token === 'string') {
      const rtIn = Number(j.refresh_token_expires_in)
      // Ein neuer Refresh-Token verlängert nicht: Die 24 Stunden zählen ab der ersten Anmeldung
      const fresh = this.now() + (Number.isFinite(rtIn) && rtIn > 0 ? rtIn * 1000 : SPA_REFRESH_LIFETIME)
      this.refresh = { value: j.refresh_token, exp: this.refresh && body.get('grant_type') === 'refresh_token' ? Math.min(this.refresh.exp, fresh) : fresh }
    }
    return { token: access, aud: info?.aud ?? aud, tid: info?.tid, exp }
  }

  // Jeden Fehlergrund nur einmal ins Log, einen Erfolg je Audience nur nach einem Fehler oder beim ersten Mal
  private note(state: string, line: string): void {
    if (state === this.lastState) return
    if (!state.startsWith('ok:')) this.loggedOk.clear()
    else if (this.loggedOk.has(state)) return
    else this.loggedOk.add(state)
    this.lastState = state
    this.opts.log?.(line)
  }

}

function norm(audience: string): string {
  return audience.replace(/\/$/, '')
}

function hostOf(aud: string): string {
  try {
    return new URL(aud).hostname
  } catch {
    return aud
  }
}
