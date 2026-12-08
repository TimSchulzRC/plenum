// Erinnerungen an Termine, wie in Outlook. Ohne Electron-Abhängigkeit, damit `pnpm test` die Logik prüfen kann.
//
// Der Hauptprozess holt alle paar Minuten die nächsten Stunden aus den Kalendern der Hauptkonten
// (fetchRange) und gibt sie hier ab (setEvents). Ein Takt fragt alle 15 s, was fällig ist (due). Fällig ist
// eine Erinnerung ab der eingestellten Vorlaufzeit bis zum Beginn. Startet die App fünf Minuten vor einem
// Termin, kommt sie also sofort, wie in Outlook. Zum Beginn kommt eine zweite, wie in Teams, außer jemand hat
// die Besprechung schon vorher gestartet (started). Derselbe Termin in mehreren Konten (Einladung an beide,
// Blocker-Kopie) erinnert nur einmal, über das Konto, dessen Vorlaufzeit zuerst erreicht ist.
import { intlLocale, t, tn, uses12Hours } from '@shared/i18n'
import { meetingLink, normalizeJoinUrl } from '@shared/meeting-links'
import { parseMeetingLink } from './calling/ngc'
import type { CalendarEvent } from '@shared/types'

export const REMINDER_FETCH_INTERVAL = 2 * 60_000
export const REMINDER_TICK = 15_000
// So weit voraus holt der Hauptprozess Termine: längste Vorlaufzeit (1 Stunde) plus Abrufabstand
const AHEAD = 2 * 60 * 60_000
// Erinnerung bei Beginn: Der Takt liegt knapp danach, darum gilt sie noch kurz nach Beginn
const LATE = 2 * 60_000
// So lange vor Beginn zählt ein Besprechungsstart noch zu diesem Termin (Serien teilen Chat und Link)
const EARLY_START = 60 * 60_000

// before: mit der Vorlaufzeit des Kontos, start: zum Beginn
export type ReminderStage = 'before' | 'start'

export interface DueReminder {
  accountId: string
  event: CalendarEvent
  stage: ReminderStage
}

// Woran ein gestarteter Besprechungs-Chat seinen Termin erkennt
export interface MeetingRef {
  threadId: string
  joinUrl?: string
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
function keys(e: CalendarEvent, stage: ReminderStage): string[] {
  const out = [`id:${e.id}|${e.start}`]
  if (e.iCalUId) out.push(`uid:${e.iCalUId.toLowerCase()}|${e.start}`)
  const join = joinLink(e)
  if (join) out.push(`join:${normalizeJoinUrl(join)}|${e.start}`)
  return out.map((k) => `${stage}:${k}`)
}

function copyKey(e: CalendarEvent): string | undefined {
  const subject = e.subject.trim().toLowerCase()
  return subject ? `copy:${subject}|${e.start}|${e.end}` : undefined
}

// Blocker-Kopie wie in mergeCalendars: gleicher Titel und gleiche Zeit in einem anderen Konto, und keine zwei
// verschiedenen Teilnahmelinks (das wären zwei Besprechungen)
function sameCopy(a: Omit<DueReminder, 'stage'>, b: Omit<DueReminder, 'stage'>): boolean {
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
        // Nie nach dem Ende: Die Mitteilung schließt mit dem Termin
        if (now >= event.end) continue
        const at = event.start - m * 60_000
        const started = now >= event.start && now < event.start + LATE
        // Mit Vorlaufzeit 0 gibt es nur die Erinnerung zum Beginn
        if (m > 0 && now >= at && now < event.start) found.push({ accountId, event, stage: 'before', at })
        else if (started) found.push({ accountId, event, stage: 'start', at: event.start })
      }
    }
    found.sort((a, b) => a.at - b.at || a.event.start - b.event.start)
    const out: DueReminder[] = []
    for (const f of found) {
      const k = keys(f.event, f.stage)
      if (k.some((x) => this.done.has(x)) || this.sent.some((s) => s.stage === f.stage && sameCopy(s, f))) continue
      // Ist die Blocker-Kopie zuerst fällig, kommt der Teilnahmelink aus dem Original im anderen Konto
      const source = joinLink(f.event) ? f : this.copyWithLink(f)
      const due = { accountId: source.accountId, event: { ...f.event, id: this.earlierId(f), joinUrl: joinLink(source.event) }, stage: f.stage }
      this.remember(f, due)
      out.push(due)
    }
    return out
  }

  // Jemand hat die Besprechung gestartet: Termin dazu (über Chat oder Teilnahmelink), und die Erinnerung zum
  // Beginn entfällt, die Mitteilung zum Start ersetzt sie. Ohne passenden Termin undefined.
  started(ref: MeetingRef, now: number): DueReminder | undefined {
    const link = ref.joinUrl ? normalizeJoinUrl(ref.joinUrl) : undefined
    const matches: Omit<DueReminder, 'stage'>[] = []
    for (const [accountId, events] of this.events) {
      for (const event of events) {
        if (now >= event.end || event.start - now > EARLY_START) continue
        const join = joinLink(event)
        const thread = event.threadId ?? (join ? parseMeetingLink(join)?.threadId : undefined)
        if (thread === ref.threadId || (link && join && normalizeJoinUrl(join) === link)) matches.push({ accountId, event })
      }
    }
    if (matches.length === 0) return undefined
    // Der nächste Termin der Serie, und dort das Original mit Link vor der Kopie
    matches.sort((a, b) => a.event.start - b.event.start || Number(!joinLink(a.event)) - Number(!joinLink(b.event)))
    const first = { ...matches[0], stage: 'start' as const }
    this.remember(first, first)
    // Blocker-Kopien in anderen Konten
    for (const [accountId, events] of this.events) {
      for (const event of events) if (sameCopy(first, { accountId, event })) this.remember({ accountId, event, stage: 'start' }, first)
    }
    return { ...first, event: { ...first.event, id: this.earlierId(first) } }
  }

  // ID, unter der dieser Termin schon erinnert hat (die Kopie in einem anderen Konto hat eine andere). Damit
  // ersetzt die Mitteilung zum Beginn die von vorher.
  private earlierId(f: DueReminder): string {
    const k = new Set(keys(f.event, 'before'))
    const prev = this.sent.find((s) => s.stage === 'before' && (keys(s.event, 'before').some((x) => k.has(x)) || sameCopy(s, f)))
    return prev?.event.id ?? f.event.id
  }

  private remember(f: DueReminder, due: DueReminder): void {
    // Eine Bei-Beginn-Erinnerung gilt bis kurz nach Beginn, auch wenn der Termin schon vorbei ist
    const until = Math.max(f.event.end, f.event.start + LATE)
    for (const x of [...keys(f.event, f.stage), ...keys(due.event, due.stage)]) this.done.set(x, until)
    this.sent.push({ ...due, until })
  }

  private copyWithLink(r: DueReminder): DueReminder {
    for (const [accountId, events] of this.events) {
      for (const event of events) {
        const other = { accountId, event, stage: r.stage }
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

// Text der Mitteilung: wann es losgeht, Uhrzeit und Ort
export function reminderBody(e: CalendarEvent, now: number): string {
  const mins = Math.round((e.start - now) / 60_000)
  const when =
    mins <= 0
      ? t('Beginnt jetzt')
      : mins >= 60 && mins % 60 === 0
        ? tn(mins / 60, 'In {n} Stunde', 'In {n} Stunden')
        : tn(mins, 'In {n} Minute', 'In {n} Minuten')
  return [`${when} · ${time(e.start)} – ${time(e.end)}`, place(e)].filter(Boolean).join('\n')
}

// Ort für die Mitteilung. Ein Ort, der nur aus einem Link besteht, fällt weg.
function place(e: CalendarEvent): string | undefined {
  const location = e.location?.trim()
  return location && !/^https?:\/\/\S+$/.test(location) ? location : undefined
}

// Text der Mitteilung, wenn jemand die Besprechung gestartet hat: wer, und mit Termin dessen Uhrzeit und Ort
export function startedBody(name: string | undefined, e: CalendarEvent | undefined): string {
  const who = name ? t('{name} hat die Besprechung gestartet', { name }) : t('Die Besprechung hat begonnen')
  if (!e) return who
  return [`${who} · ${time(e.start)} – ${time(e.end)}`, place(e)].filter(Boolean).join('\n')
}
