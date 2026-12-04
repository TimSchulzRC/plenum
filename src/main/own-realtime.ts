// Echtzeit eines Kontos über den eigenen Trouter-Client (engine/trouter-client.ts), neben dem Mitlesen der
// Web-App. Drei Betriebsarten:
//
// - shadow: Konto mit Web-App. Der eigene Client läuft daneben, gibt nichts an die App weiter und schreibt nur
//   Abweichungen ins Log (Ereignis nur bei einer Quelle, Verzögerung über LATE_MS), dazu alle 10 min eine
//   Zusammenfassung als Zahlen. PLENUM_TROUTER_SHADOW=0 schaltet ihn ab.
// - feed: Gastmandant ohne Web-App. Die Ereignisse des eigenen Clients gehen wie die Frames der Web-App an
//   AccountService.onRealtime. Läuft die Web-App für einen Anruf doch, kommt jedes Ereignis nur einmal an.
//   Fällt der Client dauerhaft aus, bleibt der 12-s-Takt.
// - off: kein eigener Client, Frames der Web-App wie bisher.
//
// Frames der Web-App laufen immer hier durch (fromWeb) und gehen unverändert weiter.
import { randomUUID } from 'node:crypto'
import { powerMonitor } from 'electron'
import { chromeUserAgent, type Engine } from './engine/engine'
import { realtimeKeys } from './engine/realtime'
import { RealtimeCompare, summaryLine } from './engine/realtime-compare'
import { TrouterClient, type ClientStats, type SocketLike } from './engine/trouter-client'
import { log } from './log'
import type { DebugInfo } from '@shared/types'

export type RealtimeMode = 'off' | 'shadow' | 'feed'

// Laufende Abmeldungen beim Registrar. Beim Beenden wartet die App kurz darauf (drainRealtime).
const pendingStops = new Set<Promise<void>>()

export function realtimePending(): boolean {
  return pendingStops.size > 0
}

// Weitere Abmeldung, auf die das Beenden kurz wartet (Präsenz: letzte Meldung „inaktiv“)
export function trackPendingStop(p: Promise<void>): void {
  const done = p.catch(() => undefined).finally(() => pendingStops.delete(done))
  pendingStops.add(done)
}

// Auf laufende Abmeldungen warten, höchstens ms lang
export async function drainRealtime(ms: number): Promise<void> {
  if (pendingStops.size === 0) return
  await Promise.race([Promise.allSettled([...pendingStops]), new Promise((r) => setTimeout(r, ms))])
}

// PLENUM_TROUTER_SHADOW=0: kein Schattenbetrieb bei Konten mit Web-App
export function shadowEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PLENUM_TROUTER_SHADOW !== '0'
}

const SPACES_HOST = 'api.spaces.skype.com'
const SUMMARY_EVERY = 10 * 60_000
const TICK = 10_000
// Höchstens so viele einzelne Abweichungen je Zusammenfassung ins Log
const MAX_DETAIL_LINES = 30
const DEDUPE_FOR = 2 * 60_000

export type RealtimeDebug = NonNullable<DebugInfo['realtime']>

export class OwnRealtime {
  private mode: RealtimeMode = 'off'
  private client?: TrouterClient
  private readonly compare: RealtimeCompare
  private readonly epid = randomUUID()
  private tick?: NodeJS.Timeout
  private summaryAt = 0
  private detailLines = 0
  private seen = new Map<string, number>()
  private delivered = 0
  private readonly onSuspend = () => this.client?.suspend()
  private readonly onResume = () => this.client?.resume()

  constructor(
    private readonly engine: Engine,
    private readonly accountId: string,
    private readonly deliver: (payload: string) => void,
    private readonly gap: () => void
  ) {
    this.compare = new RealtimeCompare((s) => (s === 'web' ? this.engine.running : !!this.client?.up), {
      onLate: (kind, ms) => this.detail(`Trouter-Verzögerung: ${kind} eigen ${ms > 0 ? '+' : ''}${ms} ms`)
    })
  }

  get current(): RealtimeMode {
    return this.mode
  }

  // Betriebsart wechseln. Der Client bleibt beim Wechsel zwischen shadow und feed verbunden.
  setMode(mode: RealtimeMode): void {
    if (mode === this.mode) return
    const prev = this.mode
    this.mode = mode
    log.info(`[${this.accountId}] Eigener Trouter-Client: ${mode}${prev !== 'off' ? ` (vorher ${prev})` : ''}`)
    if (mode === 'off') return this.halt()
    this.summaryAt = Date.now()
    this.detailLines = 0
    if (!this.client) this.launch()
    // Im Speisebetrieb sofort abgleichen: Was vorher nur beim Vergleich landete, fehlt der App
    else if (mode === 'feed') this.gap()
  }

  // Frame aus dem WebSocket der Web-App. Geht weiter, außer der eigene Client hat das Ereignis schon geliefert.
  fromWeb(payload: string): void {
    if (this.mode === 'shadow' && this.client) {
      const keys = realtimeKeys(payload)
      if (keys.length) this.logMismatches(this.compare.add('web', keys))
    } else if (this.mode === 'feed' && this.isDuplicate(payload)) return
    this.deliver(payload)
  }

  // Ereignis des eigenen Clients
  private fromOwn(payload: string): void {
    if (this.mode === 'shadow') {
      this.logMismatches(this.compare.add('own', realtimeKeys(payload)))
      return
    }
    if (this.mode !== 'feed' || this.isDuplicate(payload)) return
    this.delivered++
    this.deliver(payload)
  }

  // Alle Ereignisse des Frames schon geliefert? Merkt sie sich dabei.
  private isDuplicate(payload: string): boolean {
    const keys = realtimeKeys(payload)
    if (keys.length === 0) return false
    const t = Date.now()
    for (const [k, at] of this.seen) if (t - at > DEDUPE_FOR) this.seen.delete(k)
    const dup = keys.every((k) => this.seen.has(k.key))
    for (const k of keys) this.seen.set(k.key, t)
    return dup
  }

  debug(): RealtimeDebug {
    return { mode: this.mode, up: !!this.client?.up, ...this.compare.totals, webFrames: this.engine.wsFrames, delivered: this.delivered }
  }

  stop(): void {
    this.mode = 'off'
    this.halt()
  }

  private launch(): void {
    const tokens = this.engine.tokens
    const client = new TrouterClient({
      epid: this.epid,
      skypeToken: () => tokens.skype(),
      spacesToken: () => tokens.findBearer(SPACES_HOST),
      clientVersion: () => tokens.clientVersion,
      http: async (url, init) => {
        const res = await this.engine.request('other', url, {
          method: init.method,
          headers: init.headers,
          body: init.body,
          raw: true,
          bare: true,
          timeout: 20_000
        })
        return { status: res.status, text: await res.text().catch(() => '') }
      },
      socket: (url, headers) => openSocket(url, headers),
      onPayload: (p) => this.fromOwn(p),
      onGap: () => {
        if (this.mode === 'feed') this.gap()
      },
      log: (line) => log.info(`[${this.accountId}] ${line}`),
      userAgent: chromeUserAgent()
    })
    this.client = client
    powerMonitor.on('suspend', this.onSuspend)
    powerMonitor.on('resume', this.onResume)
    clearInterval(this.tick)
    this.tick = setInterval(() => this.onTick(), TICK)
    client.start()
  }

  private halt(): void {
    clearInterval(this.tick)
    this.tick = undefined
    powerMonitor.off('suspend', this.onSuspend)
    powerMonitor.off('resume', this.onResume)
    const client = this.client
    this.client = undefined
    if (client) {
      this.summary(client.takeStats())
      const p = client.stop().finally(() => pendingStops.delete(p))
      pendingStops.add(p)
    }
  }

  private onTick(): void {
    const client = this.client
    if (!client) return
    // Wartet der Client auf Tokens, die inzwischen da sind?
    client.tokensChanged()
    if (this.mode === 'shadow') this.logMismatches(this.compare.expire())
    if (Date.now() - this.summaryAt >= SUMMARY_EVERY) {
      this.summary(client.takeStats())
      this.summaryAt = Date.now()
      this.detailLines = 0
    }
  }

  private summary(c: ClientStats): void {
    const minutes = Math.max(1, Math.round((Date.now() - this.summaryAt) / 60_000))
    const fails = Object.entries(c.failures).map(([k, n]) => `${k} ${n}`).join(', ') || 'keine'
    log.info(
      `[${this.accountId}] Trouter ${minutes} min (${this.mode}): registriert ${c.upSeconds} s, Verbindungen ${c.connects}, Abbrüche ${c.drops}, Wechsel ${c.swaps}, ` +
        `Fehler ${fails}, Anfragen ${c.requests}, Chat-Ereignisse ${c.payloads}, doppelt ${c.duplicates}, Registrierungen ${c.registrations}, Web-Frames gesamt ${this.engine.wsFrames}`
    )
    if (this.mode === 'shadow') log.info(`[${this.accountId}] ${summaryLine(this.compare.take(), minutes)}`)
  }

  private logMismatches(list: { source: 'web' | 'own'; kind: string }[]): void {
    for (const m of list) this.detail(`Trouter-Abweichung: ${m.kind} nur ${m.source === 'web' ? 'über die Web-App' : 'über den eigenen Client'}`)
  }

  private detail(line: string): void {
    if (this.detailLines >= MAX_DETAIL_LINES) return
    this.detailLines++
    log.info(`[${this.accountId}] ${line}${this.detailLines === MAX_DETAIL_LINES ? ' (weitere bis zur nächsten Zusammenfassung nicht im Log)' : ''}`)
  }
}

// WebSocket von Node im Hauptprozess. Kopfzeilen beim Aufbau kann der eingebaute Client von Node (undici),
// der im Browser nicht.
function openSocket(url: string, headers: Record<string, string>): SocketLike {
  const Ctor = (globalThis as unknown as { WebSocket?: new (url: string, init?: unknown) => SocketLike }).WebSocket
  if (!Ctor) throw new Error('WebSocket fehlt')
  return new Ctor(url, { headers })
}
