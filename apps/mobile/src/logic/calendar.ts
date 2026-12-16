// Termine aller Konten als eine Liste nach Tagen, wie die Liste in Kalender auf dem iPhone.
// Reine Funktionen, getestet in test/mobile-calendar.test.ts.
import type { CalendarEvent, CalendarInfo } from '@shared/types'
import { addDays, dayKey, startOfDay } from './format'

export interface AccountEvent {
  account: string
  event: CalendarEvent
}

export interface AgendaEntry extends AccountEvent {
  // Begann an einem früheren Tag (mehrtägig)
  continued: boolean
  // Endet an einem späteren Tag
  continues: boolean
}

export interface AgendaDay {
  key: string
  day: number
  entries: AgendaEntry[]
}

// Zeitraum, in dem die App einen Termin aus einer Mitteilung sucht: eine Woche zurück, gut vier Wochen voraus
export const WINDOW_BEFORE = 7
export const WINDOW_AFTER = 35

export function windowAround(day: number): { start: number; end: number } {
  const d = startOfDay(day)
  return { start: addDays(d, -WINDOW_BEFORE), end: addDays(d, WINDOW_AFTER) }
}

// Kalender, die der Nutzer ausgeblendet hat: Schlüssel `<konto>|<kalender>`
export function calendarKey(account: string, calendarId: string | undefined): string {
  return `${account}|${calendarId ?? 'default'}`
}

// Alle Konten zusammen. Dieselbe Besprechung in zwei Konten (gleiche iCalUId, ohne sie gleicher Betreff und
// gleiche Zeit) steht nur einmal da, beim ersten Konto. Ausgeblendete Kalender fehlen.
export function mergeEvents(lists: { account: string; events: CalendarEvent[] }[], hidden: ReadonlySet<string> = new Set()): AccountEvent[] {
  const seen = new Set<string>()
  // Betreff und Zeit → Konto: zwei gleiche Termine im selben Konto bleiben beide
  const similar = new Map<string, string>()
  const out: AccountEvent[] = []
  for (const { account, events } of lists) {
    for (const event of events) {
      if (hidden.has(calendarKey(account, event.calendarId))) continue
      const uid = event.iCalUId ? `${event.iCalUId}|${event.start}` : undefined
      if (uid) {
        if (seen.has(uid)) continue
        seen.add(uid)
      }
      const look = `${event.subject.trim().toLowerCase()}|${event.start}|${event.end}`
      const owner = similar.get(look)
      if (owner !== undefined && owner !== account) continue
      similar.set(look, account)
      out.push({ account, event })
    }
  }
  return out.sort(compareEvents)
}

function compareEvents(a: AccountEvent, b: AccountEvent): number {
  return Number(b.event.isAllDay) - Number(a.event.isAllDay) || a.event.start - b.event.start || a.event.end - b.event.end || a.event.subject.localeCompare(b.event.subject)
}

// Tage von from bis to (ausschließlich) mit ihren Terminen. Ein mehrtägiger Termin steht an jedem Tag,
// den er berührt. Heute und die Tage in keep stehen immer da, auch ohne Termine. Leere andere Tage fehlen.
export function agendaDays(events: AccountEvent[], from: number, to: number, now = Date.now(), keep: number[] = []): AgendaDay[] {
  const days = new Map<string, AgendaDay>()
  const dayOf = (ms: number) => {
    const key = dayKey(ms)
    let d = days.get(key)
    if (!d) {
      d = { key, day: startOfDay(ms), entries: [] }
      days.set(key, d)
    }
    return d
  }
  for (const d of [now, ...keep]) if (startOfDay(d) >= startOfDay(from) && startOfDay(d) < to) dayOf(d)
  for (const e of events) {
    const first = Math.max(startOfDay(e.event.start), startOfDay(from))
    // Ende ausschließlich: Ganztägig bis Mitternacht, ein Termin bis 00:00 gehört nicht zum nächsten Tag
    const lastMs = Math.max(e.event.start, e.event.end - 1)
    const last = Math.min(startOfDay(lastMs), addDays(startOfDay(to), -1))
    for (let d = first; d <= last; d = addDays(d, 1)) {
      dayOf(d).entries.push({
        ...e,
        continued: d > startOfDay(e.event.start),
        continues: d < startOfDay(lastMs)
      })
    }
  }
  return [...days.values()].sort((a, b) => a.day - b.day).map((d) => ({ ...d, entries: d.entries.sort(compareEvents) }))
}

// Wo die Linie „jetzt“ in der Liste von heute steht: vor dem ersten Termin, der noch nicht begonnen hat
// (ganztägige zählen nicht)
export function nowIndex(entries: AgendaEntry[], now = Date.now()): number {
  const i = entries.findIndex((e) => !e.event.isAllDay && !e.continued && e.event.start > now)
  return i === -1 ? entries.length : i
}

export function isPast(e: CalendarEvent, now = Date.now()): boolean {
  return e.end <= now
}

export function isNow(e: CalendarEvent, now = Date.now()): boolean {
  return !e.isAllDay && e.start <= now && e.end > now
}

// Abgelehnt oder vom Organisator abgesagt: durchgestrichen
export function isDeclined(e: CalendarEvent): boolean {
  return !!e.isCancelled || e.myResponse === 'declined'
}

// Farben je Konto wie in der Electron-App (ACCOUNT_COLORS in src/renderer/src/lib/calendar.ts)
export const ACCOUNT_COLORS = ['#5b5fc7', '#038387', '#ca5010', '#c239b3', '#0078d4', '#498205', '#8764b8', '#d13438']

export function eventColor(e: CalendarEvent, calendars: CalendarInfo[] | undefined, accountColor: string): string {
  const cal = calendars?.find((c) => c.id === (e.calendarId ?? 'default')) ?? (e.calendarId ? undefined : calendars?.find((c) => c.isDefault))
  return cal?.color ?? accountColor
}

// Lokale Erinnerungen für die nächsten Termine. iOS hält höchstens 64 geplante Mitteilungen je App.
export const MAX_REMINDERS = 60

export interface Reminder {
  id: string
  at: number
  account: string
  eventId: string
  title: string
  start: number
  end: number
  location?: string
}

export function reminderPlan(events: AccountEvent[], leadMinutes: number | null, now = Date.now()): Reminder[] {
  if (leadMinutes === null) return []
  const out: Reminder[] = []
  for (const { account, event } of events) {
    if (event.isAllDay || isDeclined(event)) continue
    const at = event.start - leadMinutes * 60_000
    if (at <= now) continue
    out.push({
      id: `reminder:${account}:${event.id}:${event.start}`,
      at,
      account,
      eventId: event.id,
      title: event.subject,
      start: event.start,
      end: event.end,
      location: event.location
    })
  }
  return out.sort((a, b) => a.at - b.at).slice(0, MAX_REMINDERS)
}

// Die sieben Tage der Woche um day, für den Wochenstreifen. firstWeekday wie bei Apple: 1 Sonntag, 2 Montag.
export function weekOf(day: number, firstWeekday = 2): number[] {
  const d = startOfDay(day)
  const offset = (new Date(d).getDay() - (firstWeekday - 1) + 7) % 7
  const first = addDays(d, -offset)
  return Array.from({ length: 7 }, (_, i) => addDays(first, i))
}
