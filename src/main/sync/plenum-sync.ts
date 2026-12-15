// Plenum-Konto: optionale Anmeldung am Plenum-Server, danach gleicht die App Konten und Einstellungen
// mit dem Server ab (Logik in src/shared/sync, Server in convex/). Ohne Anmeldung läuft alles wie
// bisher nur auf dem Gerät.
//
// Dateien im Datenordner:
// - plenum-account.json: Adresse, Nutzer-ID und Sitzungstoken (mit safeStorage verschlüsselt), nur für
//   den Benutzer lesbar
// - plenum-sync.json: letzter gemeinsamer Stand mit dem Server und lokale Änderungen, die noch nicht
//   angekommen sind
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConvexClient, ConvexHttpClient } from 'convex/browser'
import { ConvexError } from 'convex/values'
import { api } from '../../../convex/_generated/api'
import { t } from '@shared/i18n'
import type { AppSettings } from '@shared/types'
import {
  knownAfterFailedUpload,
  localAccounts,
  reconcileAccounts,
  type ICloudRecordLike,
  type KnownAccounts,
  type LocalAccount,
  type MicrosoftRecordLike,
  type ServerAccount,
  type SyncedAccountData
} from '@shared/sync/accounts'
import { confirmSettings, localEntries, noteLocalSettings, reconcileSettings, type AccountKeys, type SettingRow, type SettingsSyncState } from '@shared/sync/settings'
import type { PlenumAccountState } from '@shared/sync/state'
import { ServerAuth, ServerAuthError, type ServerEndpoints } from './server-auth'

// Was der Hauptprozess dem Abgleich gibt: lesen und ändern der lokalen Konten und Einstellungen
export interface SyncHost {
  microsoftRecords(): MicrosoftRecordLike[]
  icloudRecords(): ICloudRecordLike[]
  settings(): AppSettings
  // Konten von anderen Geräten anlegen. Microsoft-Konten warten dann auf die Anmeldung, iCloud-Konten
  // auf das Passwort.
  addAccounts(list: { key: string; data: SyncedAccountData }[]): void
  // Auf einem anderen Gerät entfernt. Muss die Konten sofort aus den Listen nehmen (aufräumen darf später).
  removeAccounts(localIds: string[]): void
  patchSettings(patch: Partial<AppSettings>): void
}

export interface Secrets {
  available(): boolean
  encrypt(text: string): string
  decrypt(data: string): string
}

export interface SyncDeps {
  dir: string
  server: ServerEndpoints | null
  host: SyncHost
  secrets: Secrets
  device: { name: string; platform: string; appVersion: string }
  emit(state: PlenumAccountState): void
  log: { info(...args: unknown[]): void; warn(...args: unknown[]): void }
  fetch?: (url: string, init?: RequestInit) => Promise<Response>
  // Angemeldet und verbunden (nach me:hello) oder getrennt. Weitere Abos nutzen dieselbe Verbindung
  // (MCP von überall, src/main/mcp/remote.ts).
  connection?(conn: SyncConnection | null): void
  // Vor dem Abmelden, solange die Verbindung noch steht. Höchstens zwei Sekunden.
  beforeSignOut?(): Promise<void>
}

export interface SyncConnection {
  client: ConvexClient
  deviceId: string
  userId: string
}

interface StoredAccount {
  server: string
  email: string
  userId: string
  token: string
  deviceId: string
}

interface StoredSync {
  userId: string
  accounts: KnownAccounts
  settings: SettingsSyncState
}

interface ServerState {
  accounts: ServerAccount[]
  settings: SettingRow[]
}

// Version der Server-Funktionen, die diese App versteht (API_VERSION in convex/lib.ts)
const API_VERSION = 1

class VersionError extends Error {
  readonly appTooOld: boolean

  constructor(server: number) {
    super(`API-Version ${server}, App ${API_VERSION}`)
    this.appTooOld = server > API_VERSION
  }
}

const ACCOUNT_FILE = 'plenum-account.json'
const SYNC_FILE = 'plenum-sync.json'
const CHUNK = 100
const RETRY_MS = 30_000
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export class PlenumSync {
  private state: PlenumAccountState
  private auth?: ServerAuth
  private account?: { email: string; userId: string; session: string; deviceId: string }
  private sync: StoredSync = emptySync('')
  private client?: ConvexClient
  private unsubscribe?: () => void
  private unwatchConnection?: () => void
  private serverState?: ServerState
  private running?: Promise<void>
  private again = false
  private timer?: NodeJS.Timeout
  private retryTimer?: NodeJS.Timeout
  // Neu verbinden, wenn der Client die Anmeldung aufgegeben hat. Getrennt von retryTimer, den ein
  // Fehler beim Abgleich sonst überschreibt.
  private authTimer?: NodeJS.Timeout
  private online = false
  private syncing = false
  private lastSyncedAt?: number
  // Ein Lauf hat geändert, was er selbst ausgelöst hat: kein neuer Abgleich deswegen
  private applying = false
  // Letzter Abgleich gescheitert: Status bleibt 'error' bis zum nächsten Versuch
  private failed = false

  private readonly deps: SyncDeps

  constructor(deps: SyncDeps) {
    this.deps = deps
    this.state = { status: deps.server ? 'signed-out' : 'unavailable' }
    if (deps.server) this.auth = new ServerAuth(deps.server, deps.fetch)
  }

  get current(): PlenumAccountState {
    return this.state
  }

  get signedIn(): boolean {
    return !!this.account
  }

  start(): void {
    if (!this.deps.server) return
    const stored = this.readJson<StoredAccount>(ACCOUNT_FILE)
    if (!stored) return
    if (stored.server !== this.deps.server.url) {
      // Andere Server-Adresse (anderer Build): Die Sitzung gehört zum alten Server
      this.deps.log.info('Plenum-Konto: anderer Server, Anmeldung verworfen')
      this.clearFiles()
      return
    }
    let session: string
    try {
      session = this.deps.secrets.decrypt(stored.token)
    } catch {
      this.deps.log.warn('Plenum-Konto: Sitzung nicht lesbar, bitte neu anmelden')
      this.clearFiles()
      return
    }
    this.account = { email: stored.email, userId: stored.userId, session, deviceId: stored.deviceId }
    this.sync = this.loadSync(stored.userId)
    this.connect()
  }

  async requestCode(emailRaw: string): Promise<void> {
    const email = emailRaw.trim().toLowerCase()
    if (!this.auth) throw new Error(t('Kein Plenum-Server eingerichtet.'))
    if (!EMAIL.test(email)) throw new Error(t('Bitte gib eine gültige Mailadresse ein.'))
    try {
      await this.checkServer()
      await this.auth.requestCode(email)
    } catch (e) {
      throw new Error(this.message(e))
    }
    this.set({ status: 'code-sent', pendingEmail: email })
  }

  cancelCode(): void {
    if (this.state.status === 'code-sent') this.set({ status: 'signed-out' })
  }

  async verifyCode(emailRaw: string, codeRaw: string): Promise<void> {
    const email = emailRaw.trim().toLowerCase()
    const code = codeRaw.replace(/\s+/g, '')
    if (!this.auth || !this.deps.server) throw new Error(t('Kein Plenum-Server eingerichtet.'))
    if (!/^\d{6}$/.test(code)) throw new Error(t('Der Code hat sechs Ziffern.'))
    if (!this.deps.secrets.available()) throw new Error(t('Die App kann die Anmeldung auf diesem Gerät nicht verschlüsselt speichern.'))
    let result: { token: string; userId: string; email: string }
    try {
      result = await this.auth.verifyCode(email, code)
    } catch (e) {
      throw new Error(this.message(e))
    }
    const previous = this.readJson<StoredAccount>(ACCOUNT_FILE)
    const deviceId = previous?.deviceId ?? randomUUID()
    this.account = { email: result.email, userId: result.userId, session: result.token, deviceId }
    this.writeJson(ACCOUNT_FILE, { server: this.deps.server.url, email: result.email, userId: result.userId, token: this.deps.secrets.encrypt(result.token), deviceId } satisfies StoredAccount)
    // Ein anderes Plenum-Konto als zuletzt: wie ein erster Abgleich, nichts wird entfernt
    this.sync = this.loadSync(result.userId)
    this.deps.log.info('Plenum-Konto angemeldet')
    this.connect()
  }

  async signOut(): Promise<void> {
    const account = this.account
    if (account && this.deps.beforeSignOut) {
      await Promise.race([this.deps.beforeSignOut().catch(() => undefined), new Promise((r) => setTimeout(r, 2_000))])
    }
    this.disconnect()
    this.account = undefined
    this.serverState = undefined
    this.failed = false
    this.syncing = false
    this.lastSyncedAt = undefined
    this.clearFiles()
    this.set({ status: this.deps.server ? 'signed-out' : 'unavailable' })
    this.deps.log.info('Plenum-Konto abgemeldet')
    if (account && this.auth) await this.auth.signOut(account.session).catch((e) => this.deps.log.warn('Plenum-Konto: Abmelden am Server fehlgeschlagen', (e as Error).message))
  }

  // Konten oder Einstellungen haben sich lokal geändert
  localChanged(): void {
    if (!this.account || this.applying) return
    // Vor dem ersten Abgleich ist `known` leer, dann merkt sich noteLocalSettings nichts
    this.sync = { ...this.sync, settings: noteLocalSettings(this.sync.settings, localEntries(this.deps.host.settings(), this.keys()), Date.now()) }
    this.saveSync()
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.schedule(), 400)
  }

  async stop(): Promise<void> {
    clearTimeout(this.timer)
    this.disconnect()
  }

  // ---------- Verbindung ----------

  // Vor dem Anmelden: passende Version, und kann der Server Codes senden? Fehler beim Senden selbst
  // erfährt die App nicht (Better Auth antwortet immer mit Erfolg).
  private async checkServer(): Promise<void> {
    const server = this.deps.server
    if (!server) return
    let info: { apiVersion: number; mail?: boolean }
    try {
      info = await new ConvexHttpClient(server.url, { skipConvexDeploymentUrlCheck: selfHosted(server.url) }).query(api.server.info, {})
    } catch (e) {
      throw new ServerAuthError('network', (e as Error).message)
    }
    if (info.apiVersion !== API_VERSION) throw new VersionError(info.apiVersion)
    if (info.mail === false) throw new ServerAuthError('mail', 'mail-not-configured')
  }

  private connect(): void {
    const server = this.deps.server
    if (!server || !this.account) return
    this.disconnect()
    this.set({ status: 'connecting', email: this.account.email })
    const client = new ConvexClient(server.url, { skipConvexDeploymentUrlCheck: selfHosted(server.url) })
    this.client = client
    client.setAuth(
      async () => {
        const account = this.account
        if (!account || !this.auth) return null
        try {
          const token = await this.auth.convexToken(account.session)
          if (token === null) {
            // Sitzung widerrufen oder abgelaufen
            setImmediate(() => void this.expired())
          }
          return token
        } catch (e) {
          this.deps.log.warn('Plenum-Konto: Token nicht abrufbar', (e as Error).message)
          return null
        }
      },
      (authenticated) => {
        if (authenticated) void this.hello(client)
        // Token nicht abrufbar (etwa offline beim Start): Der Client versucht es selbst nicht
        // noch einmal, deshalb später neu verbinden. Bei abgelaufener Sitzung ist account weg.
        else if (client === this.client && this.account) {
          clearTimeout(this.authTimer)
          this.authTimer = setTimeout(() => this.connect(), RETRY_MS)
        }
      }
    )
    this.unwatchConnection = client.subscribeToConnectionState((c) => {
      const online = c.isWebSocketConnected
      if (online === this.online) return
      this.online = online
      this.updateStatus()
    })
  }

  private async hello(client: ConvexClient): Promise<void> {
    if (client !== this.client || !this.account) return
    try {
      const { apiVersion } = await client.mutation(api.me.hello, { deviceId: this.account.deviceId, ...this.deps.device })
      if (apiVersion !== API_VERSION) throw new VersionError(apiVersion)
    } catch (e) {
      this.fail(e)
      return
    }
    if (client !== this.client || this.unsubscribe) return
    const sub = client.onUpdate(
      api.sync.state,
      {},
      (state) => {
        if (!state) return
        this.serverState = state
        this.schedule()
      },
      (e) => this.fail(e)
    )
    this.unsubscribe = () => sub()
    this.deps.connection?.({ client, deviceId: this.account.deviceId, userId: this.account.userId })
  }

  private disconnect(): void {
    clearTimeout(this.retryTimer)
    clearTimeout(this.authTimer)
    // Ein laufender Abgleich hängt am alten Client (close() beendet offene Mutationen nicht).
    // Er bricht nach seinem nächsten await ab, der nächste Abgleich wartet nicht auf ihn.
    this.running = undefined
    this.again = false
    this.syncing = false
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.unwatchConnection?.()
    this.unwatchConnection = undefined
    const client = this.client
    this.client = undefined
    this.online = false
    if (client) {
      this.deps.connection?.(null)
      void client.close().catch(() => undefined)
    }
  }

  private async expired(): Promise<void> {
    if (!this.account) return
    this.deps.log.warn('Plenum-Konto: Sitzung abgelaufen')
    const email = this.account.email
    await this.signOut()
    this.set({ status: 'signed-out', email, error: t('Die Anmeldung beim Plenum-Konto ist abgelaufen. Melde dich neu an.') })
  }

  // ---------- Abgleich ----------

  private schedule(): void {
    if (this.running) {
      this.again = true
      return
    }
    const client = this.client
    const run: Promise<void> = this.run()
      .catch((e) => {
        if (client === this.client) this.fail(e)
      })
      .finally(() => {
        if (this.running !== run) return
        this.running = undefined
        if (this.again) {
          this.again = false
          this.schedule()
        }
      })
    this.running = run
  }

  private async run(): Promise<void> {
    const client = this.client
    const server = this.serverState
    const account = this.account
    if (!client || !server || !account) return
    const host = this.deps.host

    // Konten
    const local = localAccounts(host.microsoftRecords(), host.icloudRecords())
    const plan = reconcileAccounts({ local, server: server.accounts, known: this.sync.accounts, now: Date.now() })
    if (plan.remove.length || plan.add.length) {
      this.deps.log.info(`Plenum-Konto: ${plan.add.length} Konten von anderen Geräten, ${plan.remove.length} entfernt`)
      this.applying = true
      try {
        if (plan.remove.length) host.removeAccounts(plan.remove)
        if (plan.add.length) host.addAccounts(plan.add)
      } finally {
        this.applying = false
      }
    }
    // Abgemeldet oder neu verbunden, während der Abgleich wartete: nichts mehr anfassen
    const stale = () => client !== this.client
    if (plan.upload.length) {
      this.setSyncing(true)
      try {
        for (let i = 0; i < plan.upload.length; i += CHUNK) {
          await client.mutation(api.sync.pushAccounts, { deviceId: account.deviceId, changes: plan.upload.slice(i, i + CHUNK) })
          if (stale()) return
        }
        this.sync = { ...this.sync, accounts: plan.known }
      } catch (e) {
        if (stale()) return
        this.sync = { ...this.sync, accounts: knownAfterFailedUpload(plan, this.sync.accounts) }
        this.saveSync()
        throw e
      }
    } else {
      this.sync = { ...this.sync, accounts: plan.known }
    }
    this.saveSync()

    // Einstellungen, mit den Konto-IDs nach dem Anlegen
    const settingsPlan = reconcileSettings({ settings: host.settings(), keys: this.keys(), server: server.settings, state: this.sync.settings, now: Date.now() })
    this.sync = { ...this.sync, settings: settingsPlan.state }
    this.saveSync()
    if (Object.keys(settingsPlan.patch).length) {
      this.applying = true
      try {
        host.patchSettings(settingsPlan.patch)
      } finally {
        this.applying = false
      }
    }
    if (settingsPlan.upload.length) {
      this.setSyncing(true)
      for (let i = 0; i < settingsPlan.upload.length; i += CHUNK) {
        const rows = settingsPlan.upload.slice(i, i + CHUNK)
        await client.mutation(api.sync.pushSettings, { deviceId: account.deviceId, changes: rows })
        if (stale()) return
        this.sync = { ...this.sync, settings: confirmSettings(this.sync.settings, rows) }
        this.saveSync()
      }
    }
    this.lastSyncedAt = Date.now()
    this.failed = false
    this.setSyncing(false)
  }

  private keys(): AccountKeys {
    const local: LocalAccount[] = localAccounts(this.deps.host.microsoftRecords(), this.deps.host.icloudRecords())
    const byLocal = new Map(local.map((a) => [a.localId, a.key]))
    const byKey = new Map(local.map((a) => [a.key, a.localId]))
    return { keyOf: (id) => byLocal.get(id), localOf: (key) => byKey.get(key) }
  }

  // ---------- Status ----------

  private setSyncing(on: boolean): void {
    this.syncing = on
    this.updateStatus()
  }

  private updateStatus(): void {
    if (!this.account || this.failed) return
    const status = !this.online ? (this.serverState ? 'offline' : 'connecting') : this.syncing ? 'syncing' : this.serverState ? 'synced' : 'connecting'
    this.set({ status, email: this.account.email, lastSyncedAt: this.lastSyncedAt })
  }

  private fail(e: unknown): void {
    const text = this.message(e)
    this.deps.log.warn('Plenum-Konto: Abgleich fehlgeschlagen', e instanceof Error ? e.message : String(e))
    this.syncing = false
    if (!this.account) return
    this.failed = true
    this.set({ status: 'error', email: this.account.email, lastSyncedAt: this.lastSyncedAt, error: text })
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => {
      this.failed = false
      this.updateStatus()
      // Ohne Abo ist schon die Anmeldung am Server gescheitert
      if (this.client && !this.unsubscribe) void this.hello(this.client)
      else this.schedule()
    }, RETRY_MS)
  }

  private message(e: unknown): string {
    if (e instanceof ServerAuthError) {
      switch (e.kind) {
        case 'invalid-code':
          return t('Der Code stimmt nicht.')
        case 'expired':
          return t('Der Code ist abgelaufen. Fordere einen neuen an.')
        case 'too-many':
          return t('Zu viele Versuche. Warte eine Minute und versuche es dann noch einmal.')
        case 'mail':
          return t('Der Server kann gerade keine Mails senden.')
        case 'network':
          return t('Der Plenum-Server ist nicht erreichbar.')
        default:
          return t('Der Plenum-Server hat die Anfrage abgelehnt ({reason}).', { reason: e.message })
      }
    }
    if (e instanceof VersionError) {
      return e.appTooOld ? t('Diese Plenum-Version ist zu alt für den Server. Bitte aktualisiere die App.') : t('Der Plenum-Server ist älter als diese App und braucht ein Update.')
    }
    if (e instanceof ConvexError) {
      const code = String(e.data)
      if (code === 'too-many-accounts') return t('Auf dem Server sind schon zu viele Konten gespeichert.')
      return t('Der Plenum-Server hat die Anfrage abgelehnt ({reason}).', { reason: code })
    }
    return t('Abgleich mit dem Plenum-Server fehlgeschlagen.')
  }

  private set(state: PlenumAccountState): void {
    this.state = state
    this.deps.emit(state)
  }

  // ---------- Dateien ----------

  private loadSync(userId: string): StoredSync {
    const stored = this.readJson<StoredSync>(SYNC_FILE)
    if (stored && stored.userId === userId && stored.accounts && stored.settings) return stored
    return emptySync(userId)
  }

  private saveSync(): void {
    this.writeJson(SYNC_FILE, this.sync)
  }

  private clearFiles(): void {
    for (const f of [ACCOUNT_FILE, SYNC_FILE]) rmSync(join(this.deps.dir, f), { force: true })
  }

  private readJson<T>(name: string): T | undefined {
    try {
      return JSON.parse(readFileSync(join(this.deps.dir, name), 'utf8')) as T
    } catch {
      return undefined
    }
  }

  private writeJson(name: string, data: unknown): void {
    mkdirSync(this.deps.dir, { recursive: true })
    const target = join(this.deps.dir, name)
    const tmp = `${target}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    renameSync(tmp, target)
  }
}

// Convex Cloud prüft der Client auf ….convex.cloud, selbst gehostete Server haben andere Adressen
function selfHosted(url: string): boolean {
  return !/\.convex\.cloud$/.test(new URL(url).hostname)
}

function emptySync(userId: string): StoredSync {
  return { userId, accounts: {}, settings: { known: {}, pending: {} } }
}
