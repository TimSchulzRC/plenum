// Zeiten und Daten für Listen und Kopfzeilen, in der Sprache und dem Uhrzeitformat des iPhones.
// Reine Funktionen ohne React Native, getestet in test/mobile-format.test.ts.
import { intlLocale, t, uses12Hours } from '@shared/i18n'

const DAY = 86_400_000

export function startOfDay(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

// Über Zeitumstellungen hinweg: Kalendertage, nicht 24 Stunden
export function addDays(ms: number, days: number): number {
  const d = new Date(ms)
  d.setDate(d.getDate() + days)
  return d.getTime()
}

// Lokaler Tag als Schlüssel, z. B. 2026-12-15
export function dayKey(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function daysBetween(a: number, b: number): number {
  return Math.round((startOfDay(b) - startOfDay(a)) / DAY)
}

// 24 Stunden wie auf dem iPhone mit führender Null (09:05), 12 Stunden ohne (9:05 AM)
export function clock(ms: number): string {
  const h12 = uses12Hours()
  return new Intl.DateTimeFormat(intlLocale(), { hour: h12 ? 'numeric' : '2-digit', minute: '2-digit', hour12: h12 }).format(ms)
}

export function weekday(ms: number, style: 'long' | 'short' = 'long'): string {
  return new Intl.DateTimeFormat(intlLocale(), { weekday: style }).format(ms)
}

export function shortDate(ms: number, now = Date.now()): string {
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear()
  return new Intl.DateTimeFormat(intlLocale(), sameYear ? { day: 'numeric', month: 'numeric' } : { day: 'numeric', month: 'numeric', year: '2-digit' }).format(ms)
}

export function longDate(ms: number, now = Date.now()): string {
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear()
  return new Intl.DateTimeFormat(intlLocale(), sameYear ? { weekday: 'long', day: 'numeric', month: 'long' } : { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(ms)
}

export function monthTitle(ms: number): string {
  return new Intl.DateTimeFormat(intlLocale(), { month: 'long', year: 'numeric' }).format(ms)
}

// Kopf eines Tages in der Terminliste: „Heute“, „Morgen“, sonst Wochentag und Datum
export function dayTitle(ms: number, now = Date.now()): string {
  const diff = daysBetween(now, ms)
  if (diff === 0) return t('Heute')
  if (diff === 1) return t('Morgen')
  if (diff === -1) return t('Gestern')
  return longDate(ms, now)
}

// Zeit rechts in einer Chat- oder Mailzeile wie in Nachrichten und Mail auf dem iPhone
export function listTime(ms: number, now = Date.now()): string {
  const diff = daysBetween(ms, now)
  if (diff <= 0) return clock(ms)
  if (diff === 1) return t('Gestern')
  if (diff < 7) return weekday(ms)
  return shortDate(ms, now)
}

// Uhrzeit eines Termins: „09:00 – 10:30“, mehrtägige mit Datum
export function eventTimeRange(start: number, end: number, allDay: boolean, now = Date.now()): string {
  if (allDay) {
    const days = daysBetween(start, end)
    return days <= 1 ? t('Ganztägig') : `${shortDate(start, now)} – ${shortDate(addDays(end, -1), now)}`
  }
  if (daysBetween(start, end) === 0) return `${clock(start)} – ${clock(end)}`
  return `${shortDate(start, now)} ${clock(start)} – ${shortDate(end, now)} ${clock(end)}`
}

// Dauer eines Anrufs: „4 Min.“, „1 Std. 5 Min.“, unter einer Minute in Sekunden
export function callDuration(sec: number): string {
  if (sec < 60) return t('{n} Sek.', { n: Math.max(0, Math.round(sec)) })
  const min = Math.round(sec / 60)
  if (min < 60) return t('{n} Min.', { n: min })
  const h = Math.floor(min / 60)
  const rest = min % 60
  return rest ? t('{h} Std. {m} Min.', { h, m: rest }) : t('{h} Std.', { h })
}

// „vor 3 Min.“ für den Stand zwischengespeicherter Daten
export function ago(ms: number, now = Date.now()): string {
  const min = Math.floor((now - ms) / 60_000)
  if (min < 1) return t('gerade eben')
  if (min < 60) return t('vor {n} Min.', { n: min })
  if (daysBetween(ms, now) === 0) return clock(ms)
  return `${shortDate(ms, now)} ${clock(ms)}`
}

export function initials(name: string): string {
  // Mailadresse: nur der Teil vor dem @ (erika.muster@… → EM)
  const words = name
    .replace(/@\S*$/, '')
    .replace(/\(.*?\)|\[.*?\]/g, '')
    .split(/[\s,@.]+/)
    .filter((w) => /\p{L}/u.test(w))
  if (!words.length) return '?'
  const first = Array.from(words[0])[0] ?? ''
  const last = words.length > 1 ? (Array.from(words[words.length - 1])[0] ?? '') : ''
  return (first + last).toUpperCase()
}
