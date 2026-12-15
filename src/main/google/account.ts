// Google-Konto: Gmail über IMAP (XOAUTH2), Kalender über die Calendar API, angemeldet per OAuth im Browser.
// Läuft neben den Microsoft-Konten wie ein iCloud-Konto: Mail lesen und ordnen, Kalender mit neuen Terminen
// ohne Einladungen. Senden, Chats und Anrufe gibt es hier nicht.
import type { AccountInfo, CalendarEvent, CalendarInfo, EventAttendees, NewCalendarEvent } from '@shared/types'
import { msg, t } from '@shared/i18n'
import { ImapAccount, isAuth, type ImapLogin, type ImapServer } from '../imap-account'
import { GoogleApiError, GoogleCalendarApi } from './calendar'
import { GOOGLE_SCOPES, GoogleAuthError, refreshAccessToken, type GoogleClient, type GoogleEndpoints, type TokenSet } from './oauth'

export interface GoogleRecord {
  id: string
  email: string
  displayName?: string
  // Rechte, die Google bei der Anmeldung erteilt hat (man kann einzelne abwählen)
  scopes: string[]
  createdAt: number
}

export interface GoogleServers {
  imap: ImapServer
  api: string
  endpoints: GoogleEndpoints
  fetch: typeof fetch
}

export const GOOGLE_IMAP: ImapServer = { host: 'imap.gmail.com', port: 993, secure: true }

const RETRY_MS = 60_000
const AUTH_TEXT = msg('Google hat die Anmeldung zurückgezogen. Melde dich neu an.')

export class GoogleAccount extends ImapAccount {
  private readonly calendar: GoogleCalendarApi
  private access?: { token: string; expiresAt: number }
  private refreshing?: Promise<string>
  private details = new Map<string, EventAttendees>()
  // Ereignis bei Google je Termin, zum Verschieben
  private refs = new Map<string, { calendarId: string; eventId: string }>()
  private calendarList?: { at: number; list: Promise<CalendarInfo[]> }
  private retryTimer?: NodeJS.Timeout
  private stopped = false

  constructor(
    public record: GoogleRecord,
    readonly refreshToken: string,
    readonly client: GoogleClient,
    private readonly servers: GoogleServers
  ) {
    super(servers.imap)
    this.calendar = new GoogleCalendarApi(() => this.accessToken(), servers.api, servers.fetch)
  }

  get id(): string {
    return this.record.id
  }

  info(): AccountInfo {
    const r = this.record
    return {
      id: r.id,
      kind: 'google',
      label: r.displayName || r.email,
      displayName: r.displayName,
      upn: r.email,
      tenantName: 'Google',
      status: this.status,
      statusDetail: this.statusDetail,
      unread: 0,
      teamsUnread: 0,
      activityUnread: 0
    }
  }

  // Mit der Anmeldung gleich ein gültiges Zugriffstoken, dann fragt start() nicht noch einmal
  useTokens(tokens: TokenSet): void {
    this.access = { token: tokens.accessToken, expiresAt: tokens.expiresAt }
  }

  start(): void {
    this.stopped = false
    void this.connect()
  }

  reconnect(): void {
    this.closeImap()
    this.calendarList = undefined
    this.access = undefined
    void this.connect()
  }

  async stop(): Promise<void> {
    this.stopped = true
    clearTimeout(this.retryTimer)
    this.closeImap()
  }

  private async connect(): Promise<void> {
    clearTimeout(this.retryTimer)
    if (!this.refreshToken) return this.setStatus('login-required', t(AUTH_TEXT))
    this.setStatus('connecting')
    try {
      await this.accessToken()
      if (!this.stopped) this.setStatus('ready')
    } catch (e) {
      if (this.stopped) return
      this.failed(e)
    }
  }

  protected failed(e: unknown): void {
    if (e instanceof GoogleAuthError || isAuth(e)) return this.setStatus('login-required', t(AUTH_TEXT))
    this.setStatus('error', t('Google nicht erreichbar.'))
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => void this.connect(), RETRY_MS)
  }

  // Zugriffstoken, eine Minute vor Ablauf ein neues. Mehrere Aufrufe teilen sich eine Erneuerung.
  private accessToken(): Promise<string> {
    if (this.access && this.access.expiresAt - 60_000 > Date.now()) return Promise.resolve(this.access.token)
    this.refreshing ??= refreshAccessToken(this.servers.endpoints, this.client, this.refreshToken, this.servers.fetch)
      .then((tokens) => {
        this.access = { token: tokens.accessToken, expiresAt: tokens.expiresAt }
        return tokens.accessToken
      })
      .finally(() => {
        this.refreshing = undefined
      })
    return this.refreshing
  }

  private has(scope: string): boolean {
    // Ältere Antworten ohne scope-Feld: alles angefragte gilt als erteilt
    return !this.record.scopes.length || this.record.scopes.includes(scope)
  }

  protected async imapLogins(): Promise<ImapLogin[]> {
    if (!this.has(GOOGLE_SCOPES.mail)) throw new Error(t('Bei der Anmeldung wurde der Zugriff auf Gmail nicht erlaubt. Melde dich neu an und lass den Haken bei Gmail.'))
    return [{ user: this.record.email, accessToken: await this.accessToken() }]
  }

  // ---------- Kalender ----------

  // Fehler der Calendar API: 401 heißt neu anmelden, sonst als lesbarer Fehler weiter
  private apiError(e: unknown, what: string): Error {
    if (e instanceof GoogleAuthError || (e instanceof GoogleApiError && e.status === 401)) {
      this.failed(new GoogleAuthError('401'))
      return new Error(t(AUTH_TEXT))
    }
    if (e instanceof GoogleApiError) return new Error(`${what} (Google ${e.status})`)
    return e instanceof Error ? e : new Error(what)
  }

  getCalendars(): Promise<CalendarInfo[]> {
    if (!this.has(GOOGLE_SCOPES.calendar)) {
      return Promise.reject(new Error(t('Bei der Anmeldung wurde der Zugriff auf den Google Kalender nicht erlaubt. Melde dich neu an und lass den Haken beim Kalender.')))
    }
    const c = this.calendarList
    if (c && Date.now() - c.at < 60_000) return c.list
    const list = this.calendar.calendars().catch((e: unknown) => {
      if (this.calendarList?.list === list) this.calendarList = undefined
      throw this.apiError(e, t('Kalender nicht geladen'))
    })
    this.calendarList = { at: Date.now(), list }
    return list
  }

  async getCalendar(start: number, end: number, calendarIds?: string[]): Promise<CalendarEvent[]> {
    const all = await this.getCalendars()
    const ids = calendarIds ?? all.filter((c) => c.isDefault).map((c) => c.id)
    try {
      const lists = await Promise.all(ids.map((id) => this.calendar.events(id, start, end)))
      const out: CalendarEvent[] = []
      for (const e of lists.flat()) {
        this.details.set(e.event.id, e.details)
        this.refs.set(e.event.id, e.ref)
        out.push(e.event)
      }
      for (const m of [this.details, this.refs]) while (m.size > 2000) m.delete(m.keys().next().value as string)
      return out.sort((a, b) => a.start - b.start)
    } catch (e) {
      throw this.apiError(e, t('Termine nicht geladen'))
    }
  }

  async getEventAttendees(eventId: string): Promise<EventAttendees> {
    return this.details.get(eventId) ?? { attendees: [] }
  }

  // Neuer Termin im gewählten Kalender, sonst im Hauptkalender. Einladungen und Teams-Besprechungen gibt es
  // nur in Microsoft-Konten.
  async createEvent(ev: NewCalendarEvent): Promise<void> {
    if (!ev.subject.trim()) throw new Error(t('Titel fehlt'))
    if (!(ev.end > ev.start)) throw new Error(t('Das Ende muss nach dem Beginn liegen'))
    if (ev.attendees.length || ev.teamsMeeting) throw new Error(t('Google-Termine legt die App ohne Einladungen und ohne Teams-Besprechung an.'))
    const calendar = await this.writableCalendar(ev.calendarId)
    try {
      await this.calendar.create(calendar, ev)
    } catch (e) {
      throw this.apiError(e, t('Termin nicht angelegt'))
    }
  }

  // Termin in einen anderen Kalender desselben Kontos. Bei einer Serie wandern alle Termine mit.
  async moveEvent(eventId: string, calendarId: string): Promise<void> {
    const ref = this.refs.get(eventId)
    if (!ref) throw new Error(t('Termin nicht gefunden. Lade den Kalender neu und versuche es noch einmal.'))
    const target = await this.writableCalendar(calendarId)
    try {
      await this.calendar.move(ref.calendarId, ref.eventId, target)
      this.refs.delete(eventId)
    } catch (e) {
      throw this.apiError(e, t('Termin nicht verschoben'))
    }
  }

  private async writableCalendar(id?: string): Promise<string> {
    const list = await this.getCalendars()
    const cal = id ? list.find((c) => c.id === id) : list.find((c) => c.isDefault)
    if (!cal) throw new Error(t('Kalender nicht gefunden'))
    if (cal.readOnly) throw new Error(t('In diesen Kalender kann die App keine Termine schreiben'))
    return cal.id
  }
}
