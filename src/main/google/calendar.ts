// Google Calendar API v3 in die Typen der Kalenderansicht. Ohne Electron-Abhängigkeit, damit die Tests die
// Datei direkt laden. Serien liefert Google mit singleEvents=true schon aufgelöst.
import type { CalendarEvent, CalendarInfo, EventAttendee, EventAttendees, NewCalendarEvent } from '@shared/types'
import { attendeeResponse } from '@shared/attendees'
import { t } from '@shared/i18n'

export const GOOGLE_API = 'https://www.googleapis.com'

const TEAMS_LINK = /https:\/\/teams\.(?:microsoft|live)\.com\/(?:l\/meetup-join|meet)\/[^\s<>"]+/i

export class GoogleApiError extends Error {
  readonly status: number
  readonly reason?: string
  constructor(status: number, reason?: string) {
    super(`Google ${status}${reason ? ` ${reason}` : ''}`)
    this.name = 'GoogleApiError'
    this.status = status
    this.reason = reason
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */

export function mapCalendar(c: any): CalendarInfo {
  return {
    id: String(c.id),
    name: String(c.summaryOverride || c.summary || t('Kalender')),
    color: typeof c.backgroundColor === 'string' && /^#[0-9a-f]{6}$/i.test(c.backgroundColor) ? c.backgroundColor.toUpperCase() : undefined,
    ...(c.primary ? { isDefault: true } : {}),
    ...(c.accessRole === 'owner' || c.accessRole === 'writer' ? {} : { readOnly: true }),
    ...(c.selected || c.primary ? {} : { hidden: true })
  }
}

// Ganztägig: Mitternacht UTC wie bei iCloud (siehe icloud/ics.ts), sonst der Zeitpunkt
function when(x: any): { ms: number; allDay: boolean } | undefined {
  if (typeof x?.date === 'string') {
    const [y, m, d] = x.date.split('-').map(Number)
    return { ms: Date.UTC(y, m - 1, d), allDay: true }
  }
  const ms = Date.parse(x?.dateTime ?? '')
  return Number.isFinite(ms) ? { ms, allDay: false } : undefined
}

const response = (s?: string) => (s === 'accepted' ? 'accepted' : s === 'declined' ? 'declined' : s === 'tentative' ? 'tentative' : 'none')

// Beschreibung kommt als einfaches HTML oder Klartext. Für das Popover reicht Klartext mit Zeilenumbrüchen.
export function plainDescription(html?: string): string | undefined {
  if (!html) return undefined
  const text = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, (_m, href: string, label: string) => (label.replace(/<[^>]+>/g, '') === href ? href : `${label.replace(/<[^>]+>/g, '')} (${href})`))
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text || undefined
}

export interface GoogleEvent {
  event: CalendarEvent
  details: EventAttendees
  // Zum Verschieben: Kalender und Ereignis bei Google, bei einer Serie das Ereignis der Serie
  ref: { calendarId: string; eventId: string }
}

// ID in der App: Kalender und Ereignis, weil dasselbe Ereignis in mehreren Kalendern eines Kontos stehen kann
export const eventKey = (calendarId: string, eventId: string): string => `${calendarId}|${eventId}`

export function mapEvent(e: any, calendarId: string): GoogleEvent | undefined {
  const start = when(e.start)
  const endW = when(e.end)
  if (!start || typeof e.id !== 'string') return undefined
  let end = endW?.ms ?? start.ms
  if (end <= start.ms) end = start.allDay ? start.ms + 86_400_000 : start.ms
  const organizerEmail: string | undefined = e.organizer?.email || undefined
  const list: any[] = Array.isArray(e.attendees) ? e.attendees : []
  const attendees: EventAttendee[] = list
    .filter((a) => !a.organizer && (a.email || a.displayName))
    .map((a) => ({
      name: a.displayName || undefined,
      email: a.email || undefined,
      type: a.resource ? 'resource' : a.optional ? 'optional' : 'required',
      response: attendeeResponse(response(a.responseStatus))
    }))
  const self = list.find((a) => a.self)
  const description = plainDescription(e.description)
  const video = (e.conferenceData?.entryPoints as any[] | undefined)?.find((p) => p.entryPointType === 'video')?.uri
  const teams = [description, e.location].map((s) => s?.match(TEAMS_LINK)?.[0]).find(Boolean)
  const joinUrl: string | undefined = teams || e.hangoutLink || video || undefined
  return {
    event: {
      id: eventKey(calendarId, e.id),
      subject: e.summary || t('(Kein Titel)'),
      start: start.ms,
      end,
      isAllDay: start.allDay,
      location: e.location || undefined,
      organizer: e.organizer?.displayName || organizerEmail,
      organizerEmail,
      joinUrl,
      isOnlineMeeting: !!joinUrl,
      isCancelled: e.status === 'cancelled',
      showAs: e.transparency === 'transparent' ? 'free' : 'busy',
      myResponse: e.organizer?.self ? 'organizer' : self ? (self.responseStatus === 'needsAction' ? 'needs-action' : String(self.responseStatus)) : undefined,
      isPrivate: e.visibility === 'private' || e.visibility === 'confidential',
      iCalUId: e.iCalUID || undefined,
      attendees,
      calendarId
    },
    details: { attendees, organizerEmail, body: description },
    ref: { calendarId, eventId: e.recurringEventId || e.id }
  }
}

const pad = (n: number) => String(n).padStart(2, '0')
const localDate = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// Neuer Termin ohne Teilnehmer, ganztägig mit Datum (Ende ausschließlich), sonst mit Zeitpunkt in UTC
export function newEventBody(ev: Pick<NewCalendarEvent, 'subject' | 'start' | 'end' | 'isAllDay' | 'location' | 'body'>): Record<string, unknown> {
  const time = (ms: number) => (ev.isAllDay ? { date: localDate(ms) } : { dateTime: new Date(ms).toISOString() })
  return {
    summary: ev.subject,
    ...(ev.location ? { location: ev.location } : {}),
    ...(ev.body ? { description: ev.body } : {}),
    start: time(ev.start),
    end: time(ev.end),
    transparency: 'opaque'
  }
}

export class GoogleCalendarApi {
  private readonly token: () => Promise<string>
  private readonly base: string
  private readonly fetchFn: typeof fetch
  constructor(token: () => Promise<string>, base: string, fetchFn: typeof fetch = fetch) {
    this.token = token
    this.base = base
    this.fetchFn = fetchFn
  }

  private async call(path: string, init: { method?: string; body?: unknown; query?: Record<string, string> } = {}): Promise<any> {
    const u = new URL(`${this.base}/calendar/v3${path}`)
    for (const [k, v] of Object.entries(init.query ?? {})) u.searchParams.set(k, v)
    const res = await this.fetchFn(u.toString(), {
      method: init.method ?? 'GET',
      headers: { authorization: `Bearer ${await this.token()}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined
    })
    if (res.status === 204) return undefined
    const json = (await res.json().catch(() => undefined)) as any
    if (!res.ok) throw new GoogleApiError(res.status, json?.error?.errors?.[0]?.reason ?? json?.error?.status)
    return json
  }

  async calendars(): Promise<CalendarInfo[]> {
    const out: CalendarInfo[] = []
    let pageToken: string | undefined
    do {
      const r = await this.call('/users/me/calendarList', { query: { maxResults: '250', ...(pageToken ? { pageToken } : {}) } })
      out.push(...((r?.items ?? []) as any[]).filter((c) => !c.deleted).map(mapCalendar))
      pageToken = r?.nextPageToken
    } while (pageToken)
    return out
  }

  async events(calendarId: string, start: number, end: number): Promise<GoogleEvent[]> {
    const out: GoogleEvent[] = []
    let pageToken: string | undefined
    let pages = 0
    do {
      const r = await this.call(`/calendars/${encodeURIComponent(calendarId)}/events`, {
        query: {
          timeMin: new Date(start).toISOString(),
          timeMax: new Date(end).toISOString(),
          singleEvents: 'true',
          maxResults: '2500',
          ...(pageToken ? { pageToken } : {})
        }
      })
      for (const e of (r?.items ?? []) as any[]) {
        const m = mapEvent(e, calendarId)
        if (m) out.push(m)
      }
      pageToken = r?.nextPageToken
    } while (pageToken && ++pages < 10)
    return out
  }

  async create(calendarId: string, ev: NewCalendarEvent): Promise<void> {
    await this.call(`/calendars/${encodeURIComponent(calendarId)}/events`, { method: 'POST', body: newEventBody(ev) })
  }

  // Ganzes Ereignis (bei einer Serie alle Termine) in einen anderen Kalender
  async move(calendarId: string, eventId: string, destination: string): Promise<void> {
    await this.call(`/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}/move`, { method: 'POST', query: { destination } })
  }
}
