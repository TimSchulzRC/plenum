// Nutzungsdaten und Fehlerberichte (PostHog). Reine Logik ohne Electron, damit `pnpm test`
// sie direkt prüfen kann. Was die App sendet, steht in docs/analytics.md.
import { eventReminderFor, MAIL_SWIPE_DEFAULTS, mailSendDelayFor, type AppSettings, type UpdateState } from './types'

export type AnalyticsValue = string | number | boolean | null
export type AnalyticsProps = Record<string, AnalyticsValue | undefined>

export interface TrackedEvent {
  event: string
  props?: AnalyticsProps
}

// Fehler aus der Oberfläche, über IPC an den Hauptprozess
export interface UiErrorReport {
  name: string
  message: string
  stack?: string
  // Wo der Fehler auftrat, z. B. window.onerror oder react
  mechanism: string
  handled: boolean
  route: string
}

export type FeedbackKind = 'bug' | 'idea' | 'other'

export const FEEDBACK_MAX_LENGTH = 2000

// ---------- Personenbezogenes entfernen ----------

const REPLACEMENTS: [RegExp, string][] = [
  // Query und Fragment einer URL können Namen, IDs und Tokens tragen
  [/(\b(?:https?|wss?|file):\/\/[^\s?#"'<>]*)[?#][^\s"'<>)]*/gi, '$1?<query>'],
  // Tokens vor allem anderen, sie enthalten sonst Teile, die wie Mailadressen oder IDs aussehen
  [/\bBearer\s+[^\s"',;]+/gi, 'Bearer <token>'],
  [/\b(skypetoken|authorization|authentication|x-skypetoken)([=:]\s*)(?!Bearer\b)[^\s"',;]+/gi, '$1$2<token>'],
  [/\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g, '<token>'],
  // Teams-Unterhaltungen: 19:…@thread.v2, 19:meeting_…@thread.v2, auch URL-kodiert
  [/\b19:[^\s"'<>/?#]+@[\w.]+/gi, '<conversation>'],
  [/\b19%3a[^\s"'<>/?#]+?%40[\w.]+/gi, '<conversation>'],
  // Personen: 8:orgid:<guid>, 8:live:<name>, 28:<guid> (Bots), 4:+49… (Telefon).
  // Eng gefasst, damit Zeilen und Spalten in Stacktraces (index.js:8:12) bleiben.
  [/\b8:[a-z]+:[^\s"'<>/?#,;]+/gi, '<user>'],
  [/\b(?:28|29|48):[0-9a-f-]{20,}/gi, '<user>'],
  [/\b4:\+?\d{6,}/g, '<user>'],
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '<email>'],
  [/[A-Z0-9._%+-]+%40[A-Z0-9.-]+\.[A-Z]{2,}/gi, '<email>'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>'],
  // Benutzerordner in Pfaden, auch in Stacktraces
  [/(\/Users\/|\/home\/|[A-Z]:\\Users\\)[^/\\\s"'<>]+/g, '$1<user>'],
  // Zitierte Pfade in Fehlern von fs (open '/Users/…/Anhang von Max.pdf'). Bis zum letzten passenden
  // Anführungszeichen der Zeile, damit auch O'Connor.pdf ganz verschwindet. Pfade in Stackframes
  // stehen nicht in Anführungszeichen und bleiben.
  [/(['"])(?:\/|~\/|[A-Za-z]:\\)[^\n]*\1/g, '$1<path>$1'],
  // JSON.parse zitiert die Eingabe unverändert, auch mit Anführungszeichen darin:
  // Unexpected token 'H', "Hallo "Max"" is not valid JSON
  [/"[\s\S]*?"(?:\.\.\.)?(?= is not valid JSON)/g, '"<text>"'],
  // Lange Zeichenfolgen ohne Punkt sind fast immer Schlüssel oder Tokens
  [/\b[A-Za-z0-9+_-]{40,}={0,2}/g, '<secret>']
]

// Nur die Zeilen eines Stacktraces, die auf Code zeigen („    at …“), ohne die Meldung davor
function stackFrames(stack: string | undefined): string[] {
  return (stack ?? '').split('\n').filter((l) => /^\s+at /.test(l))
}

// Kopie eines Fehlers ohne Personenbezug in Meldung und Stacktrace. Fehler des Dateisystems tragen
// den Pfad samt Dateinamen in der Meldung: Von ihnen bleiben nur Code und Operation (ENOENT, open).
export function scrubError(err: unknown): Error {
  const src = err instanceof Error ? err : new Error(typeof err === 'string' ? err : safeJson(err))
  const name = scrubText(src.name || 'Error', 100)
  const sys = src as Error & { code?: unknown; syscall?: unknown; path?: unknown; dest?: unknown }
  if (typeof sys.path === 'string' || typeof sys.dest === 'string') {
    const code = typeof sys.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(sys.code) ? sys.code : 'Dateifehler'
    const syscall = typeof sys.syscall === 'string' && /^[a-z_]{2,20}$/.test(sys.syscall) ? ` (${sys.syscall})` : ''
    const out = new Error(`${code}${syscall}`)
    out.name = name
    out.stack = [`${name}: ${out.message}`, ...stackFrames(src.stack).map((l) => scrubText(l, 500))].join('\n')
    return out
  }
  const out = new Error(scrubText(src.message, 1000))
  out.name = name
  out.stack = src.stack ? scrubText(src.stack, 8000) : undefined
  return out
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v)
  } catch {
    return String(v)
  }
}

export function scrubText(text: string, max = 2000): string {
  let out = text
  for (const [re, by] of REPLACEMENTS) out = out.replace(re, by)
  return out.length > max ? `${out.slice(0, max)}…` : out
}

// Nur einfache Werte, Texte bereinigt und gekürzt. undefined fällt weg.
export function sanitizeProps(props: AnalyticsProps | undefined, maxText = 300): Record<string, AnalyticsValue> {
  const out: Record<string, AnalyticsValue> = {}
  if (!props) return out
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue
    if (typeof v === 'string') out[k] = scrubText(v, maxText)
    else if (typeof v === 'number') out[k] = Number.isFinite(v) ? v : null
    else if (typeof v === 'boolean' || v === null) out[k] = v
  }
  return out
}

// Fehlertext ohne Personenbezug, auf einen Satz gekürzt
export function errorSummary(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  return scrubText(msg, 200)
}

// Fehler, dessen Meldung für die Person gedacht ist („Die Datei ist größer als 250 MB“): eine Grenze
// oder ein Fall, den die App bewusst nicht kann, kein Fehler im Code. Geht nicht in die Fehlerverfolgung.
// Dasselbe Feld wie ToolError, damit der MCP-Server ihn auch ohne instanceof erkennt.
export class ExpectedError extends Error {
  readonly expected = true
}

export function isExpectedError(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { expected?: unknown }).expected === true
}

// Abbruch im Netzwerk von Chromium: offline, WLAN- oder VPN-Wechsel, Ruhezustand, Zeitüberschreitung.
// net.fetch meldet ihn als Error mit dem Code als Meldung („net::ERR_NETWORK_CHANGED“). Liefert den Code.
export function networkErrorCode(err: unknown): string | undefined {
  const m = err instanceof Error ? /^net::(ERR_[A-Z0-9_]+)/.exec(err.message) : null
  return m?.[1]
}

// ---------- Sitzungen ----------

// UUID v7: PostHog liest daraus den Beginn der Sitzung.
export function uuidv7(now = Date.now()): string {
  const b = new Uint8Array(16)
  globalThis.crypto.getRandomValues(b)
  let ts = now
  for (let i = 5; i >= 0; i--) {
    b[i] = ts % 256
    ts = Math.floor(ts / 256)
  }
  b[6] = (b[6] & 0x0f) | 0x70
  b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

// Eine Sitzung endet nach 30 Minuten ohne Bedienung. Ereignisse aus dem Hintergrund
// (Synchronisierung, Update-Suche) hängen an der laufenden Sitzung und verlängern sie nicht.
export class SessionClock {
  private id?: string
  private lastActive = 0
  private readonly idleMs: number

  constructor(idleMs = 30 * 60_000) {
    this.idleMs = idleMs
  }

  current(now: number, active: boolean): string {
    if (!this.id || (active && now - this.lastActive > this.idleMs)) {
      this.id = uuidv7(now)
      this.lastActive = now
    }
    if (active) this.lastActive = now
    return this.id
  }
}

// Höchstens ein Ereignis je Schlüssel und Zeitraum, z. B. bei Fehlern, die sich alle 12 s wiederholen
export class Throttle {
  private last = new Map<string, number>()

  allow(key: string, ms: number, now = Date.now()): boolean {
    const prev = this.last.get(key)
    if (prev !== undefined && now - prev < ms) return false
    this.last.set(key, now)
    return true
  }
}

// ---------- Ereignisse aus Zustandsänderungen ----------

const BOOLEAN_SETTINGS = [
  'notifications',
  'notificationSound',
  'showMessagePreview',
  'runAllAccounts',
  'compactChatList',
  'chatPreviews',
  'groupActivityByAccount',
  'groupCallsByAccount',
  'mailChatLab',
  'orbisDesign',
  'agentLab',
  'callNotesLab',
  'syncPresence'
] as const
const accentLabel = (v: string | undefined): string => v || 'amber'
const DEVICE_SETTINGS = ['preferredCamera', 'preferredMic', 'preferredSpeaker'] as const

// Geänderte Einstellungen. Gerätenamen („AirPods von …“) gehen nicht mit, nur ob eins gewählt ist.
export function settingsChanges(prev: AppSettings, next: AppSettings): TrackedEvent[] {
  const out: TrackedEvent[] = []
  const add = (setting: string, value: AnalyticsValue) => out.push({ event: 'setting_changed', props: { setting, value } })
  if (prev.theme !== next.theme) add('theme', next.theme)
  // Akzentfarbe: Name aus der festen Auswahl
  if (prev.orbisAccent !== next.orbisAccent) add('orbisAccent', accentLabel(next.orbisAccent))
  if ((prev.language ?? 'system') !== (next.language ?? 'system')) add('language', next.language ?? 'system')
  if ((prev.timeFormat ?? 'auto') !== (next.timeFormat ?? 'auto')) add('timeFormat', next.timeFormat ?? 'auto')
  if (prev.callVideoFit !== next.callVideoFit) add('callVideoFit', next.callVideoFit ?? 'contain')
  if (prev.mailSwipeLeft !== next.mailSwipeLeft) add('mailSwipeLeft', next.mailSwipeLeft ?? 'default')
  if (prev.mailSwipeRight !== next.mailSwipeRight) add('mailSwipeRight', next.mailSwipeRight ?? 'default')
  // Sekunden bis zum Verschicken, 0 heißt sofort
  if (mailSendDelayFor(prev) !== mailSendDelayFor(next)) add('mailSendDelay', mailSendDelayFor(next))
  if ((prev.agentPermissionMode ?? 'auto') !== (next.agentPermissionMode ?? 'auto')) add('agentPermissionMode', next.agentPermissionMode ?? 'auto')
  if ((prev.agentTitleModel ?? 'haiku') !== (next.agentTitleModel ?? 'haiku')) add('agentTitleModel', next.agentTitleModel ?? 'haiku')
  if ((prev.callNotesMode ?? 'manual') !== (next.callNotesMode ?? 'manual')) add('callNotesMode', next.callNotesMode ?? 'manual')
  if ((prev.callNotesLanguage ?? 'auto') !== (next.callNotesLanguage ?? 'auto')) add('callNotesLanguage', next.callNotesLanguage ?? 'auto')
  if ((prev.callNotesKeepAudio ?? 30) !== (next.callNotesKeepAudio ?? 30)) add('callNotesKeepAudio', next.callNotesKeepAudio ?? 30)
  // Fehlt der Wert, ist die Signatursuche mit Apple Intelligence an
  if ((prev.mailSignatureModel !== false) !== (next.mailSignatureModel !== false)) add('mailSignatureModel', next.mailSignatureModel !== false)
  // Ebenso die Emoji-Kürzel
  if ((prev.emojiShortcuts !== false) !== (next.emojiShortcuts !== false)) add('emojiShortcuts', next.emojiShortcuts !== false)
  // Ebenso, ob das Gerät Aufrufe über den Plenum-Server beantwortet
  if ((prev.mcpRemoteAnswers !== false) !== (next.mcpRemoteAnswers !== false)) add('mcpRemoteAnswers', next.mcpRemoteAnswers !== false)
  // Ebenso der eigene Abschnitt für Meeting-Chats
  if ((prev.groupMeetingChats !== false) !== (next.groupMeetingChats !== false)) add('groupMeetingChats', next.groupMeetingChats !== false)
  // Nutzungsdaten: an ist der Standard. Das Ausschalten kommt nie an, danach sendet die App nichts mehr.
  if ((prev.usageData !== false) !== (next.usageData !== false)) add('usageData', next.usageData !== false)
  // Hauptkonto in Einstellungen › Konten gewählt, ohne die ID des Kontos
  if (next.primaryAccountId && prev.primaryAccountId !== next.primaryAccountId) add('primaryAccount', 'changed')
  // Terminerinnerung je Konto, ohne die ID des Kontos
  for (const id of new Set([...Object.keys(prev.eventReminders ?? {}), ...Object.keys(next.eventReminders ?? {})])) {
    const v = eventReminderFor(next, id)
    if (eventReminderFor(prev, id) !== v) add('eventReminder', v === false ? 'off' : v)
  }
  // Mail oder Kalender je Konto aus- oder angeschaltet, ohne die ID des Kontos
  for (const id of new Set([...Object.keys(prev.accountParts ?? {}), ...Object.keys(next.accountParts ?? {})])) {
    for (const part of ['mail', 'calendar'] as const) {
      const on = next.accountParts?.[id]?.[part] !== false
      if ((prev.accountParts?.[id]?.[part] !== false) !== on) add('accountPart', `${part}:${on ? 'on' : 'off'}`)
    }
  }
  for (const k of BOOLEAN_SETTINGS) if (!!prev[k] !== !!next[k]) add(k, !!next[k])
  for (const k of DEVICE_SETTINGS) if ((prev[k] ?? '') !== (next[k] ?? '')) add(k, next[k] ? 'chosen' : 'default')
  return out
}

// Aktivität und Anrufe: ob die Liste nach Konto gruppiert ist. Zählt nur mit mehreren Konten,
// mit einem gibt es den Schalter nicht.
export function groupedByAccount(screen: string, settings: Pick<AppSettings, 'groupActivityByAccount' | 'groupCallsByAccount'>, accounts: number): boolean | undefined {
  if (accounts < 2) return undefined
  if (screen === 'activity') return !!settings.groupActivityByAccount
  if (screen === 'calls') return !!settings.groupCallsByAccount
  return undefined
}

// Stand aller Einstellungen als Eigenschaften der Installation ($set), beim Start und nach jeder
// Änderung. setting_changed zählt nur Änderungen, erst der Stand zeigt, wie viele Installationen eine
// Einstellung an haben. Fehlende Werte stehen als der Standard der App da. Schlüssel: setting_ und der
// Name wie in setting_changed. Ohne Konto-IDs und Gerätenamen.
export interface SettingsContext {
  // Hauptkonten (ohne Gastmandanten), für die Terminerinnerung
  mainAccountIds: string[]
  mcpEnabled: boolean
  // MCP von überall für das Plenum-Konto an
  mcpRemoteEnabled?: boolean
}

export function settingsSnapshot(s: AppSettings, ctx: SettingsContext): Record<string, AnalyticsValue> {
  const reminders = [...new Set(ctx.mainAccountIds.map((id) => eventReminderFor(s, id)))]
  const signatures = Object.values(s.mailSignatures ?? {})
  return {
    setting_theme: s.theme,
    setting_language: s.language ?? 'system',
    setting_timeFormat: s.timeFormat ?? 'auto',
    setting_notifications: !!s.notifications,
    setting_notificationSound: !!s.notificationSound,
    setting_showMessagePreview: !!s.showMessagePreview,
    setting_chatPreviews: !!s.chatPreviews,
    setting_groupMeetingChats: s.groupMeetingChats !== false,
    setting_emojiShortcuts: s.emojiShortcuts !== false,
    setting_groupActivityByAccount: !!s.groupActivityByAccount,
    setting_groupCallsByAccount: !!s.groupCallsByAccount,
    setting_callVideoFit: s.callVideoFit ?? 'contain',
    setting_preferredCamera: s.preferredCamera ? 'chosen' : 'default',
    setting_preferredMic: s.preferredMic ? 'chosen' : 'default',
    setting_preferredSpeaker: s.preferredSpeaker ? 'chosen' : 'default',
    setting_mailSwipeLeft: s.mailSwipeLeft ?? MAIL_SWIPE_DEFAULTS.left,
    setting_mailSwipeRight: s.mailSwipeRight ?? MAIL_SWIPE_DEFAULTS.right,
    setting_mailSendDelay: mailSendDelayFor(s),
    setting_mailChatLab: !!s.mailChatLab,
    setting_orbisDesign: !!s.orbisDesign,
    setting_orbisAccent: accentLabel(s.orbisAccent),
    setting_agentLab: !!s.agentLab,
    setting_callNotesLab: !!s.callNotesLab,
    setting_syncPresence: !!s.syncPresence,
    setting_callNotesMode: s.callNotesMode ?? 'manual',
    setting_callNotesLanguage: s.callNotesLanguage ?? 'auto',
    setting_callNotesKeepAudio: s.callNotesKeepAudio ?? 30,
    setting_mailSignatureModel: s.mailSignatureModel !== false,
    // Eine Outlook-Signatur ist bei mindestens einem Konto als Standard gewählt
    setting_mailSignature: signatures.some((m) => !!m.newDefault || !!m.replyDefault),
    setting_primaryAccount: s.primaryAccountId ? 'chosen' : 'default',
    // Minuten vor Beginn oder off. Mehrere Hauptkonten mit verschiedenen Werten: mixed, ohne Konto: null
    setting_eventReminder: reminders.length === 0 ? null : reminders.length > 1 ? 'mixed' : reminders[0] === false ? 'off' : reminders[0],
    setting_mcp: ctx.mcpEnabled,
    setting_mcpRemote: !!ctx.mcpRemoteEnabled,
    setting_mcpRemoteAnswers: s.mcpRemoteAnswers !== false,
    setting_agentPermissionMode: s.agentPermissionMode ?? 'auto'
  }
}

// Update-Ablauf aus zwei Zuständen des Updaters
export function updateEvents(prev: UpdateState, next: UpdateState): TrackedEvent[] {
  const out: TrackedEvent[] = []
  const entered = (s: UpdateState['status']) => next.status === s && prev.status !== s
  if (next.status === 'available' && (prev.status !== 'available' || prev.availableVersion !== next.availableVersion)) {
    out.push({ event: 'update_available', props: { available_version: next.availableVersion } })
  }
  if (entered('downloading')) out.push({ event: 'update_download_started', props: { available_version: next.availableVersion } })
  if (entered('downloaded')) out.push({ event: 'update_downloaded', props: { available_version: next.downloadedVersion } })
  if (entered('installing')) out.push({ event: 'update_install_started', props: { available_version: next.downloadedVersion } })
  if (next.status === 'error' && (prev.status !== 'error' || prev.message !== next.message)) {
    out.push({ event: 'update_failed', props: { step: next.errorContext, error: next.message ?? undefined } })
  }
  return out
}
