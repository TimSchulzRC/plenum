import { addDays, addMonths, addWeeks, format, isSameDay, isSameYear, isToday, isYesterday, differenceInCalendarDays, startOfDay, startOfMonth, startOfWeek, startOfYear } from 'date-fns'
import { de, enUS } from 'date-fns/locale'
import { getLocale, t, uses12Hours } from '@shared/i18n'
import type { Locale as DateLocale } from 'date-fns'

// Datumsformate je Sprache. Englisch folgt den Gewohnheiten aus den USA (Monat zuerst).
// {time} steht für die Uhrzeit, deren Format die Einstellung „Zeitformat“ wählt, unabhängig von der Sprache.
const PATTERNS = {
  time: { de: '{time}', en: '{time}' },
  weekday: { de: 'EEEE', en: 'EEEE' },
  day: { de: 'd', en: 'd' },
  dayMonth: { de: 'd.M.', en: 'MMM d' },
  dayMonthYearShort: { de: 'd.M.yy', en: 'M/d/yy' },
  dayMonthTime: { de: 'd.M. {time}', en: 'MMM d, {time}' },
  dateTime: { de: 'd.M.yyyy {time}', en: 'M/d/yyyy {time}' },
  longDay: { de: 'EEEE, d. MMMM', en: 'EEEE, MMMM d' },
  longDayYear: { de: 'EEEE, d. MMMM yyyy', en: 'EEEE, MMMM d, yyyy' },
  dayMonthLong: { de: 'd. MMMM', en: 'MMMM d' },
  dayMonthLongYear: { de: 'd. MMMM yyyy', en: 'MMMM d, yyyy' },
  mailDate: { de: 'EEE dd.MM.yyyy {time}', en: 'EEE, MMM d, yyyy {time}' },
  mailQuoteDate: { de: 'dd.MM.yyyy {time}', en: 'MMM d, yyyy {time}' },
  // Kopfzeilen im Verlauf: „Dienstag, 24. November 2026 11:03“
  longDateTime: { de: 'EEEE, d. MMMM yyyy {time}', en: 'EEEE, MMMM d, yyyy {time}' },
  // Stundenbeschriftung im Kalender: „08:00“ oder „8 AM“
  hour: { de: '{hour}', en: '{hour}' },
  // Gruppen in der Mailliste: „Oktober“, „2025“
  month: { de: 'LLLL', en: 'LLLL' },
  // Monatsübersicht in der Kalender-Seitenleiste: „Dezember 2026“, Wochentage „M“, „D“ …
  monthYear: { de: 'LLLL yyyy', en: 'LLLL yyyy' },
  weekdayNarrow: { de: 'EEEEE', en: 'EEEEE' },
  year: { de: 'yyyy', en: 'yyyy' }
} satisfies Record<string, { de: string; en: string }>

export type DatePattern = keyof typeof PATTERNS

// Mit 12 Stunden steht auch auf Deutsch AM/PM hinter der Uhrzeit wie in macOS, nicht „nachm.“
const de12: DateLocale = { ...de, localize: { ...de.localize, dayPeriod: enUS.localize.dayPeriod } }

export function fmt(ms: number, pattern: DatePattern): string {
  const locale = getLocale()
  const h12 = uses12Hours(locale)
  const text = PATTERNS[pattern][locale].replace('{time}', h12 ? 'h:mm a' : 'HH:mm').replace('{hour}', h12 ? 'h a' : 'HH:mm')
  return format(new Date(ms), text, { locale: locale === 'en' ? enUS : h12 ? de12 : de })
}

export function listTime(ms: number): string {
  if (!ms) return ''
  const d = new Date(ms)
  if (isToday(d)) return fmt(ms, 'time')
  if (isYesterday(d)) return t('Gestern')
  if (differenceInCalendarDays(new Date(), d) < 7) return fmt(ms, 'weekday')
  if (isSameYear(d, new Date())) return fmt(ms, 'dayMonth')
  return fmt(ms, 'dayMonthYearShort')
}

// Gruppe in der Mailliste wie in Outlook. Die Grenzen fallen von oben nach unten, so bleiben die Gruppen
// in einer absteigend sortierten Liste zusammen. Eine Mail von gestern am Montag zählt zu „Gestern“, nicht
// zu „Letzte Woche“. Die Woche beginnt wie im Kalender am Montag.
export function mailGroup(ms: number, now = Date.now()): { key: string; label: string } {
  // Ohne Datum liefert der Mail-Mapper 0, solche Mails stehen sortiert ganz unten
  if (!ms) return { key: 'none', label: t('Ohne Datum') }
  const today = startOfDay(now)
  const week = startOfWeek(now, { weekStartsOn: 1 })
  const month = startOfMonth(now)
  const steps: [number, string][] = [
    [today.getTime(), t('Heute')],
    [addDays(today, -1).getTime(), t('Gestern')],
    [week.getTime(), t('Diese Woche')],
    [addWeeks(week, -1).getTime(), t('Letzte Woche')],
    [month.getTime(), t('Früher in diesem Monat')],
    [addMonths(month, -1).getTime(), t('Letzter Monat')]
  ]
  for (const [from, label] of steps) if (ms >= from) return { key: label, label }
  const d = new Date(ms)
  if (ms >= startOfYear(now).getTime()) return { key: `m${d.getMonth()}`, label: fmt(ms, 'month') }
  return { key: `y${d.getFullYear()}`, label: fmt(ms, 'year') }
}

export function messageTime(ms: number): string {
  const d = new Date(ms)
  if (isToday(d)) return fmt(ms, 'time')
  if (isYesterday(d)) return t('Gestern {time}', { time: fmt(ms, 'time') })
  if (isSameYear(d, new Date())) return fmt(ms, 'dayMonthTime')
  return fmt(ms, 'dateTime')
}

export function dayLabel(ms: number): string {
  const d = new Date(ms)
  if (isToday(d)) return t('Heute')
  if (isYesterday(d)) return t('Gestern')
  if (isSameYear(d, new Date())) return fmt(ms, 'longDay')
  return fmt(ms, 'longDayYear')
}

export function sameDay(a: number, b: number): boolean {
  return isSameDay(new Date(a), new Date(b))
}

export function clock(ms: number): string {
  return fmt(ms, 'time')
}

export function duration(sec: number): string {
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = Math.floor(sec % 60)
  const pad = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

// Gesprächsdauer im Anrufverlauf, auf Minuten gerundet wie für die Zeiterfassung: „42 Sek.“, „44 Min.“, „1 Std. 4 Min.“
export function callLength(sec: number): string {
  if (sec < 60) return t('{n} Sek.', { n: Math.round(sec) })
  const min = Math.round(sec / 60)
  const h = Math.floor(min / 60)
  if (!h) return t('{n} Min.', { n: min })
  return min % 60 ? t('{h} Std. {m} Min.', { h, m: min % 60 }) : t('{h} Std.', { h })
}

// Kurzer Tag für Listen, die die Uhrzeit getrennt zeigen: „Heute“, „Gestern“, „Montag“, „3.12.“
export function shortDay(ms: number): string {
  return isToday(new Date(ms)) ? t('Heute') : listTime(ms)
}

export function initials(name: string): string {
  const parts = name.replace(/\(.*?\)/g, '').trim().split(/[\s,]+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (name.includes(',') && parts.length >= 2) return (parts[1][0] + parts[0][0]).toUpperCase()
  return ((parts[0][0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase()
}
