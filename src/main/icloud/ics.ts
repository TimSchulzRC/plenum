// Termine aus iCalendar-Objekten (CalDAV) für den Kalender der App, mit Serienterminen und ihren
// Ausnahmen. Ohne Electron-Abhängigkeit, damit die Tests die Datei direkt laden.
import ICAL from 'ical.js'
import type { CalendarEvent, EventAttendee, EventAttendees } from '@shared/types'
import { attendeeResponse } from '@shared/attendees'
import { t } from '@shared/i18n'

export interface IcsEvent {
  event: CalendarEvent
  details: EventAttendees
}

// Teams-Link aus einer weitergeleiteten Einladung im Text, damit „Teilnehmen“ auch im iCloud-Kalender geht
const TEAMS_LINK = /https:\/\/teams\.(?:microsoft|live)\.com\/(?:l\/meetup-join|meet)\/[^\s<>"]+/i
// Ein Serientermin, der vor Jahren täglich begann, braucht viele Schritte bis heute. Mehr nicht.
const MAX_STEPS = 20_000

const mail = (v: unknown) => String(v ?? '').replace(/^mailto:/i, '') || undefined

// Ganztägige Termine wie bei Graph als Mitternacht UTC (siehe calendarDay in lib/calendar.ts), sonst der Zeitpunkt
function ms(time: ICAL.Time): number {
  return time.isDate ? Date.UTC(time.year, time.month - 1, time.day) : time.toJSDate().getTime()
}

function attendeesOf(vevent: ICAL.Component, organizerEmail?: string): EventAttendee[] {
  const organizer = organizerEmail?.toLowerCase()
  const out: EventAttendee[] = []
  for (const p of vevent.getAllProperties('attendee')) {
    const email = mail(p.getFirstValue())
    const name = (p.getParameter('cn') as string | undefined) || undefined
    if (!email && !name) continue
    if (organizer && email?.toLowerCase() === organizer) continue
    const role = String(p.getParameter('role') ?? '').toUpperCase()
    const cutype = String(p.getParameter('cutype') ?? '').toUpperCase()
    const type: EventAttendee['type'] = cutype === 'ROOM' || cutype === 'RESOURCE' ? 'resource' : role === 'OPT-PARTICIPANT' ? 'optional' : 'required'
    out.push({ name, email, type, response: attendeeResponse(partstat(p)) })
  }
  return out
}

// PARTSTAT in der Schreibweise, die attendeeResponse kennt
function partstat(p: ICAL.Property): string {
  const v = String(p.getParameter('partstat') ?? '').toUpperCase()
  return v === 'ACCEPTED' ? 'accepted' : v === 'DECLINED' ? 'declined' : v === 'TENTATIVE' ? 'tentative' : 'none'
}

function mapOne(item: ICAL.Event, start: ICAL.Time, end: ICAL.Time, idBase: string, me: string[]): IcsEvent {
  const v = item.component
  const organizerProp = v.getFirstProperty('organizer')
  const organizerEmail = mail(organizerProp?.getFirstValue())
  const organizer = (organizerProp?.getParameter('cn') as string | undefined) || organizerEmail
  const attendees = attendeesOf(v, organizerEmail)
  const description = item.description || undefined
  const url = String(v.getFirstPropertyValue('url') ?? '') || undefined
  const joinUrl = [url, description, item.location].map((s) => s?.match(TEAMS_LINK)?.[0]).find(Boolean)
  const mine = v.getAllProperties('attendee').find((p) => me.includes(mail(p.getFirstValue())?.toLowerCase() ?? ''))
  const allDay = start.isDate
  const startMs = ms(start)
  let endMs = ms(end)
  // Ohne Ende dauert ein ganztägiger Termin einen Tag, ein anderer keinen Augenblick
  if (endMs <= startMs) endMs = allDay ? startMs + 86_400_000 : startMs
  const recurrence = v.hasProperty('recurrence-id') ? `|${startMs}` : ''
  return {
    event: {
      id: `${idBase}|${item.uid}${recurrence}`,
      subject: item.summary || t('(Kein Titel)'),
      start: startMs,
      end: endMs,
      isAllDay: allDay,
      location: item.location || undefined,
      organizer,
      organizerEmail,
      joinUrl,
      isOnlineMeeting: !!joinUrl,
      isCancelled: String(v.getFirstPropertyValue('status') ?? '').toUpperCase() === 'CANCELLED',
      showAs: String(v.getFirstPropertyValue('transp') ?? '').toUpperCase() === 'TRANSPARENT' ? 'free' : 'busy',
      // PARTSTAT wie geliefert, damit der Kalender eine offene Einladung (NEEDS-ACTION, auch ohne
      // Angabe) von einem Termin ohne Einladung unterscheidet. Organisierst du selbst (mit irgendeiner
      // deiner Adressen), zählt das, auch wenn du zusätzlich unter den Eingeladenen stehst.
      myResponse: organizerEmail && me.includes(organizerEmail.toLowerCase()) ? 'organizer' : mine ? String(mine.getParameter('partstat') ?? 'NEEDS-ACTION').toLowerCase() : undefined,
      isPrivate: ['PRIVATE', 'CONFIDENTIAL'].includes(String(v.getFirstPropertyValue('class') ?? '').toUpperCase()),
      iCalUId: item.uid || undefined,
      attendees
    },
    details: { attendees, organizerEmail, body: description }
  }
}

// Termine eines Kalenderobjekts (ein UID, ggf. Serie mit Ausnahmen) im Zeitraum [from, to).
// idBase unterscheidet Kalender, me sind die eigenen Adressen (für die eigene Antwort).
export function eventsInRange(ics: string, from: number, to: number, idBase: string, me: string[] = []): IcsEvent[] {
  const root = new ICAL.Component(ICAL.parse(ics))
  for (const tz of root.getAllSubcomponents('vtimezone')) {
    const id = String(tz.getFirstPropertyValue('tzid') ?? '')
    if (id && !ICAL.TimezoneService.has(id)) ICAL.TimezoneService.register(new ICAL.Timezone(tz))
  }
  const vevents = root.getAllSubcomponents('vevent')
  const masters = vevents.filter((v) => !v.hasProperty('recurrence-id'))
  const exceptions = vevents.filter((v) => v.hasProperty('recurrence-id'))
  const mine = me.map((a) => a.toLowerCase())
  const out: IcsEvent[] = []
  // Ein Termin ohne Dauer zählt, wenn er im Zeitraum beginnt
  const inRange = ({ event: e }: IcsEvent) => (e.end > from && e.start < to) || (e.start === e.end && e.start >= from && e.start < to)
  for (const master of masters) {
    const ev = new ICAL.Event(master)
    if (!ev.isRecurring()) {
      const one = mapOne(ev, ev.startDate, ev.endDate, idBase, mine)
      if (inRange(one)) out.push(one)
      continue
    }
    // Ein Vorkommen, das von später in den Zeitraum verschoben wurde, kommt erst bei seinem alten Datum dran
    let lastMoved = -Infinity
    for (const x of exceptions) {
      if (String(x.getFirstPropertyValue('uid')) !== ev.uid) continue
      const xe = new ICAL.Event(x)
      ev.relateException(xe)
      if (ms(xe.startDate) < to) lastMoved = Math.max(lastMoved, ms(xe.recurrenceId))
    }
    const it = ev.iterator()
    for (let i = 0, next = it.next(); next && i < MAX_STEPS; i++, next = it.next()) {
      const d = ev.getOccurrenceDetails(next)
      const one = mapOne(d.item, d.startDate, d.endDate, idBase, mine)
      // Die ID gilt für das Vorkommen, auch wenn eine Ausnahme es verschoben hat
      one.event.id = `${idBase}|${ev.uid}|${ms(d.recurrenceId)}`
      if (one.event.start >= to && ms(d.recurrenceId) >= to && ms(d.recurrenceId) > lastMoved) break
      if (inRange(one)) out.push(one)
    }
  }
  // Ausnahmen ohne Serie (nur eine Einladung zu einem einzelnen Vorkommen)
  if (!masters.length) {
    for (const x of exceptions) {
      const ev = new ICAL.Event(x)
      const one = mapOne(ev, ev.startDate, ev.endDate, idBase, mine)
      if (inRange(one)) out.push(one)
    }
  }
  return out
}

const pad = (n: number) => String(n).padStart(2, '0')

// Ganztägig zählen Kalendertage: der lokale Tag des Zeitpunkts (wie localDay in engine/events.ts)
function dateOf(ms: number): ICAL.Time {
  const d = new Date(ms)
  return ICAL.Time.fromDateString(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)
}

// Neuer Termin als iCalendar-Objekt für CalDAV. Zeiten in UTC, ganztägige als Datum (Ende exklusiv).
// Ohne Teilnehmer: Einladungen verschickt die App aus iCloud nicht.
export function newEventIcs(ev: { subject: string; start: number; end: number; isAllDay: boolean; location?: string; body?: string }, uid: string, now = Date.now()): string {
  const cal = new ICAL.Component(['vcalendar', [], []])
  cal.addPropertyWithValue('version', '2.0')
  cal.addPropertyWithValue('prodid', '-//Plenum//Plenum//EN')
  cal.addPropertyWithValue('calscale', 'GREGORIAN')
  const v = new ICAL.Component('vevent')
  v.addPropertyWithValue('uid', uid)
  v.addPropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(now), true))
  v.addPropertyWithValue('created', ICAL.Time.fromJSDate(new Date(now), true))
  v.addPropertyWithValue('dtstart', ev.isAllDay ? dateOf(ev.start) : ICAL.Time.fromJSDate(new Date(ev.start), true))
  v.addPropertyWithValue('dtend', ev.isAllDay ? dateOf(ev.end) : ICAL.Time.fromJSDate(new Date(ev.end), true))
  v.addPropertyWithValue('summary', ev.subject)
  if (ev.location) v.addPropertyWithValue('location', ev.location)
  if (ev.body) v.addPropertyWithValue('description', ev.body)
  v.addPropertyWithValue('transp', 'OPAQUE')
  cal.addSubcomponent(v)
  return cal.toString().replace(/\r?\n/g, '\r\n') + '\r\n'
}
