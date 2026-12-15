import { t } from '@shared/i18n'
import type { CalendarInfo } from '@shared/types'
import { normalizeJoinUrl } from '@shared/meeting-links'
import { meetingSubject } from '@shared/attendees'

export { meetingLink, normalizeJoinUrl, splitLinks } from '@shared/meeting-links'

// Ganztägige Termine haben kein Zeitpunkt-Datum, sondern Kalendertage. Graph und Outlook liefern sie
// mit outlook.timezone="UTC" als Mitternacht UTC. In Berlin wäre das 01:00 bis 01:00 am Folgetag,
// der Termin stünde dann an zwei Tagen. Liegt der Wert genau auf Mitternacht UTC, zählt deshalb das
// UTC-Datum, sonst das lokale.
function calendarDay(ms: number): number {
  const d = new Date(ms)
  if (d.getUTCHours() === 0 && d.getUTCMinutes() === 0) return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime()
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

export function allDayOn(ev: { start: number; end: number }, day: Date): boolean {
  const d = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()
  const first = calendarDay(ev.start)
  // Ende ist exklusiv (Mitternacht des Folgetags). Ein Termin ohne Dauer belegt trotzdem seinen Tag.
  const end = Math.max(calendarDay(ev.end), first + 1)
  return first <= d && d < end
}

// Stunden seit Mitternacht nach der Uhr an der Wand. An Tagen mit Zeitumstellung hat der Tag 23 oder
// 25 Stunden, das Raster aber immer 24 Zeilen. Gerechnet in Millisekunden seit Mitternacht stünden
// Termine nach der Umstellung eine Stunde daneben.
export function wallHours(ms: number): number {
  const d = new Date(ms)
  return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600
}

// Lage eines Termins in der Tagesspalte in Pixeln. Höhe genau nach Dauer, mindestens eine
// Viertelstunde, damit man kurze Termine noch trifft, danach minus EVENT_GAP. Unten endet er spätestens um Mitternacht,
// ein kurzer Termin kurz davor rückt dafür nach oben.
export const EVENT_GAP = 1
export const MIN_EVENT_MS = 15 * 60_000
export function eventBox(ev: { start: number; end: number }, day: Date, hourPx: number): { top: number; height: number } {
  const nextDay = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime()
  const min = (MIN_EVENT_MS / 3600_000) * hourPx
  const top = Math.min(wallHours(ev.start) * hourPx, 24 * hourPx - min)
  const bottom = ev.end >= nextDay ? 24 * hourPx : wallHours(ev.end) * hourPx
  const height = Math.max(bottom - top, min) - EVENT_GAP
  return { top, height }
}

// Zeitraum, den der Termin im Raster belegt, wie eventBox ihn zeichnet: mindestens eine Viertelstunde,
// kurz vor Mitternacht etwas früher. Danach richtet sich, welche Termine nebeneinander stehen müssen.
export function shownSpan(ev: { start: number; end: number }, day: Date): { start: number; end: number } {
  const lastStart = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 24).getTime() - MIN_EVENT_MS
  const start = Math.min(ev.start, lastStart)
  return { start, end: Math.max(ev.end, start + MIN_EVENT_MS) }
}

// ---------- Ein Kalender für alle Konten ----------

// Minimale Form eines Termins, damit die Tests ohne die App-Typen auskommen.
export interface MergeableEvent {
  id: string
  start: number
  end: number
  subject?: string
  isAllDay?: boolean
  iCalUId?: string
  joinUrl?: string
  isCancelled?: boolean
}

export interface EventSource<E> {
  accountId: string
  event: E
}

// Ein Termin im gemeinsamen Kalender. Bist du mit mehreren Konten eingeladen (z. B. Firmen- und
// Kundenkonto), steht derselbe Termin in jedem dieser Kalender. Er erscheint dann nur einmal, mit
// allen Konten in sources, in der Reihenfolge der Konten.
export interface MergedEvent<E> {
  key: string
  event: E
  sources: EventSource<E>[]
}

// Gleicher Termin in zwei Kalendern: gleiche iCal-UID (alle Eingeladenen sehen dieselbe) oder, wenn
// eine Quelle keine liefert, gleicher Teilnahmelink. Beginn und Ende gehören dazu, weil Serientermine
// je nach Quelle für alle Vorkommen dieselbe UID und denselben Link haben.
function matchKeys(e: MergeableEvent): string[] {
  const keys: string[] = []
  const when = `${e.start}|${e.end}`
  if (e.iCalUId) keys.push(`uid:${e.iCalUId.toLowerCase()}|${when}`)
  if (e.joinUrl) keys.push(`join:${normalizeJoinUrl(e.joinUrl)}|${when}`)
  return keys
}

// Blocker: Kopie eines Termins in einem weiteren Konto (siehe planEvents). Sie hat eine eigene UID und
// keinen Teilnahmelink, gleicht dem Termin aber in Titel und Zeit. Zwei Termine mit verschiedenen
// Teilnahmelinks bleiben getrennt, das sind zwei Besprechungen.
function copyKey(e: MergeableEvent): string | undefined {
  const subject = e.subject?.trim().toLowerCase()
  return subject ? `copy:${subject}|${e.start}|${e.end}|${e.isAllDay ? 1 : 0}` : undefined
}

function sameMeeting(m: MergedEvent<MergeableEvent>, e: MergeableEvent): boolean {
  if (!e.joinUrl) return true
  const link = normalizeJoinUrl(e.joinUrl)
  return m.sources.every((s) => !s.event.joinUrl || normalizeJoinUrl(s.event.joinUrl) === link)
}

export function mergeCalendars<E extends MergeableEvent>(lists: { accountId: string; events: E[] }[]): MergedEvent<E>[] {
  const merged: MergedEvent<E>[] = []
  const byKey = new Map<string, MergedEvent<E>>()
  const byCopy = new Map<string, MergedEvent<E>[]>()
  for (const { accountId, events } of lists) {
    for (const event of events) {
      const keys = matchKeys(event)
      const copy = copyKey(event)
      const free = (m: MergedEvent<E> | undefined): m is MergedEvent<E> => !!m && !m.sources.some((s) => s.accountId === accountId)
      const hit = keys.map((k) => byKey.get(k)).find(free) ?? (copy ? byCopy.get(copy)?.find((m) => free(m) && sameMeeting(m, event)) : undefined)
      if (hit) {
        hit.sources.push({ accountId, event })
        // Abgesagt ist der Termin erst, wenn er es in allen Kalendern ist
        if (hit.event.isCancelled && !event.isCancelled) hit.event = event
        for (const k of keys) if (!byKey.has(k)) byKey.set(k, hit)
        continue
      }
      const m: MergedEvent<E> = { key: `${accountId}|${event.id}`, event, sources: [{ accountId, event }] }
      merged.push(m)
      for (const k of keys) if (!byKey.has(k)) byKey.set(k, m)
      if (copy) byCopy.set(copy, [...(byCopy.get(copy) ?? []), m])
    }
  }
  return merged.sort((a, b) => a.event.start - b.event.start || b.event.end - a.event.end)
}

// Farbe je Konto, nach der Reihenfolge der Konten. Das erste Konto hat die Markenfarbe. Töne aus der
// Fluent-Palette, lesbar hell und dunkel.
export const ACCOUNT_COLORS = ['#5b5fc7', '#038387', '#ca5010', '#c239b3', '#0078d4', '#498205', '#8764b8', '#d13438']

export function accountColor(accountIds: string[], accountId: string): string {
  const i = accountIds.indexOf(accountId)
  return ACCOUNT_COLORS[(i < 0 ? 0 : i) % ACCOUNT_COLORS.length]
}

// Auswahl der Kalender in der Seitenleiste: Schlüssel Konto|Kalender, gespeichert wird nur, was man
// selbst umgeschaltet hat
export type CalendarChoice = Record<string, boolean>
export const calendarKey = (accountId: string, calendarId: string): string => `${accountId}|${calendarId}`

// Ohne eigene Wahl zeigt Microsoft den Hauptkalender, iCloud alle. Konten in hiddenAccounts (alte
// Kontoschalter) starten ohne Kalender.
export function calendarShown(
  choice: CalendarChoice,
  hiddenAccounts: string[],
  account: { id: string; kind?: string },
  calendar: { id: string; isDefault?: boolean; hidden?: boolean }
): boolean {
  const own = choice[calendarKey(account.id, calendar.id)]
  if (own !== undefined) return own
  if (hiddenAccounts.includes(account.id) || calendar.hidden) return false
  // iCloud und Google: alle Kalender, die der Dienst selbst zeigt. Microsoft: der Hauptkalender.
  return !!account.kind || !!calendar.isDefault
}

// Tage der Monatsübersicht: volle Wochen ab Montag, immer sechs Zeilen, damit die Höhe gleich bleibt
export function monthGrid(month: Date): Date[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1)
  const start = new Date(first)
  start.setDate(1 - ((first.getDay() + 6) % 7))
  return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i))
}

const isAddress = (s: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)

// Teilnehmerfeld im Dialog „Neuer Termin“: Adressen getrennt durch Komma, Semikolon oder Leerzeichen.
// Kopierte Einträge wie „Name <name@firma.de>“ zählen mit ihrer Adresse.
export function parseAttendees(text: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = []
  const invalid: string[] = []
  // „Name <adresse>“ zuerst auf die Adresse kürzen, dann trennen
  const parts = text.replace(/[^,;<>]*<([^>]*)>/g, ' $1 ').split(/[,;\s]+/)
  for (const addr of parts) {
    if (!addr) continue
    if (isAddress(addr)) {
      if (!valid.some((v) => v.toLowerCase() === addr.toLowerCase())) valid.push(addr)
    } else invalid.push(addr)
  }
  return { valid, invalid }
}

// Text im Teilnehmerfeld in fertige Adressen und den Rest teilen. Fertig ist eine Adresse mit Trenner
// dahinter oder in „Name <adresse>“, mit final auch die letzte (Enter, Tab, Feld verlassen). Ohne fertige
// Adresse bleibt der Text unverändert, damit „Max Mu“ weiter suchbar bleibt.
export function takeAddresses(text: string, final = false): { addresses: string[]; rest: string } {
  const flat = text.replace(/[^,;<>]*<([^>]*)>/g, ' $1, ')
  const tokens = flat.split(/[,;\s]+/)
  const open = !final && !/[,;\s]$/.test(flat)
  const addresses: string[] = []
  const rest: string[] = []
  tokens.forEach((tok, i) => {
    if (!tok) return
    const done = !open || i < tokens.length - 1
    if (done && isAddress(tok)) {
      if (!addresses.some((a) => a.toLowerCase() === tok.toLowerCase())) addresses.push(tok)
    } else rest.push(tok)
  })
  if (!addresses.length) return { addresses, rest: text }
  return { addresses, rest: rest.join(' ') }
}

// Besprechungschat zu einem Termin: zuerst im bevorzugten Konto, dann in den anderen eingeladenen.
// Kennt keines den Chat, suchen deren Gastmandanten mit. Lädt ein fremder Mandant dich als Gast ein,
// steht die Einladung im Kalender deines Kontos, den Chat gibt es aber womöglich nur im Gastmandanten.
export function findMeetingChat(
  sources: { accountId: string; event: { threadId?: string; joinUrl?: string } }[],
  preferred: string,
  guestsOf: (accountId: string) => string[],
  chatsOf: (accountId: string) => { id: string; meeting?: { joinUrl?: string } }[] | undefined
): { accountId: string; chatId: string } | undefined {
  const ordered = [...sources.filter((s) => s.accountId === preferred), ...sources.filter((s) => s.accountId !== preferred)]
  // Gastmandanten prüfen gegen alle Kopien, denn Link oder Thread-ID trägt womöglich nur eine davon
  const guests = ordered.flatMap((s) => guestsOf(s.accountId).flatMap((accountId) => ordered.map((o) => ({ accountId, event: o.event }))))
  const candidates = [...ordered, ...guests]
  for (const { accountId, event } of candidates) {
    const link = event.joinUrl && normalizeJoinUrl(event.joinUrl)
    const chat = chatsOf(accountId)?.find((c) => (event.threadId && c.id === event.threadId) || (link && c.meeting?.joinUrl && normalizeJoinUrl(c.meeting.joinUrl) === link))
    if (chat) return { accountId, chatId: chat.id }
  }
  return undefined
}

// Konten, die an einer Besprechung teilnehmen können: die mit eigenem Link und die mit derselben UID
// (dieselbe Einladung, nur ohne Link geliefert). Ein Blocker hat weder das eine noch das andere, das
// Konto ist nicht eingeladen. Hat keine Quelle einen Link, bleiben alle.
export function joinSources<S extends { event: { joinUrl?: string; iCalUId?: string } }>(sources: S[]): S[] {
  const uids = new Set(sources.flatMap((s) => (s.event.joinUrl && s.event.iCalUId ? [s.event.iCalUId.toLowerCase()] : [])))
  const list = sources.filter((s) => s.event.joinUrl || (s.event.iCalUId && uids.has(s.event.iCalUId.toLowerCase())))
  return list.length ? list : sources
}

// Dieselbe Besprechung, nicht nur gleicher Titel und gleiche Zeit: gleiche iCal-UID, nur ohne UID auf
// einer Seite der gleiche Teilnahmelink (einen Link können zwei Termine teilen, eine UID nicht)
export function sameMeetingId(a: { iCalUId?: string; joinUrl?: string }, b: { iCalUId?: string; joinUrl?: string }): boolean {
  if (a.iCalUId && b.iCalUId) return a.iCalUId.toLowerCase() === b.iCalUId.toLowerCase()
  return !!a.joinUrl && !!b.joinUrl && normalizeJoinUrl(a.joinUrl) === normalizeJoinUrl(b.joinUrl)
}

// Was das Löschen bei anderen auslöst. Organisiert man den Termin und hat Eingeladene, schickt Exchange
// ihnen eine Absage. Als Eingeladener verschwindet er nur aus dem eigenen Kalender, der Organisator
// erfährt nichts. organizer undefined: unbekannt, attendees undefined: Liste noch nicht geladen.
export type DeleteNote = 'cancel' | 'maybe-cancel' | 'silent' | undefined

export function deleteNote(copies: { organizer?: boolean; attendees?: number; cancelled?: boolean }[]): DeleteNote {
  const live = copies.filter((c) => !c.cancelled)
  if (live.some((c) => c.organizer === true && (c.attendees ?? 0) > 0)) return 'cancel'
  if (live.some((c) => c.organizer !== false && (c.attendees === undefined || (c.organizer === undefined && c.attendees > 0)))) return 'maybe-cancel'
  if (live.some((c) => c.organizer === false)) return 'silent'
  return undefined
}

// Termin im Kalender zu einem Hinweis aus dem Aktivitäts-Feed, der nur Betreff und Zeitraum kennt:
// gleicher Betreff und gleicher Beginn (und Ende, falls bekannt) auf die Minute, und nur ein solcher. Sonst
// ginge eine Antwort womöglich an einen anderen Termin im selben Zeitraum.
export function findMeetingEvent<E extends { subject: string; start: number; end: number }>(events: E[], m: { subject: string; start: number; end?: number }): E | undefined {
  const subject = meetingSubject(m.subject).toLowerCase()
  const hits = events.filter((e) => Math.abs(e.start - m.start) < 60_000 && (m.end === undefined || Math.abs(e.end - m.end) < 60_000) && meetingSubject(e.subject).toLowerCase() === subject)
  return hits.length === 1 ? hits[0] : undefined
}

// Electron setzt „Error invoking remote method 'api': Error: “ vor jede Meldung aus dem Hauptprozess
export function ipcErrorText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
}

// Datum ("2026-11-26") und Uhrzeit ("14:30") aus Formularfeldern als Ortszeit. days zählt Kalendertage
// weiter, nicht 24 Stunden, sonst endet ein ganztägiger Termin am Tag der Zeitumstellung am selben Datum.
export function localTime(date: string, time = '00:00', days = 0): number {
  const [y, m, d] = date.split('-').map(Number)
  const [h, min] = time.split(':').map(Number)
  return new Date(y, (m || 1) - 1, (d || 1) + days, h || 0, min || 0).getTime()
}

// Gezogener Zeitraum in einer Tagesspalte, Angaben in Stunden ab Mitternacht (wie wallHours). Beginn und
// Ende rasten auf step Minuten ein, der Zeitraum umfasst mindestens einen Schritt. Gerechnet wird nach
// der Uhr an der Wand, damit das Ergebnis am Tag der Zeitumstellung zur Zeile passt.
export function dragRange(day: Date, fromHours: number, toHours: number, step = 15): { start: number; end: number } {
  const slots = (24 * 60) / step
  const slot = (h: number) => Math.max(0, Math.min(slots - 1, Math.floor((h * 60) / step)))
  const a = slot(Math.min(fromHours, toHours))
  const b = slot(Math.max(fromHours, toHours)) + 1
  const at = (n: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, n * step).getTime()
  return { start: at(a), end: at(b) }
}

// ---------- Ein Termin für mehrere Konten ----------

// Weitere Konten bekommen den Termin als Blocker (eigene Kopie ohne Teilnehmer, ohne Besprechung) oder
// werden vom ersten Konto eingeladen wie andere Teilnehmer auch.
export type OtherAccountsMode = 'block' | 'invite'

// Das erste Konto legt den Termin an, verschickt die Einladungen und erstellt die Teams-Besprechung.
// Fehlt einem Konto die Adresse, kann es nicht eingeladen werden: Fehler statt stiller Lücke.
export function planEvents<E extends { attendees: string[]; teamsMeeting: boolean }>(
  ev: E,
  accountIds: string[],
  mode: OtherAccountsMode,
  addressOf: (accountId: string) => string | undefined
): { accountId: string; event: E }[] {
  const [first, ...others] = accountIds
  if (!first) return []
  if (mode === 'invite') {
    const invite = others.map((id) => {
      const address = addressOf(id)
      if (!address) throw new Error(t('Für ein Konto ist keine Adresse bekannt, es kann nicht eingeladen werden'))
      return address
    })
    const attendees = [...ev.attendees]
    for (const a of invite) if (!attendees.some((x) => x.toLowerCase() === a.toLowerCase())) attendees.push(a)
    return [{ accountId: first, event: { ...ev, attendees } }]
  }
  return [{ accountId: first, event: ev }, ...others.map((accountId) => ({ accountId, event: { ...ev, attendees: [], teamsMeeting: false } }))]
}

// Kalender eines Kontos, in die neue Termine dürfen. Solange die Liste fehlt, hat ein Microsoft-Konto
// seinen Hauptkalender (geladen über Teams), ein iCloud- oder Google-Konto noch keinen.
export function writableCalendars(a: { kind?: string } | undefined, list: CalendarInfo[] | undefined): CalendarInfo[] {
  if (!a) return []
  const own = (list ?? []).filter((c) => !c.readOnly)
  if (list || a.kind) return own
  return [{ id: 'default', name: t('Kalender'), isDefault: true }]
}

// Vorgabe: der Standardkalender des Dienstes, sonst der erste beschreibbare
export function defaultCalendar(cals: CalendarInfo[]): CalendarInfo | undefined {
  return cals.find((c) => c.isDefault) ?? cals[0]
}
