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

export interface Principal {
  displayName?: string
  // mailto-Adressen des Kontos, die iCloud-Adresse zuerst
  addresses: string[]
  home: string
}

export interface DavCalendar {
  href: string
  name: string
  // #RRGGBB aus apple:calendar-color, fehlt ohne Angabe
  color?: string
  // Reihenfolge wie in Apple Kalender (apple:calendar-order)
  order?: number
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
  private async dav(method: string, url: string, body: string, depth: '0' | '1'): Promise<{ xml: XmlNode; url: string }> {
    const home = new URL(this.opts.base ?? ICLOUD_CALDAV)
    let target = url
    for (let hop = 0; hop < 5; hop++) {
      if (!sameSite(new URL(target), home)) throw new Error('CalDAV: fremder Host')
      const res = await this.opts.fetch(target, {
        method,
        headers: { authorization: this.auth, depth, 'content-type': 'application/xml; charset=utf-8' },
        body,
        redirect: 'manual'
      })
      if (res.status === 401) throw new AuthError('CalDAV 401')
      const location = res.headers.get('location')
      if (res.status >= 300 && res.status < 400 && location) {
        target = new URL(location, target).toString()
        continue
      }
      if (res.status !== 207 && !res.ok) throw new Error(`CalDAV ${method} ${res.status}`)
      return { xml: parseXml(await res.text()), url: target }
    }
    throw new Error('CalDAV: zu viele Weiterleitungen')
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
      `<d:propfind ${NS}><d:prop><c:calendar-home-set/><c:calendar-user-address-set/><d:displayname/></d:prop></d:propfind>`,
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
    return {
      displayName: textOf(find(p.xml, 'displayname')) || undefined,
      addresses: [...new Set(addresses)],
      home: new URL(homeHref, p.url).toString()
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
    const { home } = await this.principal()
    const r = await this.dav(
      'PROPFIND',
      home,
      `<d:propfind ${NS}><d:prop><d:resourcetype/><d:displayname/><c:supported-calendar-component-set/><a:calendar-color/><a:calendar-order/></d:prop></d:propfind>`,
      '1'
    )
    return parseCalendars(r.xml, r.url)
  }

  // Termine der Kalender im Zeitraum, ohne Auswahl aller. Ein Kalender, der nicht antwortet, fehlt nur selbst.
  async events(from: number, to: number, only?: string[]): Promise<IcsEvent[]> {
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
          return findAll(r.xml, 'calendar-data').flatMap((d) => {
            try {
              return eventsInRange(d.text, from, to, cal.href, addresses).map((e) => ({ ...e, event: { ...e.event, calendarId: cal.href } }))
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
    out.push({
      href: new URL(href, baseUrl).toString(),
      name: textOf(find(r, 'displayname')),
      color: davColor(textOf(find(r, 'calendar-color'))),
      order: textOf(find(r, 'calendar-order')) && Number.isFinite(order) ? order : undefined
    })
  }
  // Ohne Angabe ans Ende, sonst wie in Apple Kalender
  return out.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity))
}

// Apple schreibt #RRGGBBAA, andere Server #RRGGBB
export function davColor(v: string): string | undefined {
  const m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(v.trim())
  return m ? `#${m[1].toLowerCase()}` : undefined
}
