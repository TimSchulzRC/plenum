// Mitteilungen auf dem iPhone, Seite des Geräts (Überblick in src/shared/phone/push.ts): Plenum gibt neue
// Nachrichten, Mails, gestartete Besprechungen und Anrufe an den Plenum-Server weiter, der sie über APNs an die
// iPhones schickt. Nur solange ein iPhone Mitteilungen will (push:config), sonst geht nichts raus. Was in den
// Einstellungen der App stummgeschaltet ist, verlässt das Gerät gar nicht erst (wantsPush).
//
// Jedes Ereignis hat einen Schlüssel, der auf allen Geräten gleich ist: Laufen mehrere Instanzen, verschickt
// der Server trotzdem nur eine Mitteilung.
//
// Ohne Electron-Abhängigkeiten, damit `pnpm test` die Klasse direkt nutzt.
import { api } from '../../../convex/_generated/api'
import { t } from '@shared/i18n'
import { wantsPush, type NotificationPrefs, type PushEvent } from '@shared/phone/push'
import type { MeetingStarted, NotifyPayload } from '../teams-account'
import type { RemoteConnection } from '../mcp/remote'

// Höchstens so viele Ereignisse je Meldung (MAX_EVENTS in convex/pushLib.ts)
export const PUSH_BATCH = 50
// Kurz sammeln: Mehrere Nachrichten aus einem Abgleich gehen in einer Meldung raus
export const PUSH_DEBOUNCE_MS = 400
// Länger wartet eine Meldung nicht auf den Server
const SEND_TIMEOUT_MS = 20_000
// Mehr wartet nie (etwa wenn der Server lange nicht antwortet), ältere fallen weg
const MAX_QUEUE = 200

export interface IncomingRing {
  accountId: string
  callId: string
  callerName: string
  callerMri?: string
  video: boolean
  detail?: string
}

export interface PushDeps {
  // Schlüssel eines lokalen Kontos (accountKey), undefined ohne Schlüssel (noch nie angemeldet)
  keyOf(localId: string): string | undefined
  // Ungelesen insgesamt, wie die Zahl am Dock
  badge(): number
  // Mitteilungen ans iPhone an oder aus (der Headless-Client fragt Mails nur dann ab)
  onActive?(active: boolean): void
  log: { info(...args: unknown[]): void; warn(...args: unknown[]): void }
  now?: () => number
  debounceMs?: number
}

interface Config {
  active: boolean
  prefs: NotificationPrefs
}

// ---------- Ereignisse ----------

type Base = Pick<PushEvent, 'account' | 'time' | 'badge'>

export function notifyEvent(n: NotifyPayload, base: Base): PushEvent | null {
  const { account } = base
  switch (n.kind) {
    case 'chat':
    case 'channel':
      // Ohne Nachricht kein Schlüssel, der auf allen Geräten gleich ist
      if (!n.messageId) return null
      return {
        ...base,
        key: `${n.kind}:${account}:${n.conversationId}:${n.messageId}`,
        kind: n.kind,
        title: n.title,
        body: n.body,
        sender: n.senderMri,
        conversationId: n.conversationId,
        route: { screen: 'chat', account, conversationId: n.conversationId }
      }
    case 'activity':
      if (!n.activityId) return null
      return {
        ...base,
        key: `activity:${account}:${n.activityId}`,
        kind: 'activity',
        title: n.title,
        body: n.body,
        sender: n.senderMri,
        conversationId: n.conversationId || undefined,
        route: n.conversationId ? { screen: 'chat', account, conversationId: n.conversationId } : { screen: 'activity', account }
      }
    case 'mail':
      return {
        ...base,
        key: `mail:${account}:${n.conversationId}`,
        kind: 'mail',
        title: n.title,
        body: n.body,
        sender: n.senderAddress?.toLowerCase(),
        conversationId: n.mailThread,
        route: { screen: 'mail', account, messageId: n.conversationId }
      }
    // Terminerinnerungen plant die App auf dem iPhone selbst
    case 'event':
      return null
  }
}

export function meetingEvent(m: MeetingStarted, base: Base): PushEvent | null {
  if (!m.messageId) return null
  const { account } = base
  return {
    ...base,
    key: `meeting:${account}:${m.conversationId}:${m.messageId}`,
    kind: 'meeting',
    title: m.topic || t('Besprechung'),
    body: m.name ? t('{name} hat die Besprechung gestartet', { name: m.name }) : t('Die Besprechung hat begonnen'),
    conversationId: m.conversationId,
    route: m.joinUrl ? { screen: 'event', account, joinUrl: m.joinUrl } : { screen: 'chat', account, conversationId: m.conversationId }
  }
}

export function callEvent(c: IncomingRing, base: Base): PushEvent {
  return {
    ...base,
    key: `call:${base.account}:${c.callId}`,
    kind: 'call',
    title: c.callerName,
    body: c.detail ?? (c.video ? t('Eingehender Videoanruf') : t('Eingehender Anruf')),
    sender: c.callerMri,
    route: { screen: 'calls', account: base.account }
  }
}

// ---------- Weitergeben ----------

export class PushForwarder {
  private conn?: RemoteConnection
  private config?: Config
  private unsubConfig?: () => void
  private queue: PushEvent[] = []
  private timer?: NodeJS.Timeout
  private wasActive = false
  private readonly deps: PushDeps

  constructor(deps: PushDeps) {
    this.deps = deps
  }

  // Will gerade ein iPhone Mitteilungen?
  get active(): boolean {
    return !!this.conn && !!this.config?.active
  }

  attach(conn: RemoteConnection | null): void {
    if (conn && this.conn && conn.client === this.conn.client) return
    this.detach()
    this.conn = conn ?? undefined
    if (conn) {
      const sub = conn.client.onUpdate(
        api.push.config,
        {},
        (config) => {
          if (this.conn !== conn) return
          this.config = config ?? undefined
          this.changed()
        },
        (e) => {
          if (this.conn !== conn) return
          // Server ohne Mitteilungen (älterer Stand): dann eben keine
          if (!/could not find/i.test(e.message)) this.deps.log.warn('[push] Abo fehlgeschlagen', e.message)
          this.config = undefined
          this.changed()
        }
      )
      this.unsubConfig = () => sub()
    }
    this.changed()
  }

  stop(): void {
    this.detach()
    this.changed()
  }

  private detach(): void {
    this.unsubConfig?.()
    this.unsubConfig = undefined
    this.conn = undefined
    this.config = undefined
  }

  private changed(): void {
    const on = this.active
    if (!on) this.clear()
    if (on === this.wasActive) return
    this.wasActive = on
    this.deps.log.info(on ? '[push] gibt Mitteilungen ans iPhone weiter' : '[push] gibt keine Mitteilungen mehr weiter')
    this.deps.onActive?.(on)
  }

  notify(n: NotifyPayload): void {
    this.add(n.accountId, (base) => notifyEvent(n, base))
  }

  meetingStarted(m: MeetingStarted): void {
    this.add(m.accountId, (base) => meetingEvent(m, base))
  }

  incomingCall(c: IncomingRing): void {
    this.add(c.accountId, (base) => callEvent(c, base))
  }

  private add(localId: string, make: (base: Base) => PushEvent | null): void {
    const prefs = this.config?.prefs
    if (!this.active || !prefs) return
    const account = this.deps.keyOf(localId)
    if (!account) return
    const made = make({ account, time: this.deps.now?.() ?? Date.now(), badge: this.deps.badge() })
    // Stummgeschaltetes geht gar nicht erst an den Server
    if (!made || !wantsPush(prefs, made)) return
    // Ohne Vorschau setzt der Server einen eigenen Text ein (apnsPayload): Name und Text bleiben hier
    const e: PushEvent = prefs.preview ? made : { ...made, title: '', body: '' }
    // Convex nimmt undefined in Objekten nicht an
    this.queue.push(Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined)) as unknown as PushEvent)
    if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE)
    this.timer ??= setTimeout(() => void this.flush(), this.deps.debounceMs ?? PUSH_DEBOUNCE_MS)
  }

  private clear(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.queue = []
  }

  // Alles Gesammelte in Paketen zu PUSH_BATCH. Scheitert eins, ist es weg: Eine Mitteilung, die Minuten später
  // kommt, hilft niemandem, und Wiederholungen würden einen streikenden Server nur weiter belasten.
  async flush(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    const conn = this.conn
    const events = this.queue
    this.queue = []
    if (!conn || !this.active) return
    for (let i = 0; i < events.length; i += PUSH_BATCH) {
      // Mit den Einstellungen von jetzt, je Paket: Wer gerade die Vorschau ausgeschaltet oder etwas
      // stummgeschaltet hat, bekommt das schon für das, was noch wartet
      const prefs = this.config?.prefs
      if (!prefs || !this.active) return
      const batch = events
        .slice(i, i + PUSH_BATCH)
        .filter((e) => wantsPush(prefs, e))
        .map((e) => (prefs.preview ? e : { ...e, title: '', body: '' }))
      if (!batch.length) continue
      try {
        // ConvexClient.close() lässt offene Aufrufe für immer offen: nach SEND_TIMEOUT_MS aufgeben
        let timer: NodeJS.Timeout | undefined
        const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('timeout')), SEND_TIMEOUT_MS)))
        await Promise.race([conn.client.action(api.apns.notify, { deviceId: conn.deviceId, events: batch }), timeout]).finally(() => clearTimeout(timer))
      } catch (e) {
        this.deps.log.warn(`[push] ${batch.length} Ereignisse nicht weitergegeben`, (e as Error).message)
      }
    }
  }
}
