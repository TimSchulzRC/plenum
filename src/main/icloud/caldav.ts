// iCloud-Kalender über CalDAV: Konto finden (Principal, Kalender-Ordner, eigene Adressen), Kalender
// auflisten und Termine eines Zeitraums laden. Anmeldung mit Apple-ID und app-spezifischem Passwort.
// Ohne Electron-Abhängigkeit, fetch kommt von außen, damit die Tests die Datei direkt laden.
import { find, findAll, parseXml, textOf, type XmlNode } from './xml'
import { eventsInRange, type IcsEvent } from './ics'

export const ICLOUD_CALDAV = 'https://caldav.icloud.com/'

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; redirect: 'manual' }) => Promise<Response>

// Apple-ID oder Passwort abgelehnt
export class AuthError extends Error {
  constructor(message = 'auth') {
    super(message)
    this.name = 'AuthError'
  }
}

// Antwort mit HTTP-Fehler, status für die Entscheidung, ob ein anderer Weg in Frage kommt
export class DavError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'DavError'
    this.status = status
  }
}

export interface Principal {
  displayName?: string
  // mailto-Adressen des Kontos, die iCloud-Adresse zuerst
  addresses: string[]
  home: string
  // Posteingang für Einladungen (RFC 6638), dort steht der Standardkalender
  inbox?: string
}

export interface DavCalendar {
  href: string
  name: string
  // #RRGGBB aus apple:calendar-color, fehlt ohne Angabe
  color?: string
  // Reihenfolge wie in Apple Kalender (apple:calendar-order)
  order?: number
  // Ohne Recht, Termine anzulegen (geteilt nur zum Lesen)
  readOnly?: boolean
  // Kalender für neue Termine (schedule-default-calendar-URL), sonst der erste beschreibbare
  isDefault?: boolean
}

// Ein Kalenderobjekt auf dem Server: eine Datei je UID, bei Serien mit allen Ausnahmen
export interface DavObject {
  href: string
  etag?: string
  // Mit Teilnehmern: iCloud verschickt dazu Einladungen und Absagen
  scheduled: boolean
}

const NS = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/"'
const ICLOUD_DOMAINS = /@(icloud|me|mac)\.com$/i
const CALENDARS_TTL = 10 * 60_000

// 20261207T000000Z
const utc = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')

export class CalDav {
  private principalRun?: Promise<Principal>
  private calendarList?: { at: number; list: Promise<DavCalendar[]> }

  private readonly opts: { user: string; password: string; fetch: Fetch; base?: string }

  constructor(opts: { user: string; password: string; fetch: Fetch; base?: string }) {
    this.opts = opts
  }

  private get auth(): string {
    return `Basic ${Buffer.from(`${this.opts.user}:${this.opts.password}`).toString('base64')}`
  }

  // iCloud leitet von caldav.icloud.com auf den Server des Kontos (pNN-caldav.icloud.com) weiter.
  // fetch ließe dabei die Anmeldung weg, deshalb folgt die App selbst. Die Anmeldung geht nur an die
  // Domain des Startservers, auch bei Adressen aus den Antworten (Principal, Kalender).
  private async send(method: string, url: string, headers: Record<string, string>, body?: string): Promise<{ res: Response; url: string }> {
    let target = url
    for (let hop = 0; hop < 5; hop++) {
      this.checkHost(target)
      const res = await this.opts.fetch(target, { method, headers: { authorization: this.auth, ...headers }, body, redirect: 'manual' })
      if (res.status === 401) throw new AuthError('CalDAV 401')
      const location = res.headers.get('location')
      if (res.status >= 300 && res.status < 400 && location) {
        target = new URL(location, target).toString()
        continue
      }
      return { res, url: target }
    }
    throw new Error('CalDAV: zu viele Weiterleitungen')
  }

  private checkHost(url: string): void {
    if (!sameSite(new URL(url), new URL(this.opts.base ?? ICLOUD_CALDAV))) throw new Error('CalDAV: fremder Host')
  }

  private async dav(method: string, url: string, body: string, depth: '0' | '1'): Promise<{ xml: XmlNode; url: string }> {
    const { res, url: target } = await this.send(method, url, { depth, 'content-type': 'application/xml; charset=utf-8' }, body)
    if (res.status !== 207 && !res.ok) throw new DavError(res.status, `CalDAV ${method} ${res.status}`)
    return { xml: parseXml(await res.text()), url: target }
  }

  principal(): Promise<Principal> {
    this.principalRun ??= this.discover().catch((e) => {
      this.principalRun = undefined
      throw e
    })
    return this.principalRun
  }

  private async discover(): Promise<Principal> {
    const base = this.opts.base ?? ICLOUD_CALDAV
    const first = await this.dav('PROPFIND', base, `<d:propfind ${NS}><d:prop><d:current-user-principal/></d:prop></d:propfind>`, '0')
    const href = textOf(find(find(first.xml, 'current-user-principal') ?? first.xml, 'href'))
    if (!href) throw new Error('CalDAV: kein Principal')
    const principalUrl = new URL(href, first.url).toString()
    const p = await this.dav(
      'PROPFIND',
      principalUrl,
      `<d:propfind ${NS}><d:prop><c:calendar-home-set/><c:calendar-user-address-set/><d:displayname/><c:schedule-inbox-URL/></d:prop></d:propfind>`,
      '0'
    )
    const homeHref = textOf(find(find(p.xml, 'calendar-home-set') ?? p.xml, 'href'))
    if (!homeHref) throw new Error('CalDAV: kein Kalender-Ordner')
    const set = find(p.xml, 'calendar-user-address-set')
    const addresses = (set ? findAll(set, 'href') : [])
      .map((h) => textOf(h))
      .filter((h) => /^mailto:/i.test(h))
      .map((h) => h.replace(/^mailto:/i, ''))
    addresses.sort((a, b) => Number(ICLOUD_DOMAINS.test(b)) - Number(ICLOUD_DOMAINS.test(a)))
    const inboxProp = okProp(p.xml, 'schedule-inbox-URL')
    const inbox = inboxProp ? textOf(find(inboxProp, 'href')) : ''
    return {
      displayName: textOf(find(p.xml, 'displayname')) || undefined,
      addresses: [...new Set(addresses)],
      home: new URL(homeHref, p.url).toString(),
      inbox: inbox ? new URL(inbox, p.url).toString() : undefined
    }
  }

  calendars(): Promise<DavCalendar[]> {
    const c = this.calendarList
    if (c && Date.now() - c.at < CALENDARS_TTL) return c.list
    const list = this.listCalendars()
    this.calendarList = { at: Date.now(), list }
    list.catch(() => {
      if (this.calendarList?.list === list) this.calendarList = undefined
    })
    return list
  }

  private async listCalendars(): Promise<DavCalendar[]> {
    const { home, inbox } = await this.principal()
    const [r, preferred] = await Promise.all([
      this.dav(
        'PROPFIND',
        home,
        `<d:propfind ${NS}><d:prop><d:resourcetype/><d:displayname/><c:supported-calendar-component-set/><a:calendar-color/><a:calendar-order/><d:current-user-privilege-set/></d:prop></d:propfind>`,
        '1'
      ),
      inbox ? this.defaultCalendar(inbox).catch(() => undefined) : undefined
    ])
    return markDefault(parseCalendars(r.xml, r.url), preferred)
  }

  // Standardkalender für neue Termine, wie in Apple Kalender eingestellt (RFC 6638)
  private async defaultCalendar(inbox: string): Promise<string | undefined> {
    const r = await this.dav('PROPFIND', inbox, `<d:propfind ${NS}><d:prop><c:schedule-default-calendar-URL/></d:prop></d:propfind>`, '0')
    const prop = okProp(r.xml, 'schedule-default-calendar-URL')
    const href = prop ? textOf(find(prop, 'href')) : ''
    return href ? new URL(href, r.url).toString() : undefined
  }

  // Neuer Termin als eigene Datei im Kalender. If-None-Match: Eine vorhandene Datei bleibt unangetastet.
  async create(calendarHref: string, uid: string, ics: string): Promise<string> {
    const href = new URL(`${encodeURIComponent(uid)}.ics`, calendarHref.endsWith('/') ? calendarHref : `${calendarHref}/`).toString()
    const { res } = await this.send('PUT', href, { 'content-type': 'text/calendar; charset=utf-8', 'if-none-match': '*' }, ics)
    if (!res.ok) throw new DavError(res.status, `CalDAV PUT ${res.status}`)
    return href
  }

  // Termin in einen anderen Kalender. MOVE behält UID und Einladungen. Lehnt der Server das ab, geht
  // ein Termin ohne Teilnehmer auch als Kopie mit anschließendem Löschen (mit Teilnehmern verschickte
  // iCloud dabei Absagen und neue Einladungen).
  async move(obj: DavObject, toCalendar: string): Promise<void> {
    const name = obj.href.slice(obj.href.replace(/\/$/, '').lastIndexOf('/') + 1)
    const dest = new URL(name, toCalendar.endsWith('/') ? toCalendar : `${toCalendar}/`).toString()
    if (dest === obj.href) return
    this.checkHost(dest)
    const ifMatch: Record<string, string> = obj.etag ? { 'if-match': obj.etag } : {}
    const { res } = await this.send('MOVE', obj.href, { destination: dest, overwrite: 'F', ...ifMatch })
    if (res.ok) return
    if (res.status === 412) throw new DavError(412, 'CalDAV MOVE 412')
    if (obj.scheduled || ![403, 405, 501, 502].includes(res.status)) throw new DavError(res.status, `CalDAV MOVE ${res.status}`)
    // Nur die gelistete Fassung kopieren: Hat jemand inzwischen Teilnehmer eingetragen, wäre es ein Termin mit Einladungen
    const got = await this.send('GET', obj.href, {})
    if (!got.res.ok) throw new DavError(got.res.status, `CalDAV GET ${got.res.status}`)
    const ics = await got.res.text()
    const etag = got.res.headers.get('etag')
    if (!etag || (obj.etag && etag !== obj.etag) || scheduled(ics)) throw new DavError(412, 'CalDAV GET 412')
    const put = await this.send('PUT', dest, { 'content-type': 'text/calendar; charset=utf-8', 'if-none-match': '*' }, ics)
    if (!put.res.ok) throw new DavError(put.res.status, `CalDAV PUT ${put.res.status}`)
    const del = await this.send('DELETE', obj.href, { 'if-match': etag })
    if (del.res.ok || del.res.status === 404) return
    // Das Original bleibt: die Kopie wieder weg, sonst stünde der Termin doppelt da. Nur die eigene,
    // unveränderte Kopie, ohne ETag bleibt sie lieber stehen.
    const copyTag = put.res.headers.get('etag')
    if (copyTag) await this.send('DELETE', dest, { 'if-match': copyTag }).catch(() => undefined)
    throw new DavError(del.res.status, `CalDAV DELETE ${del.res.status}`)
  }

  // Termine der Kalender im Zeitraum, ohne Auswahl aller. Ein Kalender, der nicht antwortet, fehlt nur selbst.
  async events(from: number, to: number, only?: string[]): Promise<(IcsEvent & { object?: DavObject })[]> {
    const { addresses } = await this.principal()
    const cals = (await this.calendars()).filter((c) => !only || only.includes(c.href))
    const body =
      `<c:calendar-query ${NS}><d:prop><d:getetag/><c:calendar-data/></d:prop>` +
      `<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">` +
      `<c:time-range start="${utc(from)}" end="${utc(to)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`
    let firstError: unknown
    let answered = 0
    const lists = await Promise.all(
      cals.map(async (cal) => {
        try {
          const r = await this.dav('REPORT', cal.href, body, '1')
          answered++
          return findAll(r.xml, 'response').flatMap((res) => {
            const data = find(res, 'calendar-data')
            if (!data) return []
            const href = textOf(find(res, 'href'))
            const etag = textOf(find(res, 'getetag')) || undefined
            try {
              const object = href ? { href: new URL(href, r.url).toString(), etag, scheduled: scheduled(data.text) } : undefined
              return eventsInRange(data.text, from, to, cal.href, addresses).map((e) => ({ ...e, object, event: { ...e.event, calendarId: cal.href } }))
            } catch {
              // Ein kaputtes Objekt kostet nur sich selbst
              return []
            }
          })
        } catch (e) {
          if (e instanceof AuthError) throw e
          firstError ??= e
          return []
        }
      })
    )
    if (cals.length && !answered) throw firstError
    return lists.flat()
  }
}

// Gleiche Domain (icloud.com), damit die Anmeldung nicht an fremde Hosts geht
function sameSite(a: URL, b: URL): boolean {
  if (a.protocol !== b.protocol) return false
  const site = (h: string) => h.split('.').slice(-2).join('.')
  return site(a.hostname) === site(b.hostname)
}

// Kalender mit Terminen aus der Antwort auf PROPFIND (Depth 1) des Kalender-Ordners
export function parseCalendars(xml: XmlNode, baseUrl: string): DavCalendar[] {
  const out: DavCalendar[] = []
  for (const r of findAll(xml, 'response')) {
    const type = find(r, 'resourcetype')
    if (!type || !find(type, 'calendar')) continue
    const comps = find(r, 'supported-calendar-component-set')
    const names = comps ? findAll(comps, 'comp').map((c) => (c.attrs.name ?? '').toUpperCase()) : []
    // Ohne Angabe kann ein Kalender alles enthalten
    if (names.length && !names.includes('VEVENT')) continue
    const href = textOf(find(r, 'href'))
    if (!href) continue
    const order = Number(textOf(find(r, 'calendar-order')))
    // Rechte nur aus der Antwort mit 200: Kennt der Server sie nicht, steht die leere Eigenschaft unter 404
    const privileges = okProp(r, 'current-user-privilege-set')
    const canWrite = !privileges || ['all', 'write', 'bind'].some((p) => find(privileges, p))
    out.push({
      href: new URL(href, baseUrl).toString(),
      name: textOf(find(r, 'displayname')),
      color: davColor(textOf(find(r, 'calendar-color'))),
      order: textOf(find(r, 'calendar-order')) && Number.isFinite(order) ? order : undefined,
      ...(canWrite ? {} : { readOnly: true })
    })
  }
  // Ohne Angabe ans Ende, sonst wie in Apple Kalender
  return out.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity))
}

// Termin mit Teilnehmern (auch über eine gefaltete Zeile hinweg)
function scheduled(ics: string): boolean {
  return /^ATTENDEE[;:]/im.test(ics.replace(/\r?\n[ \t]/g, ''))
}

// Eigenschaft aus einem propstat mit Status 200 (ohne Status zählt sie auch)
export function okProp(node: XmlNode, name: string): XmlNode | undefined {
  for (const ps of findAll(node, 'propstat')) {
    const status = textOf(find(ps, 'status'))
    if (status && !/\s2\d\d\b/.test(status)) continue
    const hit = find(ps, name)
    if (hit) return hit
  }
  return undefined
}

// Standardkalender markieren: der vom Server genannte, wenn beschreibbar, sonst der erste beschreibbare
export function markDefault(list: DavCalendar[], preferred?: string): DavCalendar[] {
  const norm = (h: string) => h.replace(/\/?$/, '/')
  const pick = list.find((c) => !c.readOnly && preferred && norm(c.href) === norm(preferred)) ?? list.find((c) => !c.readOnly)
  return list.map((c) => (c === pick ? { ...c, isDefault: true } : c))
}

// Apple schreibt #RRGGBBAA, andere Server #RRGGBB
export function davColor(v: string): string | undefined {
  const m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(v.trim())
  return m ? `#${m[1].toLowerCase()}` : undefined
}
