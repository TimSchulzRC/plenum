// Selbst geholte Tokens (SilentAuth), Skype-Token und Dienstadressen (authz) eines Kontos. Daraus ergeben
// sich Basis-URLs (Region, Host) und Auth-Header pro API-Familie für eigene Aufrufe.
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
  // Selbst geholte Tokens (SilentAuth), je Audience und Mandant
  own = new Map<string, { token: string; exp?: number; at: number; aud: string; tid?: string }>()
  // Selbst geholter Skype-Token und Dienstadressen (authz, siehe teams-auth.ts), für den Mandanten tid
  ownSkype?: { token: string; exp: number; at: number; tid?: string }
  ownBases = new Map<Family, string>()
  // Adressen für Anrufe aus authz (calling_*), siehe src/main/calling
  ownCalling?: { conversationService?: string; trouter?: string; registrar?: string }
  // Wer man ist, laut eigenem Token des Chat-Dienstes
  me: JwtInfo = {}
  // Eigene Werte haben sich geändert (Token, Skype-Token, Adressen): Startbedingung neu prüfen
  onOwn?: () => void
  // Gastmandant: Mandant, für den die eigenen Tokens gelten (klein geschrieben). Als Identität zählt dann nur
  // ein Token des Chat-Dienstes aus genau diesem Mandanten. So bekommt der Gastmandant nie die Identität
  // des Hauptkontos.
  ownTenant?: string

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
    this.me = {}
  }

  // Skype-Token und Adressen aus authz übernehmen
  setOwnAuthz(a: { skypeToken: string; exp: number; tid?: string; bases: Partial<Record<Family, string>>; calling?: { conversationService?: string; trouter?: string; registrar?: string } }): void {
    this.ownSkype = { token: a.skypeToken, exp: a.exp, at: Date.now(), tid: a.tid }
    this.ownBases = new Map(Object.entries(a.bases) as [Family, string][])
    this.ownCalling = a.calling
    this.onOwn?.()
  }

  // Wer man ist, aus einem eigenen Token des Chat-Dienstes. Beim Hauptkonto nur ohne idp: Ein Token mit idp
  // gehört zu einem Gastmandanten, dann stimmt der Heimatmandant nicht. Beim Gastmandanten (ownTenant)
  // trägt der Token den idp-Claim, dort zählt der Mandant.
  private meFromOwnToken(token: string, aud: string): void {
    if (!aud.includes('chatsvcagg')) return
    const info = decodeJwt(token)
    if (!info?.oid) return
    if (this.ownTenant ? !this.inOwnTenant(info.tid) : info.idp) return
    this.me = { ...info }
  }

  // Gehört ein Token mit diesem Mandanten zu ownTenant? Ohne ownTenant: jeder
  private inOwnTenant(tid: string | undefined): boolean {
    return !this.ownTenant || tid?.toLowerCase() === this.ownTenant
  }

  // Gelten die eigenen Werte für die Identität? Nur im selben Mandanten (oder solange keiner bekannt ist).
  private ownUsable(tid: string | undefined): boolean {
    const me = this.me.tid?.toLowerCase()
    return !me || !tid || tid.toLowerCase() === me
  }

  // Skype-Token für eigene Anfragen, solange er läuft
  skype(): string | undefined {
    const s = this.ownSkype
    return s && s.exp > Date.now() && this.ownUsable(s.tid) ? s.token : undefined
  }

  // Adresse der Familie aus authz
  ownBase(family: Family): string | undefined {
    return this.ownSkype && this.ownUsable(this.ownSkype.tid) ? this.ownBases.get(family) : undefined
  }

  // Adressen für Anrufe (sonst nimmt src/main/calling die globalen)
  callingUrls(): { conversationService?: string; trouter?: string; registrar?: string } {
    return this.ownSkype && this.ownUsable(this.ownSkype.tid) ? (this.ownCalling ?? {}) : {}
  }

  // Wer die Sitzung ist: me, sonst die Person hinter einem anderen eigenen Token (etwa Spaces, solange der
  // Chat-Dienst noch eine Eingabe will). {} ohne eigene Tokens.
  identity(): { oid?: string; tid?: string } {
    if (this.me.oid) return this.me
    for (const t of this.own.values()) {
      const info = decodeJwt(t.token)
      if (info?.oid) return info
    }
    return {}
  }

  // Woher me stammt (Log): eigener Token des Chat-Dienstes oder noch keiner
  get meSource(): 'own' | 'vorläufig' {
    return this.me.oid ? 'own' : 'vorläufig'
  }

  // Woher die Werte für eine Familie kommen (Diagnose und Log)
  source(family: Family): 'own' | undefined {
    return this.has(family) ? 'own' : undefined
  }

  private ownCreds(family: Family): { skype?: string; bearer?: string } {
    const aud = FAMILY_AUDIENCE[family]
    return { skype: this.skype(), bearer: aud ? this.findBearer(aud) : undefined }
  }

  // Startbedingung für den ersten Abgleich: Chat-Dienst und CSA ansprechbar. Personen, Präsenz und
  // Mandanten kommen danach.
  canSync(): boolean {
    return this.has('chatsvc') && this.has('csa')
  }

  // Kann die Familie angesprochen werden (Adresse und Anmeldung)?
  has(family: Family): boolean {
    if (!this.ownBase(family)) return false
    return !!ownHeaders(family, this.ownCreds(family))
  }

  // Adresse aus authz
  base(family: Family): string | undefined {
    return this.ownBase(family)
  }

  // Header für einen eigenen Aufruf: wie die Web-App, aus eigenen Werten (teams-auth.ts). Ohne Adresse aus
  // authz (Graph, Outlook) nur der Bearer der Audience.
  headersFor(family: Family): Record<string, string> {
    const h: Record<string, string> = { ...((this.ownBase(family) ? ownHeaders(family, this.ownCreds(family)) : undefined) ?? {}) }
    if (!h['authorization']) {
      const aud = FAMILY_AUDIENCE[family]
      const tok = aud ? this.findBearer(aud) : undefined
      if (tok) h['authorization'] = `Bearer ${tok}`
    }
    return h
  }

  // Neuestes Token der passenden Audiences. Ist der Mandant bekannt (me.tid), nur Tokens aus ihm (oder ohne
  // Mandant).
  private pick(match: (aud: string) => boolean): { token: string; exp?: number } | undefined {
    let best: { token: string; exp?: number } | undefined
    const tid = this.me.tid?.toLowerCase()
    for (const t of this.own.values()) {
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
    for (const t of this.own.values()) if (t.token === token) return t.exp
    return decodeJwt(token)?.exp
  }

  expiry(family: Family): number | undefined {
    const h = this.headersFor(family)
    const auth = h['authorization']
    if (auth && /^bearer\s/i.test(auth)) return decodeJwt(auth.replace(/^bearer\s+/i, ''))?.exp
    return undefined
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

// Outlook-Token für Mail und Kalender: nur diese Audience
export const OUTLOOK_AUDIENCES = ['https://outlook.office.com/', 'https://outlook.office.com', 'https://outlook.office365.com/', 'https://outlook.office365.com']
