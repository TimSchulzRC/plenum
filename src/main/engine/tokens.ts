// Liest die Header mit, die die Teams-Web-App bei ihren eigenen API-Aufrufen sendet.
// Daraus ergeben sich Basis-URLs (Region, Host) und Auth-Header pro API-Familie,
// die wir für eigene Aufrufe wiederverwenden. Eigene Werte (SilentAuth, authz) stehen daneben, siehe
// own, ownSkype und ownBases.
import { ownHeaders } from './teams-auth'

export type Family =
  | 'chatsvc'
  | 'csa'
  | 'mt'
  | 'presence'
  | 'ams'
  | 'graph'
  | 'substrate'
  | 'authsvc'
  | 'outlook'
  | 'other'

export interface CapturedRequest {
  family: Family
  base: string
  headers: Record<string, string>
  at: number
  url: string
  method: string
}

interface JwtInfo {
  aud?: string
  exp?: number
  oid?: string
  tid?: string
  name?: string
  upn?: string
  scp?: string
  // Aussteller des Heimatmandanten, nur bei Gästen (siehe homeTenantOf)
  idp?: string
}

const SKIP_HEADERS = new Set([
  'host',
  'content-length',
  'content-type',
  'accept-encoding',
  'connection',
  'cookie',
  'origin',
  'referer',
  'user-agent',
  'x-ms-request-id',
  'x-ms-client-request-id',
  'ms-cv',
  'traceparent',
  'tracestate',
  'request-id',
  'x-ms-correlation-id',
  'x-anchormailbox',
  'priority',
  'if-none-match',
  'if-modified-since',
  'range',
  'pragma',
  'cache-control',
  'accept-language',
  'x-ms-scenario-id',
  'x-ms-session-id',
  'x-ms-test-user',
  'upgrade-insecure-requests'
])

export function decodeJwt(token: string): JwtInfo | null {
  try {
    const part = token.split('.')[1]
    if (!part) return null
    const json = Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
    const c = JSON.parse(json)
    return {
      aud: c.aud,
      exp: typeof c.exp === 'number' ? c.exp * 1000 : undefined,
      oid: c.oid,
      tid: c.tid,
      name: c.name,
      upn: c.upn || c.unique_name || c.preferred_username || c.email,
      scp: c.scp,
      // Immer gesetzt (auch undefined), sonst bliebe beim Zusammenführen in me ein alter Wert stehen
      idp: typeof c.idp === 'string' ? c.idp : undefined
    }
  } catch {
    return null
  }
}

export function classify(rawUrl: string): { family: Family; base: string } | null {
  let u: URL
  try {
    u = new URL(rawUrl)
  } catch {
    return null
  }
  const p = u.pathname
  const h = u.hostname
  let m: RegExpMatchArray | null

  if ((m = p.match(/^(.*?\/api\/chatsvc\/[^/]+)\//))) return { family: 'chatsvc', base: u.origin + m[1] }
  if (/\.msg\.teams\.microsoft\.com$/.test(h) || /^[a-z0-9-]+\.ng\.msg\./.test(h)) {
    if (/\/v1\/(users|threads)\//.test(p)) return { family: 'chatsvc', base: u.origin }
  }
  if ((m = p.match(/^(.*?\/api\/csa\/[^/]+)\//))) return { family: 'csa', base: u.origin + m[1] }
  if ((m = p.match(/^(.*?\/api\/mt\/part\/[^/]+)\//))) return { family: 'mt', base: u.origin + m[1] }
  if ((m = p.match(/^(.*?\/api\/mt\/[^/]+)\//))) return { family: 'mt', base: u.origin + m[1] }
  if ((m = p.match(/^(.*?\/ups\/[^/]+)\/v1\//))) return { family: 'presence', base: u.origin + m[1] }
  if ((m = p.match(/^(.*?\/api\/presence\/[^/]+)\//))) return { family: 'presence', base: u.origin + m[1] }
  if (/^presence\.teams\.(microsoft\.com|cloud\.microsoft)$/.test(h)) return { family: 'presence', base: u.origin }
  if (/asm\.skype\.com$/.test(h) || /asyncgw\.teams\.microsoft\.com$/.test(h) || /\.ams\./.test(h))
    return { family: 'ams', base: u.origin }
  if (h === 'graph.microsoft.com') return { family: 'graph', base: u.origin }
  if (/substrate\.office\.com$/.test(h)) return { family: 'substrate', base: u.origin }
  if ((m = p.match(/^(.*?\/api\/authsvc)\//))) return { family: 'authsvc', base: u.origin + m[1] }
  if (/^outlook\.(office|office365)\.com$/.test(h) || h === 'outlook.cloud.microsoft')
    return { family: 'outlook', base: u.origin }
  return null
}

export class TokenStore {
  // Letzte erfasste Anfrage pro Familie (mit Auth-Header).
  templates = new Map<Family, CapturedRequest>()
  // Neuester Bearer-Token pro Audience.
  // Neueste Bearer-Tokens je Audience und Mandant. Die Web-App holt Tokens auch für andere Mandanten
  // (Mitteilungen von dort, Mandantenwechsel). Eigene Anfragen nehmen das des Mandanten der Sitzung.
  bearers = new Map<string, { token: string; exp?: number; at: number; aud: string; tid?: string }>()
  // Selbst geholte Tokens (SilentAuth), je Audience und Mandant. Sie zählen wie die mitgelesenen, eigene
  // Anfragen nehmen den, der am längsten gilt. reset() lässt sie stehen: Sie hängen nicht an der Web-App.
  own = new Map<string, { token: string; exp?: number; at: number; aud: string; tid?: string }>()
  // Redirect-URI, mit der die Web-App selbst still anmeldet, je Client (aus ihren Aufrufen von /authorize)
  authRedirects = new Map<string, string>()
  skypeToken?: { token: string; at: number }
  // Selbst geholter Skype-Token und Dienstadressen (authz, siehe teams-auth.ts), für den Mandanten tid.
  // Sie gelten nur, solange die Sitzung in diesem Mandanten läuft (ownUsable). reset() lässt sie stehen.
  ownSkype?: { token: string; exp: number; at: number; tid?: string }
  ownBases = new Map<Family, string>()
  // Adressen für Anrufe aus authz (calling_*), siehe src/main/calling
  ownCalling?: { conversationService?: string; trouter?: string; registrar?: string }
  // Versionskennung, mit der sich die Web-App bei den Teams-Diensten meldet (kein Geheimnis)
  clientVersion?: string
  me: JwtInfo = {}
  // me stammt aus einem Token des Chat-Dienstes (gilt nur für den Mandanten der Sitzung)
  private meFromChat = false
  // me stammt aus einem selbst geholten Token des Chat-Dienstes (Heimatmandant, solange die Web-App keinen hat)
  private meFromOwn = false
  // Alle gesehenen Endpunkte für die Diagnose.
  seen = new Map<string, { method: string; count: number; at: number }>()
  onChange?: (family: Family) => void
  // Eigene Werte haben sich geändert (Token, Skype-Token, Adressen): Startbedingung neu prüfen
  onOwn?: () => void
  // Gastmandant: Mandant, für den die eigenen Tokens gelten (klein geschrieben). Als Identität zählt dann nur
  // ein Token des Chat-Dienstes aus genau diesem Mandanten, eigen wie mitgelesen. So bekommt der Gastmandant
  // nie die Identität des Hauptkontos, auch wenn seine Web-App im Heimatmandanten landet.
  ownTenant?: string

  // Alles Erfasste verwerfen (Neuladen in einem anderen Mandanten oder nach abgelaufener Sitzung):
  // Bereit ist die Engine erst wieder mit frischen Tokens der Web-App
  reset(): void {
    this.templates.clear()
    this.bearers.clear()
    this.skypeToken = undefined
    this.me = {}
    this.meFromChat = false
    this.meFromOwn = false
    // Ohne Web-App gilt wieder, wer man laut eigenem Token des Chat-Dienstes ist
    for (const t of this.own.values()) this.meFromOwnToken(t.token, t.aud)
  }

  // Selbst geholten Token übernehmen (siehe SilentAuth)
  addOwn(t: { token: string; exp: number; aud: string; tid?: string }): void {
    if (!this.inOwnTenant(t.tid)) return
    this.own.set(`${t.aud}|${t.tid ?? ''}`, { ...t, at: Date.now() })
    this.meFromOwnToken(t.token, t.aud)
    this.onOwn?.()
  }

  // Alle eigenen Werte verwerfen (anderer Heimatmandant, Abmelden)
  clearOwn(): void {
    this.own.clear()
    this.ownSkype = undefined
    this.ownBases.clear()
    this.ownCalling = undefined
    if (this.meFromOwn) {
      this.me = {}
      this.meFromOwn = false
    }
  }

  // Skype-Token und Adressen aus authz übernehmen
  setOwnAuthz(a: { skypeToken: string; exp: number; tid?: string; bases: Partial<Record<Family, string>>; calling?: { conversationService?: string; trouter?: string; registrar?: string } }): void {
    this.ownSkype = { token: a.skypeToken, exp: a.exp, at: Date.now(), tid: a.tid }
    this.ownBases = new Map(Object.entries(a.bases) as [Family, string][])
    this.ownCalling = a.calling
    this.onOwn?.()
  }

  // Wer man ist, aus einem eigenen Token des Chat-Dienstes, solange die Web-App keinen geliefert hat. Beim
  // Hauptkonto nur ohne idp: Ein Token mit idp gehört zu einem Gastmandanten, dann stimmt der Heimatmandant
  // nicht. Beim Gastmandanten (ownTenant) trägt der Token den idp-Claim, dort zählt der Mandant.
  private meFromOwnToken(token: string, aud: string): void {
    if (this.meFromChat || !aud.includes('chatsvcagg')) return
    const info = decodeJwt(token)
    if (!info?.oid) return
    if (this.ownTenant ? !this.inOwnTenant(info.tid) : info.idp) return
    this.me = { ...info }
    this.meFromOwn = true
  }

  // Gehört ein Token mit diesem Mandanten zu ownTenant? Ohne ownTenant: jeder
  private inOwnTenant(tid: string | undefined): boolean {
    return !this.ownTenant || tid?.toLowerCase() === this.ownTenant
  }

  // Gelten die eigenen Werte für die Sitzung? Nur im selben Mandanten (oder solange keiner bekannt ist).
  // Läuft die Web-App als Gast woanders, gingen Anfragen mit eigenen Werten sonst in den Heimatmandanten.
  private ownUsable(tid: string | undefined): boolean {
    const me = this.me.tid?.toLowerCase()
    return !me || !tid || tid.toLowerCase() === me
  }

  // Eigener Skype-Token, wenn er für die Sitzung gilt und noch läuft
  private ownSkypeToken(): string | undefined {
    const s = this.ownSkype
    return s && s.exp > Date.now() && this.ownUsable(s.tid) ? s.token : undefined
  }

  // Skype-Token für eigene Anfragen: der eigene oder der mitgelesene, der länger gilt. Solange die Web-App
  // ihren Mandanten nicht per Token des Chat-Dienstes gezeigt hat, der eigene: Ihrer könnte aus einem
  // Gastmandanten stammen.
  skype(): string | undefined {
    const own = this.ownSkypeToken()
    const web = this.skypeToken?.token
    if (!own) return web
    if (!web || !this.meFromChat) return own
    const webExp = decodeJwt(web)?.exp
    return webExp && webExp > (this.ownSkype?.exp ?? 0) ? web : own
  }

  // Adresse der Familie aus authz, wenn sie für die Sitzung gilt
  ownBase(family: Family): string | undefined {
    return this.ownSkype && this.ownUsable(this.ownSkype.tid) ? this.ownBases.get(family) : undefined
  }

  // Adressen für Anrufe, wenn sie für die Sitzung gelten (sonst nimmt src/main/calling die globalen)
  callingUrls(): { conversationService?: string; trouter?: string; registrar?: string } {
    return this.ownSkype && this.ownUsable(this.ownSkype.tid) ? (this.ownCalling ?? {}) : {}
  }

  // Kann die Familie mit eigenen Werten angesprochen werden (Adresse und Anmeldung)?
  ownHas(family: Family): boolean {
    if (!this.ownBase(family)) return false
    return !!ownHeaders(family, this.ownCreds(family))
  }

  // Woher me stammt (Log): Chat-Dienst der Web-App, eigener Token oder vorläufig
  get meSource(): 'web' | 'own' | 'vorläufig' {
    return this.meFromChat ? 'web' : this.meFromOwn ? 'own' : 'vorläufig'
  }

  // Eigene Werte statt der Vorlage der Web-App? Ja, solange die Web-App nicht per Token des Chat-Dienstes
  // gezeigt hat, in welchem Mandanten sie läuft: Ihre Vorlagen könnten aus einem Gastmandanten stammen
  // (Region, Skype-Token), die eigenen gehören sicher zum Heimatmandanten. Danach gewinnt ihre Vorlage.
  private useOwn(family: Family): boolean {
    return this.ownHas(family) && (!this.meFromChat || !this.templates.has(family))
  }

  // Woher die Werte für eine Familie gerade kommen (Diagnose und Log)
  source(family: Family): 'web' | 'own' | undefined {
    return this.useOwn(family) ? 'own' : this.templates.has(family) ? 'web' : undefined
  }

  private ownCreds(family: Family): { skype?: string; bearer?: string; clientVersion?: string } {
    const aud = FAMILY_AUDIENCE[family]
    return { skype: this.skype(), bearer: aud ? this.findBearer(aud) : undefined, clientVersion: this.clientVersion }
  }

  capture(url: string, method: string, headers: Record<string, string | string[]>): void {
    noteAuthorize(this.authRedirects, url)
    const lower: Record<string, string> = {}
    for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v

    const auth = lower['authorization']
    if (auth && /^bearer\s/i.test(auth)) {
      const tok = auth.replace(/^bearer\s+/i, '')
      const info = decodeJwt(tok)
      if (info?.aud) {
        const key = `${info.aud}|${info.tid ?? ''}`
        const prev = this.bearers.get(key)
        if (!prev || (info.exp ?? 0) >= (prev.exp ?? 0)) this.bearers.set(key, { token: tok, exp: info.exp, at: Date.now(), aud: info.aud, tid: info.tid })
        // Wer man in dieser Sitzung ist, sagt das Token des Chat-Dienstes (chatsvcagg): Das gilt nur für den
        // Mandanten der Sitzung. Spaces-Tokens holt die Web-App auch für andere Mandanten, und übernähme die
        // App eins davon, hielte sie sich für den Gast dort (falsche Namen, falscher Mandant, kein Postfach).
        // Ohne Token des Chat-Dienstes ist me vorläufig: Ein Token ohne idp (eigener Mandant) ersetzt dann ein
        // vorläufiges eines Gastmandanten.
        if (info.oid && this.inOwnTenant(info.tid)) {
          if (info.aud.includes('chatsvcagg')) {
            this.me = { ...info }
            this.meFromChat = true
            this.meFromOwn = false
          } else if (!this.meFromChat && !this.meFromOwn && (!this.me.oid || (this.me.idp && !info.idp))) this.me = { ...info }
        }
      }
    }
    const skype =
      lower['x-skypetoken'] ||
      (lower['authentication'] && lower['authentication'].replace(/^skypetoken=/i, '')) ||
      (auth && /^skype_token\s/i.test(auth) ? auth.replace(/^skype_token\s+/i, '') : undefined)
    if (skype) this.skypeToken = { token: skype, at: Date.now() }

    const cls = classify(url)
    if (!cls) return
    if (lower['x-ms-client-version'] && cls.family !== 'ams') this.clientVersion = lower['x-ms-client-version']
    const key = `${method} ${url.split('?')[0].replace(/\/(19|48|8|28|4):[^/]+/g, '/{id}').replace(/\/\d{6,}/g, '/{n}')}`
    const s = this.seen.get(key)
    this.seen.set(key, { method, count: (s?.count ?? 0) + 1, at: Date.now() })

    const hasAuth = !!(auth || lower['authentication'] || lower['x-skypetoken'])
    if (!hasAuth && cls.family !== 'ams') return
    const tpl: Record<string, string> = {}
    for (const [k, v] of Object.entries(lower)) {
      if (SKIP_HEADERS.has(k) || k.startsWith('sec-') || k.startsWith(':')) continue
      tpl[k] = v
    }
    const prev = this.templates.get(cls.family)
    // Basis-URL nur übernehmen, wenn die alte noch nicht gesetzt war oder sich die Region ändert.
    this.templates.set(cls.family, { family: cls.family, base: cls.base, headers: tpl, at: Date.now(), url, method })
    if (!prev || prev.base !== cls.base) this.onChange?.(cls.family)
  }

  // Startbedingung für den ersten Abgleich: Chat-Dienst und CSA ansprechbar, mit Werten der Web-App oder
  // eigenen. Personen, Präsenz und Mandanten kommen danach.
  canSync(): boolean {
    return this.has('chatsvc') && this.has('csa')
  }

  // Mitgelesene Vorlage oder eigene Werte (authz und SilentAuth) vorhanden
  has(family: Family): boolean {
    return this.templates.has(family) || this.ownHas(family)
  }

  // Adresse aus authz oder die, die die Web-App nimmt (siehe useOwn)
  base(family: Family): string | undefined {
    return this.useOwn(family) ? this.ownBase(family) : this.templates.get(family)?.base
  }

  // Header für einen eigenen Aufruf: Vorlage der Familie, Bearer durch den neuesten Token gleicher Audience ersetzt.
  // Ohne Vorlage der Web-App: Header wie die Web-App, aus eigenen Werten (teams-auth.ts).
  headersFor(family: Family): Record<string, string> {
    const tpl = this.useOwn(family) ? undefined : this.templates.get(family)
    const h: Record<string, string> = { ...(tpl?.headers ?? (this.ownBase(family) ? ownHeaders(family, this.ownCreds(family)) : undefined) ?? {}) }
    const auth = h['authorization']
    if (auth && /^bearer\s/i.test(auth)) {
      const info = decodeJwt(auth.replace(/^bearer\s+/i, ''))
      if (info?.aud) {
        const newest = this.pick((a) => a === info.aud)
        if (newest) h['authorization'] = `Bearer ${newest.token}`
        // Vorlage nur mit dem Token eines fremden Mandanten: lieber ohne als dorthin
        else if (this.me.tid && info.tid && info.tid.toLowerCase() !== this.me.tid.toLowerCase()) delete h['authorization']
      }
    } else if (!auth) {
      const aud = FAMILY_AUDIENCE[family]
      const tok = aud ? this.findBearer(aud) : undefined
      if (tok) h['authorization'] = `Bearer ${tok}`
    }
    const skype = this.skype()
    if (skype) {
      if (h['authentication']) h['authentication'] = `skypetoken=${skype}`
      if (h['x-skypetoken']) h['x-skypetoken'] = skype
      if (h['authorization'] && /^skype_token\s/i.test(h['authorization'])) h['authorization'] = `skype_token ${skype}`
    }
    return h
  }

  // Neuestes Token der passenden Audiences. Ist der Mandant der Sitzung bekannt (me.tid), nur Tokens aus
  // ihm (oder ohne Mandant): Mit dem eines fremden Mandanten gingen eigene Anfragen dorthin, Mail an ein
  // fremdes oder gar kein Postfach.
  private pick(match: (aud: string) => boolean): { token: string; exp?: number } | undefined {
    let best: { token: string; exp?: number } | undefined
    const tid = this.me.tid?.toLowerCase()
    for (const t of [...this.bearers.values(), ...this.own.values()]) {
      if (!match(t.aud)) continue
      if (tid && t.tid && t.tid.toLowerCase() !== tid) continue
      if (!best || (t.exp ?? 0) > (best.exp ?? 0)) best = t
    }
    return best
  }

  // Graph-Token: Audience als Adresse oder als App-ID von Microsoft Graph
  graphBearer(): string | undefined {
    return this.pick((a) => a.includes('graph.microsoft.com') || a === '00000003-0000-0000-c000-000000000000')?.token
  }

  findBearer(audPart: string): string | undefined {
    return this.pick((a) => a.includes(audPart))?.token
  }

  // Neuester Token für genau diese Audiences (ohne Teilstring-Treffer wie bei findBearer)
  bearerFor(auds: string[]): string | undefined {
    return this.pick((a) => auds.includes(a))?.token
  }

  // Ablauf eines Tokens aus dieser Sammlung (ms), undefined wenn unbekannt
  bearerExpiry(token: string | undefined): number | undefined {
    if (!token) return undefined
    for (const t of [...this.bearers.values(), ...this.own.values()]) if (t.token === token) return t.exp
    return decodeJwt(token)?.exp
  }

  expiry(family: Family): number | undefined {
    const h = this.headersFor(family)
    const auth = h['authorization']
    if (auth && /^bearer\s/i.test(auth)) return decodeJwt(auth.replace(/^bearer\s+/i, ''))?.exp
    return undefined
  }
}

// Aufruf von /authorize durch die Web-App: Redirect-URI je Client merken (nur Adressen von Teams)
function noteAuthorize(into: Map<string, string>, url: string): void {
  if (!url.includes('/oauth2/v2.0/authorize')) return
  try {
    const u = new URL(url)
    if (!/^login\.(microsoftonline|microsoft)\.com$/.test(u.hostname)) return
    const client = u.searchParams.get('client_id')
    const redirect = u.searchParams.get('redirect_uri')
    if (client && redirect && /^https:\/\/teams\.(microsoft\.com|cloud\.microsoft)(\/|$)/.test(redirect)) into.set(client, redirect)
  } catch {
    /* ignore */
  }
}

export const FAMILY_AUDIENCE: Partial<Record<Family, string>> = {
  csa: 'chatsvcagg.teams.microsoft.com',
  mt: 'api.spaces.skype.com',
  presence: 'presence.teams.microsoft.com',
  graph: 'graph.microsoft.com',
  substrate: 'substrate.office.com',
  authsvc: 'api.spaces.skype.com',
  outlook: 'outlook.office'
}

// Outlook-Token für Mail und Kalender. Die Web-App ruft outlook.office.com auch mit einem eigenen
// Such-Token auf, der nichts anderes darf. Deshalb zählt nur diese Audience.
export const OUTLOOK_AUDIENCES = ['https://outlook.office.com/', 'https://outlook.office.com', 'https://outlook.office365.com/', 'https://outlook.office365.com']
