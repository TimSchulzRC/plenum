// Lebenszeichen des Geräts beim Plenum-Server: Darüber weiß der Server, welches Gerät Aufrufe der iPhone-App
// und von MCP von überall beantworten kann, und mit welchen Konten. Eine Stelle für beides, damit sich zwei
// Lebenszeichen nicht gegenseitig überschreiben.
//
// Das Gerät meldet sich, solange es bei Plenum Sync angemeldet ist und der Schalter „Dieses Gerät beantwortet
// Aufrufe“ an ist: beim Verbinden, alle HEARTBEAT_MS, nach einem Verbindungsabbruch und sobald sich die
// angemeldeten Konten ändern. Beim Ausschalten, Abmelden und Beenden meldet es sich ab.
//
// Ohne Electron-Abhängigkeiten, damit `pnpm test` die Klasse direkt nutzt.
import { api } from '../../../convex/_generated/api'
import { HEARTBEAT_MS } from '../../../convex/mcpRelayLib'
import { PHONE_API_VERSION } from '@shared/phone/api'
import type { RemoteConnection } from '../mcp/remote'

export interface PresenceDeps {
  // Läuft ohne Oberfläche (Headless-Client): bekommt Aufrufe vor Geräten mit Oberfläche
  headless: boolean
  // Schalter „Dieses Gerät beantwortet Aufrufe“
  answers(): boolean
  // Schlüssel der Konten, die gerade angemeldet sind (sortiert)
  accounts(): string[]
  log: { info(...args: unknown[]): void; warn(...args: unknown[]): void }
}

// phone: phone:announce mit Konten. legacy: älterer Server ohne iPhone-App, nur mcpRelay:announce.
// none: Server kennt beides nicht.
type Mode = 'phone' | 'legacy' | 'none'

const missing = (e: unknown) => /could not find/i.test((e as Error)?.message ?? '')

export class DevicePresence {
  private conn?: RemoteConnection
  private timer?: NodeJS.Timeout
  private unsubConnection?: () => void
  private announcing = false
  private mode: Mode = 'phone'
  // Zuletzt gemeldete Konten: Ändern sie sich, gleich neu melden
  private sent?: string
  private lastError?: string
  private readonly deps: PresenceDeps

  constructor(deps: PresenceDeps) {
    this.deps = deps
  }

  // Meldet das Gerät gerade, dass es antwortet?
  get active(): boolean {
    return this.announcing
  }

  // Plenum Sync hat sich verbunden oder die Verbindung ist weg
  attach(conn: RemoteConnection | null): void {
    if (conn && this.conn && conn.client === this.conn.client) return
    this.halt()
    this.conn = conn ?? undefined
    // Neuer Server-Stand möglich (anderes Konto, Update): wieder mit phone:announce versuchen
    this.mode = 'phone'
    this.update()
  }

  // Schalter oder Konten geändert
  refresh(): void {
    this.update()
  }

  // Beim Beenden oder Abmelden: dem Server sagen, dass hier niemand mehr antwortet. Höchstens 1,5 s.
  async stop(): Promise<void> {
    const conn = this.conn
    const was = this.announcing
    this.halt()
    this.conn = undefined
    if (conn && was) await Promise.race([this.announce(conn, false), new Promise((r) => setTimeout(r, 1_500))])
  }

  private update(): void {
    const conn = this.conn
    const want = !!conn && this.deps.answers() && this.mode !== 'none'
    if (want && conn && !this.announcing) this.start(conn)
    else if (want && conn && this.sent !== this.deps.accounts().join('\n')) void this.announce(conn, true)
    else if (!want && this.announcing) {
      this.halt()
      if (conn) void this.announce(conn, false)
    }
  }

  private start(conn: RemoteConnection): void {
    this.announcing = true
    void this.announce(conn, true)
    this.timer = setInterval(() => void this.announce(conn, true), HEARTBEAT_MS)
    // Nach einem Verbindungsabbruch gleich melden: Hat der Server das Gerät inzwischen als nicht erreichbar
    // markiert (Aufruf nicht übernommen), wäre es sonst bis zum nächsten Lebenszeichen außen vor.
    let connections = conn.client.connectionState().connectionCount
    this.unsubConnection = conn.client.subscribeToConnectionState((state) => {
      if (state.connectionCount === connections) return
      connections = state.connectionCount
      if (this.conn === conn && this.announcing) void this.announce(conn, true)
    })
    this.deps.log.info('[presence] meldet sich beim Plenum-Server als erreichbar')
  }

  private halt(): void {
    clearInterval(this.timer)
    this.timer = undefined
    this.unsubConnection?.()
    this.unsubConnection = undefined
    this.sent = undefined
    if (this.announcing) this.deps.log.info('[presence] meldet sich nicht mehr')
    this.announcing = false
  }

  private async announce(conn: RemoteConnection, answers: boolean): Promise<void> {
    const accounts = answers ? this.deps.accounts() : []
    if (answers) this.sent = accounts.join('\n')
    const base = { deviceId: conn.deviceId, answers, headless: this.deps.headless }
    try {
      if (this.mode === 'phone') {
        try {
          await conn.client.mutation(api.phone.announce, { ...base, api: PHONE_API_VERSION, accounts })
          this.lastError = undefined
          return
        } catch (e) {
          if (!missing(e)) throw e
          this.mode = 'legacy'
          this.deps.log.info('[presence] Server ohne iPhone-App, nur MCP von überall')
        }
      }
      if (this.mode === 'legacy') {
        try {
          await conn.client.mutation(api.mcpRelay.announce, base)
          this.lastError = undefined
        } catch (e) {
          if (!missing(e)) throw e
          this.mode = 'none'
          this.halt()
          this.deps.log.info('[presence] Server ohne Vermittlung, kein Lebenszeichen')
        }
      }
    } catch (e) {
      // Höchstens einmal je Fehler, sonst jede Minute dieselbe Zeile, solange der Server streikt
      const text = (e as Error).message
      if (text !== this.lastError) this.deps.log.warn('[presence] Lebenszeichen fehlgeschlagen', text)
      this.lastError = text
    }
  }
}
