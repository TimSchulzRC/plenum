// Mitteilungen über APNs ohne Convex-Laufzeit, damit `pnpm test` sie direkt prüfen kann.
// Ablauf: convex/push.ts (Ereignisse annehmen, filtern), convex/apns.ts (senden).
import type { PushEvent } from '../src/shared/phone/push'

// Schon verschickte Ereignisse bleiben so lange zum Abgleich stehen
export const SENT_KEEP_MS = 2 * 24 * 60 * 60_000
// Höchstens so viele Ereignisse je Meldung eines Geräts
export const MAX_EVENTS = 50
// Ältere Ereignisse (etwa nach dem Aufwachen eines Geräts) werden keine Mitteilung mehr
export const MAX_EVENT_AGE_MS = 15 * 60_000
// Apple: höchstens ein neues Anmelde-Token je 20 Minuten, gültig eine Stunde
export const APNS_JWT_REFRESH_MS = 45 * 60_000

const LIMIT = { title: 120, body: 400 }

type Locale = 'de' | 'en'

const TEXT: Record<Locale, Record<PushEvent['kind'], string>> = {
  de: {
    chat: 'Neue Nachricht',
    channel: 'Neuer Beitrag im Kanal',
    activity: 'Neue Aktivität',
    mail: 'Neue E-Mail',
    meeting: 'Besprechung',
    call: 'Anruf'
  },
  en: {
    chat: 'New message',
    channel: 'New channel post',
    activity: 'New activity',
    mail: 'New email',
    meeting: 'Meeting',
    call: 'Call'
  }
}

export function localeOf(tag: string): Locale {
  return tag.toLowerCase().startsWith('de') ? 'de' : 'en'
}

function clip(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

// Kennung, mit der eine spätere Mitteilung zum selben Ereignis die alte ersetzt (höchstens 64 Bytes)
export function collapseId(key: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `p${h.toString(16)}${key.length.toString(16)}`
}

// Inhalt der Mitteilung. Ohne Vorschau gehen weder Absender noch Text an Apple, nur die Art und das Konto.
export function apnsPayload(e: PushEvent, opts: { preview: boolean; locale: string; accountLabel?: string }): Record<string, unknown> {
  const locale = localeOf(opts.locale)
  const alert = opts.preview
    ? { title: clip(e.title, LIMIT.title), body: clip(e.body, LIMIT.body) }
    : { title: TEXT[locale][e.kind], body: opts.accountLabel ? clip(opts.accountLabel, LIMIT.title) : '' }
  const aps: Record<string, unknown> = {
    alert,
    sound: 'default',
    // Mitteilungen eines Chats stehen zusammen. Ohne Vorschau nur je Konto und Art, ohne Kennung des Chats.
    'thread-id': clip(`${e.account}|${opts.preview ? (e.conversationId ?? e.kind) : e.kind}`, 200),
    'interruption-level': e.kind === 'call' || e.kind === 'meeting' ? 'time-sensitive' : 'active',
    category: e.kind
  }
  if (typeof e.badge === 'number' && e.badge >= 0) aps.badge = Math.min(Math.round(e.badge), 99_999)
  // Ohne Vorschau auch kein Ziel mit Kennungen von Chats oder Mails: Die App öffnet dann den Bereich zur Art.
  // Unter body, denn expo-notifications gibt bei Pushes nur dieses Feld als content.data an die App.
  const plenum = opts.preview ? { kind: e.kind, account: e.account, route: e.route } : { kind: e.kind, account: e.account }
  return { aps, body: { plenum } }
}

// Prüft, ob das Ereignis aus einem plausiblen Zeitraum kommt
export function freshEvent(e: Pick<PushEvent, 'time'>, now: number): boolean {
  return Number.isFinite(e.time) && e.time > now - MAX_EVENT_AGE_MS && e.time < now + 5 * 60_000
}

// APNs-Antworten, nach denen ein Token nicht mehr gilt
export function tokenGone(status: number, reason?: string): boolean {
  return status === 410 || (status === 400 && (reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic'))
}

export function base64url(bytes: Uint8Array | string): string {
  const b = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes
  let bin = ''
  for (const x of b) bin += String.fromCharCode(x)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// Kopf und Inhalt des Anmelde-Tokens, unsigniert (das Signieren mit ES256 braucht Node, convex/apns.ts)
export function jwtSigningInput(keyId: string, teamId: string, issuedAtSec: number): string {
  return `${base64url(JSON.stringify({ alg: 'ES256', kid: keyId }))}.${base64url(JSON.stringify({ iss: teamId, iat: issuedAtSec }))}`
}

export function apnsHost(environment: 'sandbox' | 'production'): string {
  return environment === 'production' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com'
}
