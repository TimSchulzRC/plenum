// Ansichten des Kalenders wie in Kalender auf dem iPhone: Liste, Tag, 3 Tage, Woche und Monat. Zeiträume, Blättern,
// das Monatsraster und wie Termine in der Zeitleiste eines Tages nebeneinander stehen. Dazu die festen Blöcke, in
// denen die App Termine lädt. Reine Funktionen, getestet in test/mobile-calendar-views.test.ts.
import type { AgendaEntry } from './calendar'
import { weekOf } from './calendar'
import { addDays, daysBetween, startOfDay } from './format'

export type CalendarView = 'list' | 'day' | 'threeDays' | 'week' | 'month'

export const CALENDAR_VIEWS: readonly CalendarView[] = ['list', 'day', 'threeDays', 'week', 'month']

// Spalten der Zeitleiste je Ansicht
export const GRID_DAYS: Partial<Record<CalendarView, number>> = { day: 1, threeDays: 3, week: 7 }

export interface Range {
  start: number
  end: number
}

// Wochen des Monats um focus, jede mit sieben Tagen, ab dem ersten Wochentag (1 Sonntag, 2 Montag)
export function monthGrid(focus: number, firstWeekday = 2): number[][] {
  const d = new Date(focus)
  const first = new Date(d.getFullYear(), d.getMonth(), 1).getTime()
  const next = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime()
  const weeks: number[][] = []
  for (let week = weekOf(first, firstWeekday); week[0] < next; week = weekOf(addDays(week[0], 7), firstWeekday)) weeks.push(week)
  return weeks
}

// Die Tage, die eine Ansicht um focus zeigt. Die Liste hat keinen festen Zeitraum, sie wächst beim Scrollen.
export function viewRange(view: CalendarView, focus: number, firstWeekday = 2): Range {
  const day = startOfDay(focus)
  switch (view) {
    case 'week': {
      const start = weekOf(day, firstWeekday)[0]
      return { start, end: addDays(start, 7) }
    }
    case 'month': {
      const weeks = monthGrid(day, firstWeekday)
      return { start: weeks[0][0], end: addDays(weeks[weeks.length - 1][6], 1) }
    }
    case 'list':
      return { start: day, end: addDays(day, LIST_DAYS) }
    default:
      return { start: day, end: addDays(day, GRID_DAYS[view] ?? 1) }
  }
}

// So viele Tage zeigt die Liste zuerst, beim Scrollen kommen weitere dazu
export const LIST_DAYS = 28

// Vor oder zurück blättern: einen Tag, drei Tage, eine Woche oder einen Monat (zum Ersten)
export function stepView(view: CalendarView, focus: number, dir: 1 | -1): number {
  const day = startOfDay(focus)
  if (view === 'month') {
    const d = new Date(day)
    return new Date(d.getFullYear(), d.getMonth() + dir, 1).getTime()
  }
  if (view === 'list') return addDays(day, 7 * dir)
  return addDays(day, (GRID_DAYS[view] ?? 1) * dir)
}

// ---------- Laden in festen Blöcken ----------

// Termine lädt die App in Blöcken von vier Wochen ab einem festen Montag. Jeder Zeitraum setzt sich daraus zusammen,
// und beim Blättern bleiben die Schlüssel im Zwischenspeicher gleich.
export const BLOCK_DAYS = 28
// Erst beim Aufruf in Ortszeit: Ändert sich die Zeitzone, beginnen die Blöcke weiter um Mitternacht
const epoch = () => new Date(2024, 0, 1).getTime()

export function blockRange(index: number): Range {
  const e = epoch()
  return { start: addDays(e, index * BLOCK_DAYS), end: addDays(e, (index + 1) * BLOCK_DAYS) }
}

// Blöcke, die start bis end (ausschließlich) abdecken
export function blocksFor(range: Range): number[] {
  const e = epoch()
  const index = (ms: number) => Math.floor(daysBetween(e, ms) / BLOCK_DAYS)
  const first = index(range.start)
  const last = index(Math.max(range.start, range.end - 1))
  return Array.from({ length: last - first + 1 }, (_, i) => first + i)
}

// ---------- Zeitleiste eines Tages ----------

export interface TimedBlock {
  entry: AgendaEntry
  // Minuten ab Mitternacht dieses Tages, auf den Tag beschnitten
  top: number
  bottom: number
  // Spalte bei Überschneidungen und wie viele Spalten die Gruppe hat
  col: number
  cols: number
}

const DAY_MINUTES = 24 * 60

// Minuten ab Mitternacht nach der Uhr, nicht nach verstrichener Zeit: An Tagen mit Zeitumstellung steht ein
// Termin um 22 Uhr so bei 22 Uhr wie an jedem anderen Tag
export function wallMinutes(ms: number): number {
  const d = new Date(ms)
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60
}

// Ganztägige Termine stehen über der Zeitleiste, dazu die Tage mitten in einem mehrtägigen Termin
export function isAllDayEntry(entry: AgendaEntry): boolean {
  return entry.event.isAllDay || (entry.continued && entry.continues)
}

// Wo die Termine eines Tages in der Zeitleiste stehen. Was sich überschneidet, teilt sich die Breite. Kurze Termine
// zählen dabei mit ihrer sichtbaren Mindesthöhe (minMinutes), damit ihre Titel lesbar bleiben.
export function layoutDay(entries: AgendaEntry[], day: number, minMinutes = 20): TimedBlock[] {
  const start = startOfDay(day)
  const end = addDays(start, 1)
  const items = entries
    // Auch Termine ohne Dauer um Mitternacht
    .filter((e) => !isAllDayEntry(e) && (e.event.end > start || e.event.start === start) && e.event.start < end)
    .map((entry) => {
      const top = entry.event.start <= start ? 0 : wallMinutes(entry.event.start)
      const wallEnd = entry.event.end >= end ? DAY_MINUTES : wallMinutes(entry.event.end)
      // Wird die Uhr zurückgestellt, kann das Ende nach der Uhr vor dem Beginn liegen: dann die echte Dauer
      const bottom = wallEnd >= top ? wallEnd : Math.min(DAY_MINUTES, top + (entry.event.end - entry.event.start) / 60_000)
      return { entry, top, bottom, visualBottom: Math.min(DAY_MINUTES, Math.max(bottom, top + minMinutes)) }
    })
    .sort((a, b) => a.top - b.top || b.bottom - a.bottom)

  const out: TimedBlock[] = []
  let group: { block: TimedBlock; visualBottom: number }[] = []
  let groupEnd = -1
  const columns: number[] = []
  const flush = () => {
    const cols = Math.max(1, columns.length)
    for (const g of group) g.block.cols = cols
    group = []
    columns.length = 0
  }
  for (const item of items) {
    if (item.top >= groupEnd) {
      flush()
      groupEnd = -1
    }
    let col = columns.findIndex((bottom) => bottom <= item.top)
    if (col === -1) {
      col = columns.length
      columns.push(item.visualBottom)
    } else columns[col] = item.visualBottom
    const block: TimedBlock = { entry: item.entry, top: item.top, bottom: item.bottom, col, cols: 1 }
    out.push(block)
    group.push({ block, visualBottom: item.visualBottom })
    groupEnd = Math.max(groupEnd, item.visualBottom)
  }
  flush()
  return out
}

// Wohin die Zeitleiste beim Öffnen scrollt (Minuten ab Mitternacht): mit heute kurz vor jetzt, sonst kurz vor dem
// ersten Termin, ohne Termine 8 Uhr
export function initialMinutes(days: number[], blocks: TimedBlock[], now = Date.now()): number {
  if (days.some((d) => daysBetween(d, now) === 0)) return Math.max(0, wallMinutes(now) - 90)
  const first = blocks.reduce((min, b) => Math.min(min, b.top), Infinity)
  return Math.max(0, (Number.isFinite(first) ? Math.min(first, 8 * 60) : 8 * 60) - 30)
}
