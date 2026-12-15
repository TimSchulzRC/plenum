// MCP von überall, Seite des Geräts: Plenum beantwortet Aufrufe, die über den Plenum-Server kommen
// (convex/mcpRelay.ts). Die Instanz baut die Verbindung selbst auf (das Abo von Plenum Sync), einen
// offenen Port braucht sie nicht. Jeder Aufruf läuft durch dieselben Werkzeuge wie beim lokalen
// MCP-Server, mit denselben Rechten.
//
// Ohne Electron-Abhängigkeiten, damit `pnpm test` und Beweisskripte die Klasse direkt nutzen können.
import { createHash, randomBytes } from 'node:crypto'
import type { ConvexClient } from 'convex/browser'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { HEARTBEAT_MS, INLINE_RESULT_BYTES, MAX_RESULT_BYTES, REACHABLE_MS, UNAVAILABLE, secretId } from '../../../convex/mcpRelayLib'
import { t } from '@shared/i18n'
import type { McpRemoteDevice, McpRemoteInfo } from '@shared/mcp'
import type { McpProtocol, RequestInfo } from './protocol'

export interface RemoteConnection {
  client: ConvexClient
  deviceId: string
  userId: string
}

// Das Geheimnis kennt nur das Gerät, das es erzeugt hat. Gehört zu einem Plenum-Konto.
export interface StoredRemoteSecret {
  userId: string
  secret: string
  // Das bisherige, solange nicht sicher ist, dass der Server das neue kennt (neue Adresse ohne Verbindung,
  // App beendet, bevor der Server bestätigt hat)
  previous?: string
}

export interface RemoteMcpDeps {
  // Site-Adresse des Plenum-Servers (….convex.site), null ohne Server im Build
  siteUrl: string | null
  protocol: McpProtocol
  // Läuft ohne Oberfläche (Headless-Client): bekommt Aufrufe vor Geräten mit Oberfläche
  headless: boolean
  // Schalter „Dieses Gerät beantwortet Aufrufe“
  answers(): boolean
  signedIn(): boolean
  loadSecret(): StoredRemoteSecret | undefined
  saveSecret(secret: StoredRemoteSecret | undefined): void
  emit(info: McpRemoteInfo): void
  log: { info(...args: unknown[]): void; warn(...args: unknown[]): void }
  now?: () => number
}

interface Config {
  enabled: boolean
  secretId: string | null
}

interface DeviceRow {
  deviceId: string
  name: string
  platform: string
  headless: boolean
  answers: boolean
  seenAt: number
}

const hash = (secret: string) => createHash('sha256').update(secret).digest('hex')

// Für das Log: Methoden und Werkzeugnamen, nie Argumente
export function describeCall(body: unknown): string {
  const list = Array.isArray(body) ? body : [body]
  const names = list.map((m) => {
    const msg = m as { method?: unknown; params?: { name?: unknown } } | null
    const method = typeof msg?.method === 'string' ? msg.method : '?'
    const tool = method === 'tools/call' && typeof msg?.params?.name === 'string' ? ` ${msg.params.name.slice(0, 60)}` : ''
    return method + tool
  })
  const shown = [...new Set(names)].slice(0, 3).join(', ')
  return list.length > 1 ? `${list.length} Anfragen (${shown})` : shown
}

// Zu große Antwort: Statt des Ergebnisses ein Fehler je Anfrage, damit der Agent weiß, was los ist
export function tooLargeResponse(out: unknown, bytes: number): unknown {
  const mb = (n: number) => (n / 1024 / 1024).toFixed(1).replace(/\.0$/, '')
  const message = `Das Ergebnis ist mit ${mb(bytes)} MB zu groß für den Fernzugriff über den Plenum-Server (höchstens ${mb(MAX_RESULT_BYTES)} MB). Frag weniger auf einmal ab, etwa mit einem kleineren limit, oder lies die Datei auf dem Gerät.`
  const one = (r: unknown) => ({ jsonrpc: '2.0', id: (r as { id?: unknown })?.id ?? null, error: { code: UNAVAILABLE, message } })
  return Array.isArray(out) ? out.map(one) : one(out)
}

export class RemoteMcp {
  private conn?: RemoteConnection
  private config?: Config
  private unsupported = false
  private error?: string
  private unsubConfig?: () => void
  private unsubPending?: () => void
  private unsubDevices?: () => void
  private heartbeat?: NodeJS.Timeout
  private refreshTimer?: NodeJS.Timeout
  private replacing?: Promise<void>
  // Weist zurück, sobald die Verbindung wechselt oder abbricht. ConvexClient.close() lässt offene Mutationen
  // sonst für immer offen.
  private lost?: { promise: Promise<never>; reject: (e: Error) => void }
  private answering = false
  private watching = false
  private devices?: DeviceRow[]
  private readonly inflight = new Set<string>()
  // Gerade erzeugt, noch nicht bestätigt: verhindert, dass das Abo kurz „anderes Gerät“ meldet
  private stored?: StoredRemoteSecret | null

  private readonly deps: RemoteMcpDeps

  constructor(deps: RemoteMcpDeps) {
    this.deps = deps
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  // Plenum Sync hat sich verbunden (nach me:hello) oder die Verbindung ist weg
  attach(conn: RemoteConnection | null): void {
    if (conn && this.conn && conn.client === this.conn.client) return
    this.detach()
    this.conn = conn ?? undefined
    if (conn) {
      let reject: (e: Error) => void = () => undefined
      const promise = new Promise<never>((_, r) => (reject = r))
      promise.catch(() => undefined)
      this.lost = { promise, reject }
      const sub = conn.client.onUpdate(
        api.mcpRelay.config,
        {},
        (config) => {
          if (this.conn !== conn) return
          this.unsupported = false
          this.error = undefined
          this.config = config ?? { enabled: false, secretId: null }
          this.update()
        },
        (e) => {
          if (this.conn !== conn) return
          // Server ohne diese Funktionen (älterer Stand): kein Fehler der App
          this.unsupported = /could not find/i.test(e.message)
          if (!this.unsupported) this.deps.log.warn('[mcp-remote] Abo fehlgeschlagen', e.message)
          this.error = this.unsupported ? undefined : e.message
          this.config = undefined
          this.update()
        }
      )
      this.unsubConfig = () => sub()
      if (this.watching) this.subscribeDevices()
    }
    this.emit()
  }

  private detach(): void {
    this.lost?.reject(new Error(t('Die Verbindung zum Plenum-Server ist abgebrochen. Versuch es noch einmal.')))
    this.lost = undefined
    this.unsubConfig?.()
    this.unsubConfig = undefined
    this.unsubDevices?.()
    this.unsubDevices = undefined
    this.stopAnswering(false)
    this.conn = undefined
    this.config = undefined
    this.devices = undefined
    this.unsupported = false
    this.error = undefined
  }

  // Abmelden von Plenum Sync: Das Geheimnis gehört zum Konto und bleibt nicht auf dem Gerät
  async signedOut(): Promise<void> {
    await this.stop()
    this.stored = null
    this.deps.saveSecret(undefined)
    this.emit()
  }

  // Beim Beenden oder Abmelden: dem Server sagen, dass hier niemand mehr antwortet. Höchstens 1,5 s.
  async stop(): Promise<void> {
    const conn = this.conn
    const was = this.answering
    this.detach()
    if (conn && was) {
      await Promise.race([this.announceWith(conn, false), new Promise((r) => setTimeout(r, 1_500))])
    }
  }

  // Schalter oder Anmeldung geändert
  refresh(): void {
    this.update()
  }

  // Die Einstellungen zeigen die Geräte, solange sie offen sind
  watchDevices(on: boolean): void {
    if (on === this.watching) return
    this.watching = on
    clearInterval(this.refreshTimer)
    this.refreshTimer = undefined
    if (on) {
      this.subscribeDevices()
      // Erreichbar oder nicht hängt an der Uhr: alle 20 s neu ausrechnen
      this.refreshTimer = setInterval(() => this.emit(), 20_000)
    } else {
      this.unsubDevices?.()
      this.unsubDevices = undefined
      this.devices = undefined
    }
    this.emit()
  }

  private subscribeDevices(): void {
    const conn = this.conn
    if (!conn || this.unsubDevices) return
    const sub = conn.client.onUpdate(
      api.mcpRelay.devices,
      {},
      (list) => {
        if (this.conn !== conn) return
        this.devices = list ?? []
        this.emit()
      },
      () => undefined
    )
    this.unsubDevices = () => sub()
  }

  // ---------- Adresse ----------

  async enable(): Promise<McpRemoteInfo> {
    const conn = this.requireConn()
    // Schon ein Geheimnis da (auch von einem anderen Gerät): dieselbe Adresse wieder an
    if (this.config?.secretId) await this.untilLost(conn.client.mutation(api.mcpRelay.setEnabled, { enabled: true }))
    else await this.newSecret(conn)
    return this.info()
  }

  async disable(): Promise<McpRemoteInfo> {
    const conn = this.requireConn()
    await this.untilLost(conn.client.mutation(api.mcpRelay.setEnabled, { enabled: false }))
    return this.info()
  }

  // Neue Adresse: Die alte antwortet danach mit 404
  async rotate(): Promise<McpRemoteInfo> {
    await this.newSecret(this.requireConn())
    return this.info()
  }

  // Erst auf dem Gerät speichern, mit dem bisherigen daneben, dann am Server tauschen: Geht das Speichern
  // nicht (kein Schlüsselbund, Platte voll), bleibt alles, wie es war. Kommt die Änderung nicht beim Server
  // an, findet secret() weiter das bisherige, auch nach einem Neustart.
  private newSecret(conn: RemoteConnection): Promise<void> {
    // Nur eine neue Adresse zur Zeit: Eine zweite würde das noch unbestätigte Geheimnis der ersten überschreiben
    this.replacing ??= this.replaceSecret(conn).finally(() => (this.replacing = undefined))
    return this.replacing
  }

  private async replaceSecret(conn: RemoteConnection): Promise<void> {
    const secret = randomBytes(32).toString('base64url')
    const entry: StoredRemoteSecret = { userId: conn.userId, secret, previous: this.secret() }
    this.deps.saveSecret(entry)
    this.stored = entry
    const { secretId: id } = await this.untilLost(conn.client.mutation(api.mcpRelay.setSecret, { hash: hash(secret) }))
    // Das Abo kann später kommen als die Antwort
    this.config = { enabled: true, secretId: id }
    this.update()
  }

  // Aktionen aus den Einstellungen: Bricht die Verbindung ab, kommt ein Fehler statt ewigen Wartens
  private untilLost<T>(run: Promise<T>): Promise<T> {
    return this.lost ? Promise.race([run, this.lost.promise]) : run
  }

  private requireConn(): RemoteConnection {
    if (!this.conn) throw new Error(this.deps.signedIn() ? t('Noch nicht mit dem Plenum-Server verbunden.') : t('Dafür musst du bei Plenum Sync angemeldet sein.'))
    if (this.unsupported) throw new Error(t('Der Plenum-Server kennt den Fernzugriff noch nicht.'))
    return this.conn
  }

  // Gespeichertes Geheimnis, beim ersten Bedarf von der Platte
  private storedSecret(): StoredRemoteSecret | null {
    if (this.stored === undefined) {
      try {
        this.stored = this.deps.loadSecret() ?? null
      } catch (e) {
        this.deps.log.warn('[mcp-remote] Geheimnis nicht lesbar', (e as Error).message)
        this.stored = null
      }
    }
    return this.stored
  }

  // Das gültige Geheimnis, wenn dieses Gerät es kennt
  private secret(): string | undefined {
    const conn = this.conn
    const id = this.config?.secretId
    const s = this.storedSecret()
    if (!conn || !id || s?.userId !== conn.userId) return undefined
    return [s.secret, s.previous].find((x) => x && secretId(hash(x)) === id)
  }

  // ---------- Aufrufe beantworten ----------

  private update(): void {
    const want = !!this.conn && !!this.config?.enabled && this.deps.answers() && !this.unsupported
    if (want && !this.answering) this.startAnswering()
    else if (!want && this.answering) this.stopAnswering(true)
    this.emit()
  }

  private startAnswering(): void {
    const conn = this.conn
    if (!conn) return
    this.answering = true
    void this.announceWith(conn, true)
    this.heartbeat = setInterval(() => void this.announceWith(conn, true), HEARTBEAT_MS)
    // Nach einem Verbindungsabbruch gleich melden: Hat der Server das Gerät inzwischen als nicht erreichbar
    // markiert (Aufruf nicht übernommen), wäre es sonst bis zum nächsten Lebenszeichen außen vor.
    let connections = conn.client.connectionState().connectionCount
    const unsubConnection = conn.client.subscribeToConnectionState((state) => {
      if (state.connectionCount === connections) return
      connections = state.connectionCount
      if (this.conn === conn && this.answering) void this.announceWith(conn, true)
    })
    const sub = conn.client.onUpdate(
      api.mcpRelay.pending,
      { deviceId: conn.deviceId },
      (ids) => {
        if (this.conn !== conn || !this.answering) return
        for (const id of ids) void this.handle(conn, id)
      },
      (e) => this.deps.log.warn('[mcp-remote] Abo der Aufrufe fehlgeschlagen', e.message)
    )
    this.unsubPending = () => {
      sub()
      unsubConnection()
    }
    this.deps.log.info('[mcp-remote] beantwortet Aufrufe über den Plenum-Server')
  }

  private stopAnswering(announce: boolean): void {
    clearInterval(this.heartbeat)
    this.heartbeat = undefined
    this.unsubPending?.()
    this.unsubPending = undefined
    if (!this.answering) return
    this.answering = false
    this.deps.log.info('[mcp-remote] beantwortet keine Aufrufe mehr')
    if (announce && this.conn) void this.announceWith(this.conn, false)
  }

  private async announceWith(conn: RemoteConnection, answers: boolean): Promise<void> {
    try {
      await conn.client.mutation(api.mcpRelay.announce, { deviceId: conn.deviceId, answers, headless: this.deps.headless })
    } catch (e) {
      this.deps.log.warn('[mcp-remote] Lebenszeichen fehlgeschlagen', (e as Error).message)
    }
  }

  private async handle(conn: RemoteConnection, callId: Id<'mcpCalls'>): Promise<void> {
    if (this.inflight.has(callId)) return
    this.inflight.add(callId)
    try {
      const claimed = await conn.client.mutation(api.mcpRelay.claim, { callId, deviceId: conn.deviceId })
      if (!claimed) return
      const started = Date.now()
      let out: unknown
      let what = '?'
      try {
        const body = JSON.parse(claimed.body)
        what = describeCall(body)
        out = await this.deps.protocol.handle(body, { ...(claimed.client as RequestInfo), remote: true })
      } catch (e) {
        this.deps.log.warn('[mcp-remote] Aufruf fehlgeschlagen', (e as Error).message)
        out = { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Interner Fehler' } }
      }
      if (out === null) {
        await conn.client.mutation(api.mcpRelay.finish, { callId, deviceId: conn.deviceId, empty: true })
        this.deps.log.info(`[mcp-remote] ${what} beantwortet (${Date.now() - started} ms)`)
        return
      }
      let body = JSON.stringify(out)
      let bytes = Buffer.byteLength(body)
      if (bytes > MAX_RESULT_BYTES) {
        this.deps.log.warn(`[mcp-remote] Ergebnis zu groß (${bytes} Bytes)`)
        body = JSON.stringify(tooLargeResponse(out, bytes))
        bytes = Buffer.byteLength(body)
      }
      const inline = bytes <= INLINE_RESULT_BYTES
      await conn.client.mutation(api.mcpRelay.finish, { callId, deviceId: conn.deviceId, body })
      this.deps.log.info(`[mcp-remote] ${what} beantwortet (${Date.now() - started} ms, ${Math.round(bytes / 1024)} KB${inline ? '' : ' über den Dateispeicher'})`)
    } catch (e) {
      this.deps.log.warn('[mcp-remote] Antwort nicht zurückgeschrieben', (e as Error).message)
    } finally {
      this.inflight.delete(callId)
    }
  }

  // ---------- Zustand ----------

  info(): McpRemoteInfo {
    const site = this.deps.siteUrl
    const enabled = !!this.config?.enabled
    const secret = enabled ? this.secret() : undefined
    const status: McpRemoteInfo['status'] = !site
      ? 'unavailable'
      : !this.deps.signedIn()
        ? 'signed-out'
        : !this.conn || (!this.config && !this.unsupported && !this.error)
          ? 'connecting'
          : this.unsupported
            ? 'unsupported'
            : 'ready'
    const now = this.now()
    const devices: McpRemoteDevice[] | undefined = this.devices?.map((d) => ({
      id: d.deviceId,
      name: d.name,
      platform: d.platform,
      headless: d.headless,
      answers: d.answers,
      reachable: d.answers && !!d.seenAt && now - d.seenAt < REACHABLE_MS,
      self: d.deviceId === this.conn?.deviceId
    }))
    return {
      status,
      enabled,
      url: secret && site ? `${site}/mcp/${secret}` : undefined,
      endpoint: site ? `${site}/mcp` : undefined,
      secret,
      foreign: enabled && !secret,
      answers: this.deps.answers(),
      answering: this.answering,
      devices,
      error: this.error
    }
  }

  private emit(): void {
    this.deps.emit(this.info())
  }
}
