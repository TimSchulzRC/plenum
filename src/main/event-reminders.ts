// Erinnerungen an Termine, wie in Outlook. Ohne Electron-Abhängigkeit, damit `pnpm test` die Logik prüfen kann.
//
// Der Hauptprozess holt alle paar Minuten die nächsten Stunden aus den Kalendern der Hauptkonten
// (fetchRange) und gibt sie hier ab (setEvents). Ein Takt fragt alle 15 s, was fällig ist (due). Fällig ist
// eine Erinnerung ab der eingestellten Vorlaufzeit bis zum Beginn. Startet die App fünf Minuten vor einem
// Termin, kommt sie also sofort, wie in Outlook. Derselbe Termin in mehreren Konten (Einladung an beide,
// Blocker-Kopie) erinnert nur einmal, über das Konto, dessen Vorlaufzeit zuerst erreicht ist.
import { intlLocale, t, tn, uses12Hours } from '@shared/i18n'
import { meetingLink, normalizeJoinUrl } from '@shared/meeting-links'
import type { CalendarEvent } from '@shared/types'

export const REMINDER_FETCH_INTERVAL = 2 * 60_000
export const REMINDER_TICK = 15_000
// So weit voraus holt der Hauptprozess Termine: längste Vorlaufzeit (1 Stunde) plus Abrufabstand
const AHEAD = 2 * 60 * 60_000
// Erinnerung bei Beginn: Der Takt liegt knapp danach, darum gilt sie noch kurz nach Beginn
const LATE = 2 * 60_000

export interface DueReminder {
  accountId: string
  event: CalendarEvent
}

export function fetchRange(now: number): { start: number; end: number } {
  return { start: now, end: now + AHEAD }
}

// Abgesagte und abgelehnte Termine erinnern nicht, ganztägige auch nicht (Outlook: 18 Stunden vorher, das
// wäre hier mitten in der Nacht)
export function remindable(e: CalendarEvent): boolean {
  if (e.isAllDay || e.isCancelled) return false
  return !/declin/i.test(String(e.myResponse ?? ''))
}

// Gleicher Termin in mehreren Kalendern, wie mergeCalendars in der Oberfläche: iCal-UID, Teilnahmelink oder
// (Blocker-Kopie) Titel, jeweils mit Beginn. Verschiebt jemand den Termin, erinnert er neu.
function keys(e: CalendarEvent): string[] {
  const out = [`id:${e.id}|${e.start}`]
  if (e.iCalUId) out.push(`uid:${e.iCalUId.toLowerCase()}|${e.start}`)
  const join = joinLink(e)
  if (join) out.push(`join:${normalizeJoinUrl(join)}|${e.start}`)
  return out
}

function copyKey(e: CalendarEvent): string | undefined {
  const subject = e.subject.trim().toLowerCase()
  return subject ? `copy:${subject}|${e.start}|${e.end}` : undefined
}

// Blocker-Kopie wie in mergeCalendars: gleicher Titel und gleiche Zeit in einem anderen Konto, und keine zwei
// verschiedenen Teilnahmelinks (das wären zwei Besprechungen)
function sameCopy(a: DueReminder, b: DueReminder): boolean {
  const key = copyKey(a.event)
  if (!key || a.accountId === b.accountId || key !== copyKey(b.event)) return false
  const ja = joinLink(a.event)
  const jb = joinLink(b.event)
  return !ja || !jb || normalizeJoinUrl(ja) === normalizeJoinUrl(jb)
}

export class EventReminders {
  private events = new Map<string, CalendarEvent[]>()
  // Schon erinnert (Schlüssel → wie lange der Eintrag gilt), damit nichts doppelt kommt
  private done = new Map<string, number>()
  // Schon erinnerte Termine für den Vergleich mit Blocker-Kopien
  private sent: (DueReminder & { until: number })[] = []

  // Ergebnis eines Abrufs. Fehlgeschlagene Abrufe ändern nichts, dann gilt der letzte Stand weiter.
  setEvents(accountId: string, events: CalendarEvent[]): void {
    this.events.set(accountId, events.filter(remindable))
  }

  drop(accountId: string): void {
    this.events.delete(accountId)
  }

  // Fällige Erinnerungen, früheste zuerst. minutes: Vorlaufzeit des Kontos, false für aus.
  // Was zurückkommt, gilt als erinnert.
  due(now: number, minutes: (accountId: string) => number | false): DueReminder[] {
    for (const [k, until] of this.done) if (until < now) this.done.delete(k)
    this.sent = this.sent.filter((s) => s.until >= now)
    const found: (DueReminder & { at: number })[] = []
    for (const [accountId, events] of this.events) {
      const m = minutes(accountId)
      if (m === false) continue
      for (const event of events) {
        const at = event.start - m * 60_000
        // Nie nach dem Ende: Die Mitteilung schließt mit dem Termin
        if (now >= at && now < Math.max(event.start, at + LATE) && now < event.end) found.push({ accountId, event, at })
      }
    }
    found.sort((a, b) => a.at - b.at || a.event.start - b.event.start)
    const out: DueReminder[] = []
    for (const f of found) {
      const k = keys(f.event)
      if (k.some((x) => this.done.has(x)) || this.sent.some((s) => sameCopy(s, f))) continue
      // Eine Bei-Beginn-Erinnerung gilt bis kurz nach Beginn, auch wenn der Termin schon vorbei ist
      const until = Math.max(f.event.end, f.event.start + LATE)
      for (const x of k) this.done.set(x, until)
      // Ist die Blocker-Kopie zuerst fällig, kommt der Teilnahmelink aus dem Original im anderen Konto
      const source = joinLink(f.event) ? f : this.copyWithLink(f)
      const due = { accountId: source.accountId, event: { ...f.event, joinUrl: joinLink(source.event) } }
      for (const x of keys(due.event)) this.done.set(x, until)
      this.sent.push({ ...due, until })
      out.push(due)
    }
    return out
  }

  private copyWithLink(r: DueReminder): DueReminder {
    for (const [accountId, events] of this.events) {
      for (const event of events) {
        const other = { accountId, event }
        if (joinLink(event) && sameCopy(r, other)) return other
      }
    }
    return r
  }
}

// Link zum Teilnehmen: Teams-Besprechung oder ein Link im Ort (Zoom, Meet, Webex …)
export function joinLink(e: CalendarEvent): string | undefined {
  return e.joinUrl || meetingLink(e.location)
}

function time(ms: number): string {
  const h12 = uses12Hours()
  return new Date(ms).toLocaleTimeString(intlLocale(), { hour: h12 ? 'numeric' : '2-digit', minute: '2-digit', hour12: h12 })
}

// Text der Mitteilung: wann es losgeht, Uhrzeit und Ort. Ein Ort, der nur aus einem Link besteht, fällt weg.
export function reminderBody(e: CalendarEvent, now: number): string {
  const mins = Math.round((e.start - now) / 60_000)
  const when =
    mins <= 0
      ? t('Beginnt jetzt')
      : mins >= 60 && mins % 60 === 0
        ? tn(mins / 60, 'In {n} Stunde', 'In {n} Stunden')
        : tn(mins, 'In {n} Minute', 'In {n} Minuten')
  const location = e.location?.trim()
  const place = location && !/^https?:\/\/\S+$/.test(location) ? location : undefined
  return [`${when} · ${time(e.start)} – ${time(e.end)}`, place].filter(Boolean).join('\n')
}
