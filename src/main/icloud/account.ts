// iCloud-Konto: Kalender über CalDAV, Mail über IMAP, angemeldet mit Apple-ID und app-spezifischem
// Passwort. Läuft neben den Microsoft-Konten und liefert der Mail- und Kalenderansicht dieselben Typen.
// Senden, Chats und Anrufe gibt es hier nicht.
import { randomUUID } from 'node:crypto'
import type { AccountInfo, CalendarEvent, CalendarInfo, EventAttendees, NewCalendarEvent } from '@shared/types'
import { msg, t } from '@shared/i18n'
import { AuthError, CalDav, DavError, type DavObject, type Fetch } from './caldav'
import { newEventIcs } from './ics'
import { ImapAccount, isAuth, type ImapLogin, type ImapServer } from '../imap-account'

export interface ICloudRecord {
  id: string
  appleId: string
  // Name aus iCloud (CalDAV), sonst die Apple-ID
  displayName?: string
  // iCloud-Mailadresse, falls die Apple-ID keine ist
  address?: string
  // Benutzername, mit dem IMAP die Anmeldung angenommen hat
  mailUser?: string
  createdAt: number
}

export interface ICloudServers {
  imap: ImapServer
  caldav?: string
  fetch: Fetch
}

export const ICLOUD_IMAP = { host: 'imap.mail.me.com', port: 993, secure: true }

const RETRY_MS = 60_000
const AUTH_TEXT = msg('Apple-ID oder app-spezifisches Passwort abgelehnt. Leg unter account.apple.com ein neues app-spezifisches Passwort an.')

export class ICloudAccount extends ImapAccount {
  private readonly caldav: CalDav
  private details = new Map<string, EventAttendees>()
  // Datei je Termin auf dem Server, zum Verschieben
  private objects = new Map<string, DavObject>()
  private retryTimer?: NodeJS.Timeout
  private stopped = false

  record: ICloudRecord
  readonly password: string

  constructor(record: ICloudRecord, password: string, servers: ICloudServers) {
    super(servers.imap)
    this.record = record
    this.password = password
    this.caldav = new CalDav({ user: record.appleId, password, fetch: servers.fetch, base: servers.caldav })
  }

  get id(): string {
    return this.record.id
  }

  info(): AccountInfo {
    const r = this.record
    return {
      id: r.id,
      kind: 'icloud',
      appleId: r.appleId,
      label: r.displayName || r.appleId,
      displayName: r.displayName,
      upn: r.address || r.appleId,
      tenantName: 'iCloud',
      status: this.status,
      statusDetail: this.statusDetail,
      needsPassword: !this.password || undefined,
      unread: 0,
      teamsUnread: 0,
      activityUnread: 0
    }
  }

  start(): void {
    this.stopped = false
    void this.connect()
  }

  reconnect(): void {
    this.closeImap()
    void this.connect()
  }

  async stop(): Promise<void> {
    this.stopped = true
    clearTimeout(this.retryTimer)
    this.closeImap()
  }

  private async connect(): Promise<void> {
    clearTimeout(this.retryTimer)
    // Vom Plenum-Konto auf dieses Gerät gekommen: Das Passwort bleibt auf jedem Gerät, also erst eingeben
    if (!this.password) return this.setStatus('login-required', t('Gib auf diesem Gerät das app-spezifische Passwort ein.'))
    this.setStatus('connecting')
    try {
      await this.verify()
      if (!this.stopped) this.setStatus('ready')
    } catch (e) {
      if (this.stopped) return
      this.failed(e)
    }
  }

  // Fehler aus einer Abfrage: abgelehnte Anmeldung braucht ein neues Passwort, alles andere versucht es später wieder
  protected failed(e: unknown): void {
    if (isAuth(e)) return this.setStatus('login-required', t(AUTH_TEXT))
    this.setStatus('error', t('iCloud nicht erreichbar.'))
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => void this.connect(), RETRY_MS)
  }

  // Kalender und Mail einmal anmelden. Wirft AuthError (oder einen IMAP-Fehler mit authenticationFailed),
  // wenn iCloud Apple-ID oder Passwort ablehnt.
  async verify(): Promise<void> {
    const p = await this.caldav.principal()
    const address = p.addresses.find((a) => /@(icloud|me|mac)\.com$/i.test(a)) ?? p.addresses[0]
    const changed = (p.displayName && p.displayName !== this.record.displayName) || (address && address !== this.record.address)
    if (changed) {
      this.record = { ...this.record, displayName: p.displayName || this.record.displayName, address: address || this.record.address }
      this.emit('record-updated')
    }
    await this.imap()
  }

  // IMAP will den Namen der iCloud-Adresse (vor dem @) oder die ganze Adresse. Ist die Apple-ID keine
  // iCloud-Adresse, klappt sie dort nicht. Die App probiert der Reihe nach und merkt sich, was ging.
  protected async imapLogins(): Promise<ImapLogin[]> {
    const r = this.record
    const list = [r.mailUser, r.appleId, r.address, r.address?.split('@')[0]].filter((u): u is string => !!u)
    return [...new Set(list)].map((user) => ({ user, pass: this.password }))
  }

  protected imapLoggedIn(user: string): void {
    if (this.record.mailUser === user) return
    this.record = { ...this.record, mailUser: user }
    this.emit('record-updated')
  }

  // ---------- Kalender ----------

  async getCalendars(): Promise<CalendarInfo[]> {
    try {
      return (await this.caldav.calendars()).map((c) => ({
        id: c.href,
        name: c.name || t('Kalender'),
        color: c.color,
        ...(c.isDefault ? { isDefault: true } : {}),
        ...(c.readOnly ? { readOnly: true } : {})
      }))
    } catch (e) {
      if (isAuth(e)) this.failed(e)
      throw e
    }
  }

  async getCalendar(start: number, end: number, calendarIds?: string[]): Promise<CalendarEvent[]> {
    try {
      const list = await this.caldav.events(start, end, calendarIds)
      for (const e of list) {
        this.details.set(e.event.id, e.details)
        if (e.object) this.objects.set(e.event.id, e.object)
      }
      for (const m of [this.details, this.objects]) while (m.size > 2000) m.delete(m.keys().next().value as string)
      return list.map((e) => e.event).sort((a, b) => a.start - b.start)
    } catch (e) {
      if (isAuth(e)) this.failed(e)
      throw e
    }
  }

  async getEventAttendees(eventId: string): Promise<EventAttendees> {
    return this.details.get(eventId) ?? { attendees: [] }
  }

  // Neuer Termin im gewählten Kalender, sonst im Standardkalender. Einladungen und Teams-Besprechungen
  // gibt es nur in Microsoft-Konten.
  async createEvent(ev: NewCalendarEvent): Promise<void> {
    if (!ev.subject.trim()) throw new Error(t('Titel fehlt'))
    if (!(ev.end > ev.start)) throw new Error(t('Das Ende muss nach dem Beginn liegen'))
    if (ev.attendees.length || ev.teamsMeeting) throw new Error(t('iCloud-Termine verschickt die App ohne Einladungen und ohne Teams-Besprechung.'))
    const calendar = await this.writableCalendar(ev.calendarId)
    const uid = randomUUID().toUpperCase()
    try {
      await this.caldav.create(calendar, uid, newEventIcs(ev, uid))
    } catch (e) {
      if (isAuth(e)) this.failed(e)
      throw this.writeError(e, t('Termin nicht angelegt'))
    }
  }

  // Termin in einen anderen Kalender desselben Kontos. Bei einer Serie wandern alle Termine mit.
  async moveEvent(eventId: string, calendarId: string): Promise<void> {
    const obj = this.objects.get(eventId)
    if (!obj) throw new Error(t('Termin nicht gefunden. Lade den Kalender neu und versuche es noch einmal.'))
    const calendar = await this.writableCalendar(calendarId)
    try {
      await this.caldav.move(obj, calendar)
      this.objects.delete(eventId)
    } catch (e) {
      if (isAuth(e)) this.failed(e)
      if (e instanceof DavError && e.status === 412) throw new Error(t('Der Termin wurde inzwischen geändert. Lade den Kalender neu und versuche es noch einmal.'))
      throw this.writeError(e, t('Termin nicht verschoben'))
    }
  }

  private async writableCalendar(id?: string): Promise<string> {
    const list = await this.caldav.calendars()
    const cal = id ? list.find((c) => c.href === id) : list.find((c) => c.isDefault)
    if (!cal) throw new Error(t('Kalender nicht gefunden'))
    if (cal.readOnly) throw new Error(t('In diesen Kalender kann die App keine Termine schreiben'))
    return cal.href
  }

  private writeError(e: unknown, what: string): Error {
    if (e instanceof DavError) return new Error(`${what} (iCloud ${e.status})`)
    return e instanceof Error ? e : new Error(what)
  }
}
