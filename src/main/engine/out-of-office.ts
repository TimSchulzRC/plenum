// Automatische Antworten (Abwesenheit) über Graph oder Outlook REST: Antwort lesen, Anfrage bauen.
// Der Graph-Token der Teams-Web-App darf MailboxSettings.ReadWrite. Teams liest den Zustand aus Exchange
// und zeigt dann den lila Status „Nicht im Büro“.
import type { OutOfOffice, OutOfOfficeAudience, OutOfOfficeStatus } from '@shared/types'
import type { MailApi } from './mail'
import { replyText } from '@shared/out-of-office'

const STATUS: OutOfOfficeStatus[] = ['disabled', 'alwaysEnabled', 'scheduled']
const AUDIENCE: OutOfOfficeAudience[] = ['none', 'contactsOnly', 'all']

// Graph schreibt die Werte klein (scheduled), Outlook groß (Scheduled)
function pick<T extends string>(v: unknown, list: T[], fallback: T): T {
  const s = String(v ?? '').toLowerCase()
  return list.find((x) => x.toLowerCase() === s) ?? fallback
}

// Häufige Windows-Zonen, falls Exchange nicht in UTC antwortet
const WINDOWS_ZONES: Record<string, string> = {
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Central European Standard Time': 'Europe/Warsaw',
  'Romance Standard Time': 'Europe/Paris',
  'GMT Standard Time': 'Europe/London',
  'Eastern Standard Time': 'America/New_York',
  'Central Standard Time': 'America/Chicago',
  'Pacific Standard Time': 'America/Los_Angeles'
}

function zoneOffset(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric'
  }).formatToParts(new Date(ms))
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(ms / 1000) * 1000
}

// { dateTime: '2026-12-09T14:00:00.0000000', timeZone: 'UTC' } → Zeitpunkt
export function parseDateTimeTimeZone(v: unknown): number | undefined {
  const o = v as { dateTime?: unknown; timeZone?: unknown } | undefined
  const m = String(o?.dateTime ?? '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/)
  if (!m) return undefined
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number)
  const wall = Date.UTC(y, mo - 1, d, h, mi, s)
  const tz = String(o?.timeZone ?? '').trim()
  if (!tz || /^(utc|etc\/utc|gmt|coordinated universal time|tzone:\/\/microsoft\/utc)$/i.test(tz)) return wall
  try {
    const zone = WINDOWS_ZONES[tz] ?? tz
    const first = wall - zoneOffset(wall, zone)
    return wall - zoneOffset(first, zone)
  } catch {
    // Unbekannte Zone: Ortszeit, meist dieselbe wie im Postfach
    return new Date(y, mo - 1, d, h, mi, s).getTime()
  }
}

function utcWall(ms: number): { dateTime: string; timeZone: string } {
  return { dateTime: new Date(ms).toISOString().replace(/\.\d{3}Z$/, ''), timeZone: 'UTC' }
}

// Antwort von GET …/automaticRepliesSetting (Outlook schon camelCase, siehe camelize)
export function parseAutomaticReplies(raw: unknown): OutOfOffice {
  const r = (raw ?? {}) as Record<string, unknown>
  const status = pick(r.status, STATUS, 'disabled')
  return {
    status,
    start: parseDateTimeTimeZone(r.scheduledStartDateTime),
    end: parseDateTimeTimeZone(r.scheduledEndDateTime),
    internalMessage: typeof r.internalReplyMessage === 'string' ? r.internalReplyMessage : '',
    externalMessage: typeof r.externalReplyMessage === 'string' ? r.externalReplyMessage : '',
    externalAudience: pick(r.externalAudience, AUDIENCE, 'none')
  }
}

// PATCH …/mailboxSettings. Für Outlook macht mailRequest die Schlüssel groß, die Werte hier.
export function automaticRepliesBody(o: OutOfOffice, api: MailApi): Record<string, unknown> {
  const value = (v: string) => (api === 'outlook' ? v.charAt(0).toUpperCase() + v.slice(1) : v)
  const s: Record<string, unknown> = {
    status: value(o.status),
    externalAudience: value(o.externalAudience),
    internalReplyMessage: o.internalMessage,
    externalReplyMessage: o.externalMessage
  }
  if (o.status === 'scheduled' && o.start != null && o.end != null) {
    s.scheduledStartDateTime = utcWall(o.start)
    s.scheduledEndDateTime = utcWall(o.end)
  }
  return { automaticRepliesSetting: s }
}

export function automaticRepliesUrl(api: MailApi, write = false): string {
  if (api === 'graph') return write ? 'https://graph.microsoft.com/v1.0/me/mailboxSettings' : 'https://graph.microsoft.com/v1.0/me/mailboxSettings/automaticRepliesSetting'
  return write ? 'https://outlook.office.com/api/v2.0/me/MailboxSettings' : 'https://outlook.office.com/api/v2.0/me/MailboxSettings/AutomaticRepliesSetting'
}

// Prüft Antwort und Zeitraum, bevor sie an Exchange gehen. Rückgabe: Schlüssel der Fehlermeldung oder nichts.
// Ohne interne Antwort zeigt Teams den Status nicht (so steht es in der Hilfe zu Teams).
export function outOfOfficeProblem(o: OutOfOffice, now: number): 'message' | 'range' | 'past' | undefined {
  if (o.status === 'disabled') return undefined
  if (!replyText(o.internalMessage)) return 'message'
  if (o.status !== 'scheduled') return undefined
  if (o.start == null || o.end == null || !(o.end > o.start)) return 'range'
  if (o.end <= now) return 'past'
  return undefined
}
