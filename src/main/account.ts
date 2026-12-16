/* eslint-disable @typescript-eslint/no-explicit-any */
// Microsoft-Konto am Desktop: TeamsAccountCore (Daten und Abfragen, auch in der iPhone-App) mit Electron-Sitzung,
// Anmeldefenster, Takt des Abgleichs, Echtzeit über den Trouter, Präsenz, Mitteilungen, Abwesenheit und Dateien.
import { app, type BrowserWindow, type Session } from 'electron'
import { EventEmitter } from 'node:events'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromeUserAgent, Engine, engineSession } from './engine/engine'
import { ApiError } from './engine/api'
import { createFolder, downloadDriveItem, driveSources, listDrive, MAX_DOWNLOAD, PartialUpload, presignedStream, previewDriveItem, readDriveItem, uploadToFolder, type LoadedPreview, type ReadFormat } from './engine/drive'
import { mapSummary } from './engine/mail'
import { MAIL_WATCH_INTERVAL, MailWatch } from './mail-watch'
import { htmlToText, sortChats } from './engine/parse'
import { parseGiphys } from './engine/giphy'
import type { Availability, ChatFile, DriveEntry, DriveLocation, DrivePage, DriveRef, DriveSources, Gif, MailSummary, OutOfOffice, Person, Presence } from '@shared/types'
import { log } from './log'
import { analytics } from './analytics'
import { errorSummary, ExpectedError } from '@shared/analytics'
import { parseRealtimeEvents } from './engine/realtime'
import { TEAMS_CLIENT_VERSION } from './engine/teams-auth'
import { sessionTransport } from './engine/silent-auth-transport'
import { nodeAuthCrypto } from './auth-crypto'
import { CHAT_APP, openSocket, stableEndpointId, Trouter } from './calling/trouter'
import { isActive, PresenceReporter } from './presence-reporter'
import { outOfOfficeProblem, parseAutomaticReplies } from './engine/out-of-office'
import { isActivityRead } from '@shared/activity-read'
import { ORGANIZATIONS, OwnTokens, type OwnFailure } from './own-tokens'
import { RECORDER_RESOURCE } from '@shared/calling/transcript'
import { openSignInWindow } from './sign-in'
import { TeamsAccountCore, type AccountEvents, type AccountRecord, type NotifyPayload } from './teams-account'
import { getLocale, msg, t } from '@shared/i18n'

const SYNC_INTERVAL = 12_000
const DUPLICATE_TEXT = msg('Das ist der Mandant des Hauptkontos. In den Einstellungen entfernen.')
const PRESENCE_INTERVAL = 60_000
// Nach dem eingelösten Code: so lange gilt „Anmeldung erforderlich“ noch als Anmeldung, die gerade fertig wird
const REDEEM_SETTLE = 60_000

function parsePresence(raw: any): Presence {
  const p = raw ?? {}
  return {
    availability: (p.availability || 'PresenceUnknown') as Availability,
    activity: p.activity,
    statusMessage: p.note?.message ? htmlToText(p.note.message) : undefined,
    outOfOffice: !!p.calendarData?.isOutOfOffice
  }
}

export class AccountService extends TeamsAccountCore<Engine> {
  // Empfänger der Ereignisse (index.ts), emit im Kern geht hierhin. Die Typen prüfen on und emit.
  private readonly events = new EventEmitter()
  private deltaTimer?: NodeJS.Timeout
  private intervalTimer?: NodeJS.Timeout
  private presenceTimer?: NodeJS.Timeout
  private mailWatchTimer?: NodeJS.Timeout
  private realtimeTimer?: NodeJS.Timeout
  private receiptTimer?: NodeJS.Timeout
  private receiptConvs = new Set<string>()
  // Gastmandant, der in Wahrheit der Mandant des Hauptkontos ist (zeigte dessen Chats doppelt): läuft nicht
  private duplicate = false
  // Abfragen, die in Folge mit 401 gescheitert sind, und wann die App deshalb zuletzt Tokens neu geholt hat
  private authFailures = 0
  private renewedAt = 0
  // Eigene Tokens (Hauptkonto auch Mail und Kalender)
  private readonly ownTokens: OwnTokens
  // Anmeldefenster öffnet von selbst, wenn Microsoft eine Eingabe will (nur einmal je Start)
  private autoShowLogin: boolean
  private signInWin?: BrowserWindow
  // Eingelöste Codes aus dem Anmeldefenster: laufende, Zeitpunkt der letzten erfolgreichen (signingIn) und ob es
  // seit dem Start eine gab (signedIn)
  private redeeming = 0
  private redeemedAt?: number
  private redeemedOnce = false
  // Servermodus (server-mode.ts): Anmeldefenster ohne Bildschirm
  private readonly server: boolean
  // Neue Mails abfragen (mail-watch.ts): für Mitteilungen, im Servermodus nur, solange er sie ans iPhone
  // weitergibt (setMailWatch)
  private mailWatchOn: boolean
  // Echtzeit des Chat-Dienstes (Nachrichten, Tippen, Lesebestätigungen) über eine eigene Trouter-Verbindung
  private readonly chatTrouter: Trouter
  private chatSeen = false
  private readonly presenceReporter: PresenceReporter

  constructor(record: AccountRecord, opts: { autoShowLogin: boolean; server?: boolean }) {
    super(record, new Engine(record.id), log)
    this.autoShowLogin = opts.autoShowLogin
    this.server = !!opts.server
    this.mailWatchOn = !this.server
    const parentId = record.parentId
    this.ownTokens = new OwnTokens(this.engine, record.id, {
      transport: () => sessionTransport(this.authSession()),
      crypto: nodeAuthCrypto,
      log,
      guest: !!parentId,
      onFailure: (kind, detail) => this.onOwnFailure(kind, detail)
    })
    if (parentId) this.engine.tokens.ownTenant = record.tenantId?.toLowerCase()
    this.loadPeopleCache()
    this.engine.on('status', () => this.emit('changed'))
    // Ein verspäteter eigener Token kann die Engine noch nach stop() bereit machen
    this.engine.on('ready', () => {
      if (!this.started || this.duplicate) return
      this.onReady()
      this.chatTrouter.start()
    })
    const tokens = this.engine.tokens
    const epid = stableEndpointId(`plenum-chat:${record.id}`)
    this.chatTrouter = new Trouter({
      app: CHAT_APP,
      epid,
      skypeToken: () => tokens.skype(),
      clientVersion: () => TEAMS_CLIENT_VERSION,
      trouterUrl: () => tokens.callingUrls().trouter,
      registrarUrl: () => tokens.callingUrls().registrar,
      http: async (url, init) => {
        const res = await this.engine.request('other', url, { ...init, raw: true, bare: true, timeout: 20_000 })
        return { status: res.status, text: await res.text().catch(() => '') }
      },
      socket: openSocket,
      onRequest: (req, body) => {
        const messaging = /\/messaging\/?$/.test(req.url ?? '')
        // Einmal ins Log: Kommen die Ereignisse des Chat-Dienstes über diese Verbindung an?
        if (!this.chatSeen) {
          this.chatSeen = true
          log.info(`[${this.id}] Chat-Trouter: erste Anfrage (${messaging ? 'messaging' : 'andere Adresse'})`)
        }
        if (messaging && body) this.onRealtime(body)
      },
      onGap: () => this.scheduleDeltaSync(),
      log: (line) => log.info(`[${this.id}] ${line}`),
      userAgent: chromeUserAgent()
    })
    tokens.onOwn = chain(tokens.onOwn, () => this.chatTrouter.tokensChanged())
    this.presenceReporter = new PresenceReporter(
      epid,
      async (method, path, body) => {
        if (!tokens.has('presence')) return -1
        try {
          const res = await this.engine.request('presence', this.api.presenceUrl(path), { method, body, headers: { 'x-ms-endpoint-id': epid }, timeout: 15_000 })
          await res.arrayBuffer().catch(() => undefined)
          return res.status
        } catch {
          return 0
        }
      },
      (line) => log.info(`[${this.id}] ${line}`)
    )
  }

  on<K extends keyof AccountEvents>(event: K, listener: (...args: AccountEvents[K]) => void): this {
    this.events.on(event, listener)
    return this
  }

  protected override emit<K extends keyof AccountEvents>(event: K, ...args: AccountEvents[K]): void {
    this.events.emit(event, ...args)
  }

  protected override get paused(): boolean {
    return this.duplicate
  }

  // Präsenz zum neuen Stand der Chatliste
  protected override onSynced(): void {
    void this.refreshPresence()
  }

  // Sitzung, deren Anmelde-Cookies die stille Anmeldung nimmt: beim Gastmandanten die des Hauptkontos
  private authSession(): Session {
    return this.record.parentId ? engineSession(this.record.parentId) : this.engine.ses
  }

  // Alle 30 s aus index.ts: Präsenz selbst melden
  reportActivity(idleSeconds: number, locked: boolean): void {
    if (!this.started || this.duplicate) return
    void this.presenceReporter.update(isActive(idleSeconds, locked))
  }

  // Schlafen und Aufwachen des Rechners: Der Trouter trennt und verbindet danach sofort neu
  suspend(): void {
    this.chatTrouter.suspend()
  }

  resume(): void {
    this.chatTrouter.resume()
  }

  // Token für Microsofts Aufnahmedienst (Live-Transkription), nur Hauptkonto im Heimatmandanten
  recorderToken(): Promise<string | undefined> {
    return this.ownTokens.token(RECORDER_RESOURCE)
  }

  override start(): void {
    if (this.started) return
    super.start()
    // Doppelter Gastmandant: keine Tokens, kein Trouter, keine Präsenz, der Status bleibt (siehe setDuplicate)
    if (this.duplicate) return
    this.engine.start()
    this.startOwn()
  }

  // Eigene Tokens im Mandanten des Kontos. Ein neues Hauptkonto kennt seinen Heimatmandanten erst aus dem
  // ersten eigenen Token (adoptIdentity), bis dahin ORGANIZATIONS.
  private startOwn(): void {
    if (this.ownTokens.tenant) return this.ownTokens.resume()
    const tenant = this.record.parentId ? this.record.tenantId : (this.record.homeTenantId ?? ORGANIZATIONS)
    this.ownTokens.start(tenant, () => this.record.upn)
  }

  // Die stille Anmeldung geht nicht: Eingabe nötig (Anmeldefenster) oder abgelehnt. Netzfehler kommen
  // hier nicht an, die wiederholt SilentAuth selbst.
  private onOwnFailure(kind: OwnFailure, detail: string): void {
    this.redeemedAt = undefined
    if (!this.started || this.duplicate) return
    log.warn(`[${this.id}] Eigene Anmeldung geht nicht (${kind}, ${detail})`)
    analytics.track('sign_in_needed', { reason: kind, guest: !!this.record.parentId }, { throttle: { key: `sign-in-${kind}-${this.id}`, ms: 30 * 60_000 } })
    if (kind === 'interaction') {
      this.engine.setStatus('login-required', t('Anmeldung bei Microsoft erforderlich'))
      if (this.autoShowLogin) {
        this.autoShowLogin = false
        this.showLogin()
      }
      return
    }
    const text =
      kind === 'config'
        ? t('Microsoft hat die Anmeldung abgelehnt ({reason}).', { reason: detail })
        : kind === 'denied'
          ? t('Teams lässt das Konto nicht zu ({reason}).', { reason: detail })
          : t('Microsoft hat ein Konto aus einem anderen Mandanten angemeldet.')
    this.engine.setStatus('error', text)
  }

  // Anmeldefenster: nur die Microsoft-Anmeldung, danach geht es mit eigenen Tokens weiter
  showLogin(): void {
    if (this.signInWin && !this.signInWin.isDestroyed()) {
      if (this.server) return
      this.signInWin.show()
      this.signInWin.focus()
      return
    }
    const req = this.ownTokens.signIn()
    if (!req) return
    const account = [this.record.displayName || this.record.upn || t('Neues Konto'), this.record.parentId && this.record.tenantName].filter(Boolean).join(' – ')
    const win = openSignInWindow({
      session: this.authSession(),
      url: req.url,
      redirectUri: req.redirectUri,
      title: t('{account} – Anmeldung', { account }),
      log: (line) => log.info(`[${this.id}] ${line}`),
      onRedirect: (location) => {
        this.redeeming++
        void req
          .complete(location)
          .then((ok) => {
            this.redeemedAt = ok ? Date.now() : undefined
            if (ok) this.redeemedOnce = true
          })
          .finally(() => this.redeeming--)
      },
      offscreen: this.server
    })
    this.signInWin = win
    win.on('closed', () => {
      if (this.signInWin === win) this.signInWin = undefined
    })
  }

  // Offenes Anmeldefenster (im Servermodus zeigt es die Seite des Servers)
  get signInWindow(): BrowserWindow | undefined {
    return this.signInWin && !this.signInWin.isDestroyed() ? this.signInWin : undefined
  }

  cancelSignIn(): void {
    this.signInWindow?.destroy()
  }

  // Microsoft hat im Fenster angemeldet, das Konto ist aber noch nicht bereit: Plenum löst den Code ein und holt
  // den Skype-Token. Für die Anmeldung im Terminal, die sonst „Anmeldung erforderlich“ als Abbruch liest.
  get signingIn(): boolean {
    if (this.redeeming) return true
    return this.redeemedAt !== undefined && this.engine.status === 'login-required' && Date.now() - this.redeemedAt < REDEEM_SETTLE
  }

  // Microsoft hat das Konto seit dem Start im Anmeldefenster angemeldet. Ein neues Konto bleibt dann auch, wenn
  // „plenum login“ abbricht.
  get signedIn(): boolean {
    return this.redeemedOnce
  }

  // „Neu verbinden“: Tokens neu holen (auch wenn die alten noch gültig aussehen) und abgleichen
  reconnect(): void {
    if (!this.started || this.duplicate) return
    this.ownTokens.renew()
    if (this.engine.status === 'ready') void this.fullSync()
  }

  // Beenden oder Konto entfernt: alles anhalten, beim Registrar und beim Präsenzdienst abmelden
  override async stop(): Promise<void> {
    super.stop()
    if (this.signInWin && !this.signInWin.isDestroyed()) this.signInWin.destroy()
    this.ownTokens.stop()
    clearTimeout(this.deltaTimer)
    clearInterval(this.intervalTimer)
    clearInterval(this.presenceTimer)
    clearInterval(this.mailWatchTimer)
    clearTimeout(this.realtimeTimer)
    clearTimeout(this.receiptTimer)
    this.engine.destroy()
    await Promise.all([this.chatTrouter.stop(), this.presenceReporter.stop()])
  }

  // Synchronisierung läuft alle 12 s: ein Ereignis je Art und Konto reicht für eine halbe Stunde
  protected override trackSyncFailure(kind: 'full' | 'delta', e: unknown): void {
    const status = e instanceof ApiError ? e.status : undefined
    analytics.track('sync_failed', { kind, status, error: errorSummary(e) }, { throttle: { key: `sync-${kind}-${this.id}`, ms: 30 * 60_000 } })
  }

  private onReady(): void {
    if (this.duplicate) return
    clearInterval(this.intervalTimer)
    this.intervalTimer = setInterval(() => this.syncTick(), SYNC_INTERVAL)
    clearInterval(this.presenceTimer)
    this.presenceTimer = setInterval(() => void this.refreshPresence(), PRESENCE_INTERVAL)
    this.startMailWatch()
    this.adoptIdentity()
    this.emit('changed')
    void this.fullSync()
  }

  // Gastmandanten haben im fremden Mandanten kein Postfach
  private startMailWatch(): void {
    clearInterval(this.mailWatchTimer)
    this.mailWatchTimer = undefined
    if (this.record.parentId || !this.mailWatchOn) return
    this.mailWatchTimer = setInterval(() => void this.watchMail(), MAIL_WATCH_INTERVAL)
    void this.watchMail()
  }

  // Servermodus: Mails nur abfragen, solange ein iPhone Mitteilungen will (phone/push.ts)
  setMailWatch(on: boolean): void {
    if (on === this.mailWatchOn) return
    this.mailWatchOn = on
    if (!on) {
      clearInterval(this.mailWatchTimer)
      this.mailWatchTimer = undefined
    } else if (this.started && !this.duplicate && this.engine.status === 'ready') this.startMailWatch()
  }

  // Gastmandant mit dem Mandanten des eigenen Hauptkontos: läuft nicht (keine Tokens, kein Trouter, keine
  // Präsenz, kein Abgleich), in den Einstellungen entfernen
  get isDuplicate(): boolean {
    return this.duplicate
  }

  setDuplicate(on: boolean): void {
    if (on === this.duplicate) return
    this.duplicate = on
    if (on) {
      log.warn(`[${this.id}] Gastmandant ist der Mandant des Hauptkontos`)
      clearInterval(this.intervalTimer)
      clearInterval(this.presenceTimer)
      // Erst abmelden (nimmt die Tokens beim Aufruf), dann clear statt stop: Auch Antworten, die schon
      // unterwegs sind, bringen keine Tokens mehr
      void this.chatTrouter.stop()
      void this.presenceReporter.stop()
      this.ownTokens.clear()
      this.engine.setStatus('error', t(DUPLICATE_TEXT))
    } else if (this.started) {
      this.engine.setStatus('starting')
      this.startOwn()
      this.engine.checkReady()
    }
    this.emit('changed')
  }

  // Scheitert jede Abfrage mit 401, nehmen die Dienste die Tokens nicht mehr an (z. B. widerrufen, bevor sie
  // ablaufen). Nach 10 Fehlschlägen in Folge (etwa 2 Minuten) holt die App sie neu, höchstens alle 15 Minuten.
  protected override noteSync(e?: unknown): void {
    if (!(e instanceof ApiError && e.status === 401)) {
      this.authFailures = 0
      return
    }
    // Während der Anmeldung oder des Verbindens nicht dazwischenfunken
    if (this.engine.status !== 'ready') return
    if (++this.authFailures < 10 || Date.now() - this.renewedAt < 15 * 60_000) return
    log.warn(`[${this.id}] Abfragen scheitern mit 401, Tokens werden neu geholt`)
    this.authFailures = 0
    this.renewedAt = Date.now()
    this.ownTokens.renew()
  }

  // Ereignis des Chat-Dienstes (Körper einer Anfrage an {surl}/messaging)
  private onRealtime(body: string): void {
    const events = parseRealtimeEvents(body)
    if (!events) return this.scheduleDeltaSync()
    let sync = false
    for (const ev of events) {
      if (ev.kind === 'typing') {
        if (ev.conversationId && ev.from && ev.from !== this.record.mri && !ev.clear) {
          this.emit('typing', { conversationId: ev.conversationId, mri: ev.from, name: ev.name ?? '' })
        }
        continue
      }
      // Lesebestätigung eines anderen: nur den Lesestand dieses Chats neu holen.
      // Der eigene Lesestand (z. B. vom Handy) ändert dagegen "ungelesen" in der Chatliste.
      if (ev.kind === 'read-receipt' && ev.conversationId && ev.from !== this.record.mri) {
        this.receiptConvs.add(ev.conversationId)
        // Leser unbekannt: es könnte auch der eigene Lesestand sein
        if (!ev.from) sync = true
        continue
      }
      // Bearbeitet, Reaktion, gelöscht: Die letzte Nachricht bleibt dieselbe, deltaSync meldet den Chat
      // deshalb nicht. Die offene Ansicht soll trotzdem neu laden.
      if (ev.conversationId && (ev.kind === 'new-message' || ev.kind === 'message-update' || ev.kind === 'thread-update')) {
        this.realtimeConvs.add(ev.conversationId)
      }
      sync = true
    }
    if (this.receiptConvs.size > 0) {
      clearTimeout(this.receiptTimer)
      this.receiptTimer = setTimeout(() => {
        const ids = [...this.receiptConvs]
        this.receiptConvs.clear()
        if (this.started && ids.length > 0) this.emit('read-receipts', ids)
      }, 250)
    }
    if (sync) this.scheduleDeltaSync()
  }

  // Gleich abgleichen, mehrere Ereignisse kurz hintereinander zusammen
  private scheduleDeltaSync(): void {
    if (!this.started) return
    clearTimeout(this.realtimeTimer)
    this.realtimeTimer = setTimeout(() => void this.deltaSync(), 350)
  }

  private peopleCacheFile(): string {
    const dir = join(app.getPath('userData'), 'cache')
    mkdirSync(dir, { recursive: true })
    return join(dir, `people-${this.id}.json`)
  }

  private loadPeopleCache(): void {
    try {
      const arr = JSON.parse(readFileSync(this.peopleCacheFile(), 'utf8')) as Person[]
      for (const p of arr) this.people.set(p.mri, p)
    } catch {
      /* noch kein Cache */
    }
  }

  protected override savePeopleCache(): void {
    try {
      writeFileSync(this.peopleCacheFile(), JSON.stringify([...this.people.values()]))
    } catch {
      /* ignore */
    }
  }

  // GIFs für den GIF-Knopf im Eingabefeld. Ein leerer Suchbegriff liefert, was Giphy gerade beliebt findet.
  async searchGifs(query: string): Promise<Gif[]> {
    return parseGiphys(await this.api.searchGiphy(query.trim(), getLocale()))
  }

  // ---------- Präsenz ----------

  presenceTargets(): string[] {
    const set = new Set<string>()
    if (this.record.mri) set.add(this.record.mri)
    const recent = sortChats([...this.chats.values()]).slice(0, 80)
    for (const c of recent) for (const m of c.members.slice(0, c.kind === 'oneOnOne' ? 1 : 6)) if (m.startsWith('8:orgid:')) set.add(m)
    return [...set]
  }

  async refreshPresence(extra: string[] = []): Promise<void> {
    const targets = [...new Set([...this.presenceTargets(), ...extra])]
    if (targets.length === 0) return
    const updates: Record<string, Presence> = {}
    for (let i = 0; i < targets.length; i += 100) {
      try {
        const res = await this.api.getPresence(targets.slice(i, i + 100))
        for (const r of Array.isArray(res) ? res : res?.value ?? []) {
          const pres = parsePresence(r.presence)
          this.presence.set(r.mri, pres)
          updates[r.mri] = pres
        }
      } catch (e) {
        log.warn(`[${this.id}] presence failed`, (e as Error).message)
        break
      }
    }
    if (Object.keys(updates).length) {
      this.emit('presence', updates)
      this.emit('changed')
    }
  }

  async getPresence(mris: string[]): Promise<Record<string, Presence>> {
    const missing = mris.filter((m) => !this.presence.has(m))
    if (missing.length) await this.refreshPresence(missing)
    const out: Record<string, Presence> = {}
    for (const m of mris) {
      const p = this.presence.get(m)
      if (p) out[m] = p
    }
    return out
  }

  // Nur der eigene Status, für den Abgleich der Konten (presence-sync.ts) alle 15 s. Meldet Änderungen wie
  // refreshPresence, damit Profilmenü und Avatare gleich stimmen.
  async ownAvailability(): Promise<Availability | undefined> {
    const mri = this.record.mri
    if (!mri || !this.engine.tokens.has('presence')) return undefined
    const res = await this.api.getPresence([mri])
    const r = (Array.isArray(res) ? res : (res?.value ?? [])).find((x: any) => x?.mri === mri)
    if (!r) return undefined
    const pres = parsePresence(r.presence)
    const prev = this.presence.get(mri)
    this.presence.set(mri, pres)
    if (JSON.stringify(prev) !== JSON.stringify(pres)) {
      this.emit('presence', { [mri]: pres })
      this.emit('changed')
    }
    return pres.availability
  }

  async setMyPresence(availability: Availability | 'Reset'): Promise<void> {
    await this.api.forceAvailability(availability === 'Reset' ? null : availability)
    setTimeout(() => void this.refreshPresence(), 800)
  }

  // ---------- Abwesenheit (automatische Antworten) ----------

  async getOutOfOffice(): Promise<OutOfOffice> {
    return parseAutomaticReplies(await this.api.automaticReplies())
  }

  // Exchange schaltet die Antworten im Zeitraum selbst ein und aus, Teams zeigt dann „Nicht im Büro“ (lila)
  async setOutOfOffice(o: OutOfOffice): Promise<OutOfOffice> {
    const problem = outOfOfficeProblem(o, Date.now())
    if (problem === 'message') throw new Error(t('Ohne Antwort an deine Organisation zeigt Teams „Nicht im Büro“ nicht.'))
    if (problem) throw new Error(problem === 'range' ? t('Das Ende muss nach dem Beginn liegen') : t('Das Ende liegt in der Vergangenheit.'))
    const res = await this.api.setAutomaticReplies(o)
    log.info(`[${this.id}] Abwesenheit gesetzt: ${o.status}`)
    // Teams übernimmt den Status mit etwas Verzögerung aus Exchange
    for (const ms of [5_000, 30_000, 120_000]) setTimeout(() => void this.refreshPresence(), ms)
    // Graph und Outlook antworten mit den geänderten Einstellungen, ein zweiter Abruf könnte scheitern
    return res?.automaticRepliesSetting ? parseAutomaticReplies(res.automaticRepliesSetting) : o
  }

  // Neue Mails im Posteingang melden (siehe mail-watch.ts). Ohne Mail-Token (noch) nichts tun.
  private mailWatch = new MailWatch()
  private mailWatching = false
  // Gemeldete Mails, die noch ungelesen sind
  private mailWatchNotified: string[] = []
  private async watchMail(): Promise<void> {
    if (this.mailWatching || !this.started || !this.api.hasMailToken()) return
    this.mailWatching = true
    try {
      const now = Date.now()
      const res = await this.mailLimit.run(() => this.api.mailQuery(this.mailWatch.query(now)), false)
      if (!this.started) return
      const items: MailSummary[] = ((res?.value ?? []) as any[]).map((m) => mapSummary(m, this.id))
      const before = this.mailWatchNotified.filter((id) => this.mailWatch.isUnread(id))
      for (const m of this.mailWatch.update(items, now)) {
        this.mailWatchNotified.push(m.id)
        this.emit('notify', {
          accountId: this.id,
          conversationId: m.id,
          kind: 'mail',
          title: m.from?.name || m.from?.address || t('Neue E-Mail'),
          body: [m.subject, m.preview].filter(Boolean).join('\n'),
          senderAddress: m.from?.address,
          mailThread: m.conversationId
        })
      }
      // Woanders gelesen: Mitteilung schließen (index.ts fragt isUnread bei jedem „changed“)
      if (before.some((id) => !this.mailWatch.isUnread(id))) this.emit('changed')
      this.mailWatchNotified = this.mailWatchNotified.filter((id) => this.mailWatch.isUnread(id))
    } catch (e) {
      log.warn(`[${this.id}] Neue Mails nicht abgefragt: ${errorSummary(e)}`)
    } finally {
      this.mailWatching = false
    }
  }
  // In der App gelesen, gelöscht oder archiviert: Mitteilung gleich schließen
  protected override mailHandled(id: string): void {
    if (this.mailWatch.forget(id)) this.emit('changed')
  }

  // ---------- Dateien in OneDrive und SharePoint ----------
  // Graph-Token des Heimatmandanten. Gastmandanten haben keinen, ihre Dateien liegen im fremden Mandanten.
  private driveGraph(): (url: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => Promise<any> {
    if (this.record.parentId) throw new Error(t('Dateien aus Gastmandanten zeigt Plenum noch nicht.'))
    return (url, init) => this.api.files(url, init)
  }

  // Graph-Fehler in einen Satz für die Oberfläche, ohne Datei- oder Ordnernamen
  // Bleibt eine ApiError mit Status: der MCP-Server unterscheidet so „nicht gefunden“ von anderen Fehlern,
  // und die Fehlerverfolgung lässt sie aus (isAppError)
  private driveError(e: unknown, mine = false): Error {
    if (!(e instanceof ApiError) || e.status === 0) return e instanceof Error ? e : new Error(String(e))
    const err = (text: string) => new ApiError(e.status, text)
    if (e.status === 401 || e.status === 403) return err(mine ? t('Dieses Konto hat kein OneDrive.') : t('Dafür fehlt diesem Konto die Berechtigung.'))
    if (e.status === 404) return err(mine ? t('Dieses Konto hat kein OneDrive.') : t('Nicht gefunden. Vielleicht wurde es gelöscht oder verschoben.'))
    if (e.status === 409) return err(t('Das gibt es dort schon.'))
    if (e.status === 429 || e.status === 503) return err(t('Microsoft bremst gerade die Anfragen. Versuch es gleich noch einmal.'))
    return err(t('OneDrive antwortet mit Fehler {status}.', { status: e.status }))
  }

  async listDrive(loc: DriveLocation, next?: string): Promise<DrivePage> {
    const graph = this.driveGraph()
    // Teams heißen im Chat-Dienst (und in list_teams des MCP-Servers) 19:…, Graph braucht die Gruppen-ID
    if (loc.kind === 'group' && loc.groupId.startsWith('19:')) {
      const teamId = loc.groupId
      const team = this.teams.find((x) => x.id === teamId)
      const groupId = team?.channels.map((c) => this.channelGroups.get(c.id)).find(Boolean)
      if (groupId) loc = { kind: 'group', groupId }
    }
    try {
      return await listDrive(graph, loc, next, (channelId) => this.channelGroups.get(channelId))
    } catch (e) {
      throw this.driveError(e, loc.kind === 'my' || loc.kind === 'recent' || loc.kind === 'shared')
    }
  }

  async getDriveSources(): Promise<DriveSources> {
    return driveSources(this.driveGraph())
  }

  // Vorsignierte Adresse in SharePoint: globales fetch statt der Sitzung, ohne Token und Cookies
  private async presignedBytes(url: string): Promise<Uint8Array> {
    const res = await fetch(url)
    if (!res.ok) throw Object.assign(new Error(t('Die Datei ließ sich nicht laden (HTTP {status}).', { status: res.status })), { status: res.status })
    if (Number(res.headers.get('content-length') ?? 0) > MAX_DOWNLOAD) throw new ExpectedError(t('Die Datei ist größer als {mb} MB. Öffne sie im Browser.', { mb: MAX_DOWNLOAD / 1024 / 1024 }))
    return new Uint8Array(await res.arrayBuffer())
  }

  async getDriveFile(file: DriveRef): Promise<{ name: string; contentType?: string; data: Uint8Array }> {
    const graph = this.driveGraph()
    try {
      return await downloadDriveItem(graph, (url) => this.presignedBytes(url), file)
    } catch (e) {
      throw this.driveError(e)
    }
  }

  // Ziel der Weiterleitung einer umgewandelten Datei, ohne ihr mit dem Token zu folgen
  private async graphRedirect(url: string): Promise<string> {
    try {
      return await this.engine.redirectTarget('graph', url)
    } catch (e) {
      const status = (e as { status?: number }).status
      throw status ? new ApiError(status, `graph ${status}`) : e
    }
  }

  async previewDriveItem(file: DriveRef): Promise<LoadedPreview> {
    const graph = this.driveGraph()
    try {
      return await previewDriveItem(graph, (url) => this.presignedBytes(url), (url) => this.graphRedirect(url), file)
    } catch (e) {
      throw this.driveError(e)
    }
  }

  // Für den MCP-Server: Original oder PDF (siehe readDriveItem). Der Inhalt kommt als Strom, den
  // saveMcpFile direkt in eine Datei schreibt, deshalb ohne Größengrenze.
  async readDriveFile(driveId: string, itemId: string, format: ReadFormat): Promise<{ name: string; contentType?: string; data: AsyncIterable<Uint8Array>; convertedFrom?: string }> {
    const graph = this.driveGraph()
    try {
      return await readDriveItem(graph, presignedStream, (url) => this.graphRedirect(url), driveId, itemId, format)
    } catch (e) {
      throw this.driveError(e)
    }
  }

  async uploadDriveFiles(folder: { driveId: string; itemId: string }, files: ChatFile[]): Promise<number> {
    const graph = this.driveGraph()
    try {
      return await uploadToFolder(graph, (url, init) => this.api.uploadSession(url, init), folder, files)
    } catch (e) {
      if (e instanceof PartialUpload) {
        throw new Error(t('{done} von {total} Dateien hochgeladen, der Rest nicht: {error}', { done: e.done, total: files.length, error: this.driveError(e.reason).message }))
      }
      throw this.driveError(e)
    }
  }

  async createDriveFolder(folder: { driveId: string; itemId: string }, name: string): Promise<DriveEntry> {
    const graph = this.driveGraph()
    try {
      return await createFolder(graph, folder, name)
    } catch (e) {
      throw this.driveError(e)
    }
  }

  async getMailAttachment(id: string, attachmentId: string): Promise<{ name: string; contentType?: string; data: Uint8Array }> {
    const a = await this.api.mailAttachment(id, attachmentId)
    if (typeof a?.contentBytes !== 'string') throw new ExpectedError(t('Diesen Anhang kann die App nicht öffnen (keine Datei, z. B. eine angehängte Mail oder ein Link)'))
    return { name: a.name || 'Anhang', contentType: a.contentType || undefined, data: Buffer.from(a.contentBytes, 'base64') }
  }

  // Ist die Unterhaltung (bzw. der Aktivitätseintrag) einer Mitteilung noch ungelesen?
  isUnread(key: { conversationId: string; kind: NotifyPayload['kind']; activityId?: string }): boolean {
    if (key.kind === 'mail') return this.mailWatch.isUnread(key.conversationId)
    if (key.kind === 'activity') return !!key.activityId && !isActivityRead(key.activityId, this.activityHorizon, this.activityRead)
    if (key.kind === 'channel') return !!this.channelIndex.get(key.conversationId)?.unread
    return !!this.chats.get(key.conversationId)?.unread
  }

}

// Zweiten Empfänger an einen Rückruf hängen, der schon belegt sein kann
function chain(prev: (() => void) | undefined, next: () => void): () => void {
  return () => {
    prev?.()
    next()
  }
}
