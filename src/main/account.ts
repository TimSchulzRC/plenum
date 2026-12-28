/* eslint-disable @typescript-eslint/no-explicit-any */
import { app, type BrowserWindow } from 'electron'
import { EventEmitter } from 'node:events'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromeUserAgent, Engine, engineSession } from './engine/engine'
import { TeamsApi, ApiError, clientMessageId } from './engine/api'
import { amsImageIds, replaceInlineImages } from './engine/ams'
import { channelFilesTarget, chatFilesTarget, filesEntry, inviteMembers, inviteRecipients, uploadDriveFile, type UploadTarget } from './engine/chat-files'
import { createFolder, downloadDriveItem, driveSources, listDrive, MAX_DOWNLOAD, PartialUpload, presignedStream, previewDriveItem, readDriveItem, uploadToFolder, type LoadedPreview, type ReadFormat } from './engine/drive'
import { inlineToLoad, Limiter, MailImageStore, type ImageEntry } from './engine/mail-images'
import { contentId, conversationMails, draftPatch, draftTemplate, isTeamsItem, mapAttachment, mapFolder, mapMessage, mapReactions, mapReply, REACTION_GAP_MS, reactionSettled, mapSummary, markReplied, MAX_ATTACHMENT_BYTES, newDraftBody, replyDraftBody, sortFolders, splitThread, WELL_KNOWN, type MailQuery } from './engine/mail'
import { mailSignatures, parseSignatureBodies, parseSignatureList, signatureBodiesUrl, signatureListUrl } from './engine/outlook-signatures'
import { MailDirectory, mailMatches } from './engine/mail-people'
import { isContact, matchesPerson, mergePeople, parseSubstratePeople } from './engine/people-search'
import { MAIL_WATCH_INTERVAL, MailWatch } from './mail-watch'
import {
  conversationKind,
  eventBodyText,
  htmlToText,
  isSilentMessage,
  meetingStart,
  mapActivity,
  mapCallLog,
  mapChatsvcMessage,
  isEventType,
  mriFromLink,
  mutedFromAlerts,
  parseHorizon,
  previewText,
  sortChats,
  toMs
} from './engine/parse'
import { editProperties, mentionMembersThread, outgoingMentions, threadMemberMris } from './engine/mentions'
import { parseGiphys } from './engine/giphy'
import { forwardBody, forwardError } from './engine/forward'
import type {
  AccountInfo,
  AccountSnapshot,
  ActivityItem,
  Availability,
  CalendarEvent,
  CalendarInfo,
  EventResponse,
  EventAttendees,
  NewCalendarEvent,
  MailDraftSave,
  MailDraftSaved,
  MailFolder,
  MailFolderKind,
  MailSignatures,
  MailMessage,
  MailPage,
  MailSummary,
  MailReply,
  MailThread,
  MailThreadFiles,
  MailReactions,
  MailReactionType,
  MailReplyKind,
  CallLogEntry,
  Channel,
  ChannelThread,
  ChatFile,
  ChatFolder,
  ChatSummary,
  DriveEntry,
  ForwardTarget,
  DriveLocation,
  DrivePage,
  DriveRef,
  DriveSources,
  Gif,
  Message,
  MessagePreview,
  Person,
  OutOfOffice,
  Presence,
  Team,
  TenantInfo
} from '@shared/types'
import { exchangeMailSearch } from '@shared/mail-search'
import { unreadChats, unreadTeams } from '@shared/badge'
import { log } from './log'
import { analytics } from './analytics'
import { errorSummary, ExpectedError } from '@shared/analytics'
import { parseRealtimeEvents } from './engine/realtime'
import { TEAMS_CLIENT_VERSION } from './engine/teams-auth'
import { CHAT_APP, openSocket, stableEndpointId, Trouter } from './calling/trouter'
import { isActive, PresenceReporter } from './presence-reporter'
import { mapAttendees } from '@shared/attendees'
import { mapCalendars } from './engine/calendars'
import { outOfOfficeProblem, parseAutomaticReplies } from './engine/out-of-office'
import { advanceHorizon, isActivityRead } from '@shared/activity-read'
import { OlderCursors } from './older-cursors'
import { ORGANIZATIONS, OwnTokens, type OwnFailure } from './own-tokens'
import { RECORDER_RESOURCE } from '@shared/calling/transcript'
import { openSignInWindow } from './sign-in'
import { guestSession, parseTenants } from './tenants'
import { compareText, getLocale, msg, t } from '@shared/i18n'

export interface AccountRecord {
  id: string
  displayName?: string
  upn?: string
  tenantId?: string
  // Hauptkonto: Heimatmandant, bestätigt von einem eigenen Token als Mitglied. Ein gespeicherter tenantId
  // aus der Zeit, als ein Gastmandant ihn überschreiben konnte, zählt nicht.
  homeTenantId?: string
  tenantName?: string
  // Gastmandant: läuft als eigenes Konto mit eigener Sitzung, angemeldet über dieses Konto
  parentId?: string
  mri?: string
  createdAt: number
}

export interface NotifyPayload {
  accountId: string
  conversationId: string
  // Bei kind 'mail' ist conversationId die ID der Mail, bei kind 'event' die des Termins
  kind: 'chat' | 'channel' | 'activity' | 'mail' | 'event'
  title: string
  body: string
  senderMri?: string
  teamId?: string
  // Bei kind 'chat' und 'channel': die neue Nachricht. Mit ihr bekommt das Ereignis für Mitteilungen auf dem
  // iPhone einen Schlüssel, der auf allen Geräten gleich ist (phone/push.ts).
  messageId?: string
  // Bei kind 'mail': Absenderadresse (zum Stummschalten auf dem iPhone) und Verlauf der Mail
  senderAddress?: string
  mailThread?: string
  // Bei kind 'activity': ID des Eintrags im Aktivitäts-Feed
  activityId?: string
  // Bei kind 'event': Ende des Termins (bis dahin bleibt die Erinnerung stehen) und Link zum Teilnehmen
  until?: number
  joinUrl?: string
  // Bei kind 'event': Klick öffnet diesen Chat statt des Kalenders (gestartete Besprechung)
  chatId?: string
  // Bei kind 'event': Chat der Besprechung. Ist man drin, verschwindet die Erinnerung.
  threadId?: string
}

export interface MeetingStarted {
  accountId: string
  conversationId: string
  topic?: string
  // Wer gestartet hat
  name?: string
  joinUrl?: string
  end?: number
  // Nachricht „Besprechung gestartet“, für den Schlüssel der Mitteilung auf dem iPhone
  messageId?: string
}

interface AccountEvents {
  changed: []
  snapshot: [AccountSnapshot]
  'conversation-updated': [string[]]
  // Andere haben in diesen Chats gelesen
  'read-receipts': [string[]]
  presence: [Record<string, Presence>]
  notify: [NotifyPayload]
  // Jemand anderes hat in einem Besprechungs-Chat die Besprechung gestartet
  'meeting-started': [MeetingStarted]
  typing: [{ conversationId: string; mri: string; name: string }]
  'activity-updated': []
  'record-updated': [AccountRecord]
}

const SYNC_INTERVAL = 12_000
const FULL_SYNC_INTERVAL = 15 * 60_000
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

export class AccountService extends EventEmitter<AccountEvents> {
  readonly engine: Engine
  readonly api: TeamsApi
  chats = new Map<string, ChatSummary>()
  teams: Team[] = []
  folders: ChatFolder[] = []
  folderVersion?: number
  channelIndex = new Map<string, Channel>()
  // Gruppen-ID des Teams je Kanal, für den Dateiordner des Kanals
  private channelGroups = new Map<string, string>()
  // Ziel für Chatdateien im eigenen OneDrive, einmal ermittelt
  private chatFilesTarget?: Promise<UploadTarget>
  people = new Map<string, Person>()
  presence = new Map<string, Presence>()
  me?: Person
  activityHorizon = 0
  // Einzeln angeklickte Einträge über dem Horizont (siehe activity-read.ts) und die letzte Liste, neueste zuerst
  private activityRead = new Set<string>()
  private activityItems: ActivityItem[] = []
  // Reicht die Liste bis zum Horizont (oder ans Ende des Feeds)? Sonst fehlen ältere Einträge dazwischen.
  private activityComplete = false
  private horizonWrite = Promise.resolve()
  activityUnread = 0
  private syncStateUrl?: string
  private lastDeltaAt = 0
  private deltaTimer?: NodeJS.Timeout
  private intervalTimer?: NodeJS.Timeout
  private presenceTimer?: NodeJS.Timeout
  private mailWatchTimer?: NodeJS.Timeout
  private snapshotTimer?: NodeJS.Timeout
  private realtimeTimer?: NodeJS.Timeout
  private receiptTimer?: NodeJS.Timeout
  // Chats mit Echtzeit-Ereignis seit dem letzten deltaSync
  private realtimeConvs = new Set<string>()
  private receiptConvs = new Set<string>()
  private fullSyncAt = 0
  private syncing = false
  private deltaQueue: Promise<void> = Promise.resolve()
  private olderLinks = new OlderCursors()
  private peopleQueue = new Set<string>()
  private unresolvable = new Set<string>()
  private peopleTimer?: NodeJS.Timeout
  private started = false
  private initialSyncDone = false
  private firstListLogged = false
  private lastActivityId = ''
  // Wann zuletzt eine Chat- oder Kanal-Mitteilung kam, je Unterhaltung. Verhindert, dass dieselbe
  // Nachricht als Erwähnung im Aktivitäts-Feed ein zweites Mal meldet.
  private notifiedAt = new Map<string, number>()
  private csaRetries = 0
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

  constructor(
    public record: AccountRecord,
    opts: { autoShowLogin: boolean; server?: boolean }
  ) {
    super()
    this.autoShowLogin = opts.autoShowLogin
    this.server = !!opts.server
    this.mailWatchOn = !this.server
    this.engine = new Engine(record.id)
    this.api = new TeamsApi(this.engine)
    const parentId = record.parentId
    this.ownTokens = new OwnTokens(this.engine, record.id, {
      guest: parentId ? { session: () => engineSession(parentId) } : undefined,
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

  get id(): string {
    return this.record.id
  }

  // Token für Microsofts Aufnahmedienst (Live-Transkription), nur Hauptkonto im Heimatmandanten
  recorderToken(): Promise<string | undefined> {
    return this.ownTokens.token(RECORDER_RESOURCE)
  }

  start(): void {
    if (this.started) return
    this.started = true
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
      session: req.session,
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
  async stop(): Promise<void> {
    this.started = false
    if (this.signInWin && !this.signInWin.isDestroyed()) this.signInWin.destroy()
    this.ownTokens.stop()
    clearTimeout(this.deltaTimer)
    clearInterval(this.intervalTimer)
    clearInterval(this.presenceTimer)
    clearInterval(this.mailWatchTimer)
    clearTimeout(this.snapshotTimer)
    clearTimeout(this.peopleTimer)
    clearTimeout(this.realtimeTimer)
    clearTimeout(this.receiptTimer)
    this.engine.destroy()
    await Promise.all([this.chatTrouter.stop(), this.presenceReporter.stop()])
  }

  info(): AccountInfo {
    return {
      id: this.id,
      label: [this.record.displayName || this.record.upn || t('Neues Konto'), this.record.parentId && this.record.tenantName && `(${this.record.tenantName})`].filter(Boolean).join(' '),
      displayName: this.record.displayName,
      upn: this.record.upn,
      tenantId: this.record.tenantId,
      tenantName: this.record.tenantName,
      parentId: this.record.parentId,
      mri: this.record.mri,
      status: this.engine.status,
      statusDetail: this.engine.statusDetail,
      unread: unreadChats(this.chats.values()),
      teamsUnread: unreadTeams(this.teams),
      activityUnread: this.activityUnread,
      presence: this.record.mri ? this.presence.get(this.record.mri) : undefined
    }
  }

  // ---------- Start & Synchronisierung ----------

  // Synchronisierung läuft alle 12 s: ein Ereignis je Art und Konto reicht für eine halbe Stunde
  private trackSyncFailure(kind: 'full' | 'delta', e: unknown): void {
    const status = e instanceof ApiError ? e.status : undefined
    analytics.track('sync_failed', { kind, status, error: errorSummary(e) }, { throttle: { key: `sync-${kind}-${this.id}`, ms: 30 * 60_000 } })
  }

  private onReady(): void {
    if (this.duplicate) return
    clearInterval(this.intervalTimer)
    this.intervalTimer = setInterval(() => {
      // Kam die eigene Identität erst nach „bereit“ (Token des Chat-Dienstes später), jetzt übernehmen
      this.adoptIdentity()
      if (Date.now() - this.fullSyncAt > FULL_SYNC_INTERVAL) void this.fullSync()
      else void this.deltaSync()
    }, SYNC_INTERVAL)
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

  // Identität aus dem eigenen Token des Chat-Dienstes übernehmen, beim Hauptkonto nur als Mitglied (dann ist
  // sein Mandant der Heimatmandant). Meldet nur Änderungen.
  private adoptIdentity(): void {
    const me = this.engine.tokens.me
    if (!this.record.parentId) {
      if (guestSession(me)) return
      if (me.tid && this.record.homeTenantId !== me.tid) {
        this.record = { ...this.record, homeTenantId: me.tid }
        this.emit('record-updated', this.record)
      }
    } else if (me.tid && this.record.tenantId && me.tid.toLowerCase() !== this.record.tenantId.toLowerCase()) return
    if (me.oid) {
      const mri = `8:orgid:${me.oid}`
      const next = { mri, displayName: me.name || this.record.displayName, upn: me.upn || this.record.upn, tenantId: me.tid || this.record.tenantId }
      // Nur echte Änderungen melden: Jede Meldung speichert die Konten (der Takt ruft das alle 12 s auf)
      const changed = (Object.keys(next) as (keyof typeof next)[]).some((k) => this.record[k] !== next[k])
      this.record = { ...this.record, ...next }
      this.me = { mri, displayName: me.name || '', upn: me.upn, email: me.upn, objectId: me.oid }
      this.people.set(mri, { ...(this.people.get(mri) ?? {}), ...this.me })
      if (changed) this.emit('record-updated', this.record)
    }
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
  private noteSync(e?: unknown): void {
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

  // Zahlen fürs Log: Chats wie in der Chatliste (ohne Kanäle, siehe snapshot), davon sichtbar
  private chatCounts(): string {
    let listed = 0
    let visible = 0
    for (const c of this.chats.values()) {
      if (c.kind === 'channel') continue
      listed++
      if (!c.hidden && c.kind !== 'system') visible++
    }
    return `${listed} Chats (${visible} sichtbar)`
  }

  async fullSync(): Promise<void> {
    if (this.syncing || !this.started || this.duplicate) return
    this.syncing = true
    // Mit wessen Werten der Abgleich startet (Log der ersten Chatliste)
    const csaSource = this.engine.tokens.source('csa')
    try {
      if (this.engine.tokens.has('csa')) {
        const data = await this.api.teamsAndChats()
        // Konto inzwischen entfernt: Antwort gehört nicht mehr dazu
        if (!this.started || this.duplicate) return
        this.applyCsa(data)
      } else {
        log.warn(`[${this.id}] csa noch nicht verfügbar, neuer Versuch in 5 s`)
        if (this.csaRetries++ < 24) setTimeout(() => void this.fullSync(), 5000)
      }
      this.fullSyncAt = Date.now()
      // Basis für inkrementelle Abfragen holen
      await this.deltaSync(true)
      if (!this.started) return
      // Vergleichswert im Log: Zeit vom Start bis zur ersten Chatliste, und mit wessen Werten
      if (!this.firstListLogged && this.chats.size > 0) {
        this.firstListLogged = true
        const tokens = this.engine.tokens
        const secs = ((Date.now() - (this.engine.startedAt || Date.now())) / 1000).toFixed(1)
        log.info(`[${this.id}] Erste Chatliste nach ${secs} s: ${this.chatCounts()}, ${this.teams.length} Teams, Chat-Dienst ${tokens.source('chatsvc')}, CSA ${csaSource}, Identität aus ${tokens.meSource}`)
      }
      // Beim ersten Abgleich auch den Namen des Mandanten holen, für die Kopfzeile in der Chatliste
      if (!this.initialSyncDone) void this.listTenants().catch((e: Error) => log.warn(`[${this.id}] Mandanten nicht lesbar`, e.message))
      this.initialSyncDone = true
      void this.refreshPresence()
      void this.refreshActivityCount()
    } catch (e) {
      log.warn(`[${this.id}] fullSync failed`, (e as Error).message)
      this.trackSyncFailure('full', e)
      if (!this.duplicate) this.noteSync(e)
    } finally {
      this.syncing = false
      if (this.started) {
        this.scheduleSnapshot()
        this.emit('changed')
      }
    }
  }

  private applyCsa(data: any): void {
    const myMri = this.record.mri ?? ''
    const pinned = new Set<string>()
    const cf = data?.conversationFolders ?? {}
    if (cf.folderHierarchyVersion) this.folderVersion = cf.folderHierarchyVersion
    const rawFolders: any[] = (cf.conversationFolders ?? []).filter((f: any) => !f.isDeleted)
    for (const f of rawFolders) {
      if (/favorites|pinned/i.test(f.folderType || f.name || '')) {
        for (const it of f.conversationFolderItems ?? []) pinned.add(it.conversationId)
      }
    }
    const order: string[] = cf.conversationFolderOrder ?? []
    rawFolders.sort((a, b) => {
      const ia = order.indexOf(a.id)
      const ib = order.indexOf(b.id)
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib)
    })
    if (rawFolders.length > 0) {
      this.folders = rawFolders.map((f) => ({
        id: f.id,
        name: f.name,
        type: f.folderType,
        sort: f.sortType,
        expanded: f.isExpanded !== false,
        items: (f.conversationFolderItems ?? []).map((i: any) => i.conversationId)
      }))
    }

    const teams: Team[] = []
    this.channelIndex.clear()
    this.channelGroups.clear()
    for (const t of data?.teams ?? []) {
      const channels: Channel[] = (t.channels ?? [])
        .filter((c: any) => !c.isDeleted && c.isMember !== false)
        .map((c: any) => {
          const last = c.lastMessage
          const ch: Channel = {
            id: c.id,
            teamId: t.id,
            displayName: c.isGeneral ? 'Allgemein' : c.displayName,
            isGeneral: !!c.isGeneral,
            unread: c.isMessageRead === false && !!last && last.from !== myMri,
            lastActivity: toMs(last?.originalArrivalTime || last?.composeTime) || undefined,
            isFavorite: c.isFavorite !== false,
            membershipType: c.channelType === 1 ? 'private' : c.channelType === 2 || c.isShared ? 'shared' : 'standard',
            description: c.description || undefined
          }
          this.channelIndex.set(ch.id, ch)
          if (t.teamSiteInformation?.groupId) this.channelGroups.set(ch.id, String(t.teamSiteInformation.groupId))
          return ch
        })
        .sort((a: Channel, b: Channel) => (a.isGeneral ? -1 : b.isGeneral ? 1 : compareText(a.displayName, b.displayName)))
      teams.push({
        id: t.id,
        displayName: t.displayName,
        description: t.description || undefined,
        smtpAddress: t.smtpAddress,
        pictureETag: t.pictureETag,
        channels,
        isArchived: !!t.isArchived,
        isFavorite: t.isFavorite,
        hidden: t.isCollapsed === undefined ? false : false,
        unread: channels.some((c) => c.unread && c.isFavorite)
      })
      ;(teams[teams.length - 1] as any).groupId = t.teamSiteInformation?.groupId
    }
    this.teams = teams

    for (const c of data?.chats ?? []) {
      if (c.isConversationDeleted) continue
      let members: string[] = (c.members ?? []).map((m: any) => m.mri).filter((m: string) => m && m !== myMri)
      if (members.length === 0 && /@unq\.gbl\.spaces$/.test(c.id)) members = this.membersFromOneOnOneId(c.id)
      const me = (c.members ?? []).find((m: any) => m.mri === myMri)
      // Teams liefert bei leeren Chats ein lastMessage-Objekt mit lauter null-Feldern
      const last = c.lastMessage && (c.lastMessage.id || c.lastMessage.composeTime) ? c.lastMessage : undefined
      const kind = conversationKind(c.id, null, c)
      const lastTime = toMs(last?.originalArrivalTime || last?.composeTime)
      // Teams sortiert nach der letzten echten Nachricht, Anruf- und Systemereignisse zählen nicht.
      const sortTime = last && countsForSort(last.messageType) ? lastTime : toMs(c.createdAt)
      const prev = this.chats.get(c.id)
      const chat: ChatSummary = {
        id: c.id,
        kind,
        title: '',
        topic: c.title || c.meetingInformation?.subject || undefined,
        members,
        memberCount: (c.members ?? []).length,
        lastMessage: last
          ? {
              id: String(last.id),
              from: last.from || '',
              fromName: last.imDisplayName || '',
              text: previewText(last),
              time: lastTime,
              isMine: last.from === myMri || !!c.isLastMessageFromMe,
              event: isEventType(last.messageType) || undefined
            }
          : prev?.lastMessage,
        lastActivity: sortTime,
        unread: c.isRead === false && !c.isLastMessageFromMe,
        pinned: pinned.has(c.id),
        muted: !!(c.isMuted || me?.isMuted),
        // Besprechungs-Chats ohne Nachrichten zeigt Teams nicht an
        // Das Feld "hidden" ist bei aktiven Chats oft gesetzt, Teams zeigt sie trotzdem an.
        hidden: c.isEmptyConversation === true && !last,
        meeting: c.meetingInformation
          ? {
              joinUrl: c.meetingInformation.meetingJoinUrl,
              start: toMs(c.meetingInformation.startTime) || undefined,
              end: toMs(c.meetingInformation.endTime) || undefined
            }
          : undefined,
        consumptionHorizon: parseHorizon(c.consumptionHorizon)
      }
      if (last?.from && last.imDisplayName && !this.people.has(last.from)) {
        this.people.set(last.from, { mri: last.from, displayName: last.imDisplayName })
      }
      this.chats.set(c.id, chat)
    }

    for (const f of data?.privateFeeds ?? []) {
      if (f.id === '48:notifications') {
        this.activityHorizon = parseHorizon(f.consumptionHorizon)
      }
      if (f.id === '48:notes' && !this.chats.has('48:notes')) {
        const last = f.lastMessage
        const t = toMs(last?.originalArrivalTime || last?.composeTime)
        this.chats.set('48:notes', {
          id: '48:notes',
          kind: 'self',
          title: '',
          members: [],
          lastMessage: last ? { id: String(last.id), from: myMri, fromName: '', text: previewText(last), time: t, isMine: true } : undefined,
          lastActivity: t,
          unread: false,
          pinned: pinned.has('48:notes')
        })
      }
    }

    for (const u of data?.users ?? []) {
      if (u.mri) this.people.set(u.mri, { ...(this.people.get(u.mri) ?? {}), mri: u.mri, displayName: u.displayName || u.mri, email: u.email, upn: u.userPrincipalName })
    }

    this.queuePeople([...this.chats.values()].flatMap((c) => c.members.slice(0, 8)))
    this.recomputeTitles()
  }

  private applyFolderResponse(cf: any): void {
    if (!cf?.conversationFolders) return
    if (cf.folderHierarchyVersion) this.folderVersion = cf.folderHierarchyVersion
    const order: string[] = cf.conversationFolderOrder ?? this.folders.map((f) => f.id)
    const raw: any[] = cf.conversationFolders.filter((f: any) => !f.isDeleted)
    raw.sort((a, b) => {
      const ia = order.indexOf(a.id)
      const ib = order.indexOf(b.id)
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib)
    })
    this.folders = raw.map((f) => ({
      id: f.id,
      name: f.name,
      type: f.folderType,
      sort: f.sortType,
      expanded: f.isExpanded !== false,
      items: (f.conversationFolderItems ?? []).map((i: any) => i.conversationId)
    }))
    const fav = this.folders.find((f) => f.type === 'Favorites')
    for (const c of this.chats.values()) c.pinned = !!fav?.items.includes(c.id)
    this.scheduleSnapshot()
  }

  // Ordner-Aktionen wie die Web-App (ReorderItems, AddItem, RemoveItem)
  async folderActions(actions: Record<string, unknown>[]): Promise<void> {
    const send = () =>
      this.api.folderActions({
        folderHierarchyVersion: this.folderVersion,
        supportsAdditionalSystemGeneratedFolders: true,
        supportsSliceItems: true,
        actions
      })
    let res: any
    try {
      res = await send()
    } catch (e) {
      // Version veraltet: Ordner neu laden und einmal wiederholen
      if (e instanceof ApiError && (e.status === 412 || e.status === 409)) {
        const data = await this.api.teamsAndChats()
        this.applyFolderResponse(data?.conversationFolders)
        res = await send()
      } else throw e
    }
    this.applyFolderResponse(res)
  }

  private convToChat(conv: any, prev?: ChatSummary): ChatSummary | null {
    const id: string = conv.id
    const myMri = this.record.mri ?? ''
    const tp = conv.threadProperties ?? {}
    const kind = conversationKind(id, tp)
    if (kind === 'system') return null
    const lm = conv.lastMessage
    const hasMsg = lm && lm.id && !/^Control\//.test(lm.messagetype || '')
    const from = hasMsg ? mriFromLink(lm.from) : ''
    const time = hasMsg ? toMs(lm.originalarrivaltime || lm.composetime) : 0
    const horizon = parseHorizon(conv.properties?.consumptionhorizon)
    const lastMessage: MessagePreview | undefined = hasMsg
      ? {
          id: String(lm.id),
          from,
          fromName: lm.imdisplayname || this.people.get(from)?.displayName || '',
          text: previewText(lm),
          time,
          isMine: from === myMri,
          event: isEventType(lm.messagetype) || undefined
        }
      : prev?.lastMessage
    const lastId = lastMessage ? Number(lastMessage.id) : 0
    const unread = !!lastMessage && !lastMessage.isMine && (horizon ? lastId > horizon : (prev?.unread ?? false)) && !/^ThreadActivity/.test(lm?.messagetype || '')
    return {
      id,
      kind,
      title: prev?.title ?? '',
      topic: tp.topic ? htmlToText(tp.topic) : prev?.topic,
      members: prev?.members ?? [],
      memberCount: tp.membercount ? Number(tp.membercount) : prev?.memberCount,
      lastMessage,
      lastActivity: hasMsg && countsForSort(lm.messagetype) ? Math.max(time, prev?.lastActivity ?? 0) : prev?.lastActivity ?? toMs(tp.createdat),
      unread,
      pinned: prev?.pinned,
      muted: mutedFromAlerts(conv.properties) ?? prev?.muted,
      // Anrufereignisse machen einen leeren Besprechungs-Chat sichtbar (wie in Teams), Systemmeldungen nicht
      hidden: prev
        ? prev.hidden && !(hasMsg && !/^(ThreadActivity\/|Control\/)/i.test(lm.messagetype || ''))
        : !hasMsg && kind !== 'oneOnOne' && kind !== 'self',
      meeting: prev?.meeting,
      consumptionHorizon: horizon || prev?.consumptionHorizon
    }
  }

  // Abfragen nacheinander: Überholt eine ältere Antwort eine neuere, setzt sie lastMessage und
  // syncStateUrl zurück, und die nächste Abfrage meldet dieselbe Nachricht noch einmal.
  deltaSync(initial = false): Promise<void> {
    const run = this.deltaQueue.then(() => this.runDeltaSync(initial))
    this.deltaQueue = run.catch(() => undefined)
    return run
  }

  private async runDeltaSync(initial: boolean): Promise<void> {
    // Nach stop() (Konto entfernt) keine Abfragen und Benachrichtigungen mehr
    if (!this.started || this.duplicate || !this.engine.tokens.has('chatsvc')) return
    const touched = [...this.realtimeConvs]
    this.realtimeConvs.clear()
    let data: any
    try {
      if (this.syncStateUrl && !initial) {
        data = await this.api.conversationsByUrl(this.syncStateUrl)
      } else {
        const since = initial ? Date.now() - 14 * 24 * 3600_000 : Math.max(1, this.lastDeltaAt - 120_000)
        data = await this.api.conversations(since, initial ? 200 : 100)
      }
    } catch (e) {
      log.warn(`[${this.id}] deltaSync failed`, (e as Error).message)
      this.trackSyncFailure('delta', e)
      if (this.duplicate) return
      if (e instanceof ApiError && (e.status === 400 || e.status === 404)) this.syncStateUrl = undefined
      this.noteSync(e)
      if (this.started && touched.length > 0) this.emit('conversation-updated', touched)
      return
    }
    // Konto während der Abfrage entfernt
    if (!this.started || this.duplicate) return
    this.noteSync()
    this.lastDeltaAt = Date.now()
    if (data?._metadata?.syncState) this.syncStateUrl = data._metadata.syncState
    const changed: string[] = []
    let activityChanged = false
    for (const conv of data?.conversations ?? []) {
      const id: string = conv.id
      if (id === '48:notifications') {
        const newest = String(conv.lastMessage?.id ?? '')
        if (newest && newest !== this.lastActivityId) {
          const previous = this.lastActivityId
          this.lastActivityId = newest
          activityChanged = true
          if (previous && this.initialSyncDone) void this.notifyActivity(previous)
        }
        // Auf einem anderen Gerät gelesen: Der Zähler muss neu gerechnet werden, sonst bleibt der Punkt am Dock
        const h = parseHorizon(conv.properties?.consumptionhorizon)
        if (h && h !== this.activityHorizon) {
          this.activityHorizon = h
          activityChanged = true
        }
        continue
      }
      if (id.startsWith('48:') && id !== '48:notes') continue
      const channel = this.channelIndex.get(id)
      if (channel) {
        const lm = conv.lastMessage
        const at = toMs(lm?.originalarrivaltime || lm?.composetime)
        const from = mriFromLink(lm?.from)
        if (at && at > (channel.lastActivity ?? 0)) {
          const isNew = !!channel.lastActivity && this.initialSyncDone && !initial
          channel.lastActivity = at
          if (from !== this.record.mri) {
            const horizon = parseHorizon(conv.properties?.consumptionhorizon)
            channel.unread = !horizon || Number(lm.id) > horizon
          }
          changed.push(id)
          if (isNew && from !== this.record.mri && channel.isFavorite && !/^(ThreadActivity|Control)/.test(lm?.messagetype || '') && !isSilentMessage(lm)) {
            const team = this.teams.find((tm) => tm.id === channel.teamId)
            this.notifiedAt.set(id, Date.now())
            this.emit('notify', {
              accountId: this.id,
              conversationId: id,
              kind: 'channel',
              teamId: channel.teamId,
              title: `${lm.imdisplayname || t('Neuer Beitrag')} in ${team?.displayName ?? ''} > ${channel.displayName}`,
              body: previewText(lm),
              senderMri: from,
              messageId: String(lm.id ?? '') || undefined
            })
          }
        } else if (channel.unread && lm?.id) {
          // Keine neue Nachricht, aber auf einem anderen Gerät gelesen: Punkt und Dock-Zahl sofort anpassen
          const horizon = parseHorizon(conv.properties?.consumptionhorizon)
          if (horizon && Number(lm.id) <= horizon) {
            channel.unread = false
            changed.push(id)
          }
        }
        for (const tm of this.teams) tm.unread = tm.channels.some((c) => c.unread && c.isFavorite)
        continue
      }
      const prev = this.chats.get(id)
      const next = this.convToChat(conv, prev)
      if (!next) continue
      const isNewMessage = !!next.lastMessage && next.lastMessage.id !== prev?.lastMessage?.id
      this.chats.set(id, next)
      if (!prev || isNewMessage || prev.unread !== next.unread || prev.topic !== next.topic || prev.muted !== next.muted) changed.push(id)
      if (!prev && next.members.length === 0) {
        if (next.kind === 'oneOnOne') {
          next.members = this.membersFromOneOnOneId(id)
          this.queuePeople(next.members)
        } else if (next.kind === 'group') this.enqueueMembers(id)
      }
      const started = isNewMessage && next.kind === 'meeting' ? meetingStart(conv.lastMessage) : undefined
      if (started) {
        // Wie Teams: eigene Mitteilung mit Teilnehmen statt „Besprechung gestartet“ als Chatnachricht
        if (!initial && this.initialSyncDone && !next.muted && started.mri !== this.record.mri && !next.lastMessage?.isMine) {
          this.notifiedAt.set(id, Date.now())
          this.emit('meeting-started', {
            accountId: this.id,
            conversationId: id,
            topic: next.topic,
            name: started.name || this.people.get(started.mri)?.displayName,
            joinUrl: next.meeting?.joinUrl,
            end: next.meeting?.end,
            messageId: next.lastMessage?.id
          })
        }
      } else if (isNewMessage && !initial && this.initialSyncDone && next.unread && !next.muted && next.lastMessage && !next.lastMessage.isMine && !isSilentMessage(conv.lastMessage)) {
        const lm = next.lastMessage
        const sender = lm.fromName || this.people.get(lm.from)?.displayName || t('Neue Nachricht')
        this.notifiedAt.set(id, Date.now())
        this.emit('notify', {
          accountId: this.id,
          conversationId: id,
          kind: 'chat',
          title: next.kind === 'oneOnOne' ? sender : `${sender} in ${next.title || t('Gruppenchat')}`,
          body: lm.text || t('Neue Nachricht'),
          senderMri: lm.from,
          messageId: lm.id
        })
      }
    }
    if (changed.length > 0) {
      this.recomputeTitles()
      this.emit('conversation-updated', changed)
      this.scheduleSnapshot()
      this.emit('changed')
    }
    // Echtzeit-Ereignisse ohne neue letzte Nachricht (Bearbeitung, Reaktion): nur die Ansicht neu laden
    const extra = touched.filter((id) => !changed.includes(id))
    if (extra.length > 0) this.emit('conversation-updated', extra)
    if (activityChanged) {
      void this.refreshActivityCount()
      this.emit('activity-updated')
    }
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

  // Nach einem Sprachwechsel: Namen sofort aus den vorhandenen Daten, Vorschauen über einen neuen Abgleich
  localeChanged(): void {
    this.recomputeTitles()
    this.scheduleSnapshot()
    void this.fullSync()
  }

  private recomputeTitles(): void {
    const myMri = this.record.mri
    for (const c of this.chats.values()) {
      c.title = this.titleFor(c, myMri)
      const names: Record<string, string> = {}
      for (const m of c.members.slice(0, 20)) {
        const p = this.people.get(m)
        if (p) names[m] = p.displayName
      }
      c.memberNames = names
      if (c.lastMessage && !c.lastMessage.fromName) c.lastMessage.fromName = this.people.get(c.lastMessage.from)?.displayName ?? ''
    }
  }

  private titleFor(c: ChatSummary, myMri?: string): string {
    if (c.topic) return c.topic
    if (c.id === '48:notes') return this.me ? t('{name} (Du)', { name: this.me.displayName }) : t('Notizen (Du)')
    const others = c.members.filter((m) => m !== myMri)
    if (others.length === 0) return this.me ? t('{name} (du)', { name: this.me.displayName }) : 'Chat'
    const names = others.map((m) => this.people.get(m)?.displayName || fallbackName(m)).filter(Boolean) as string[]
    if (c.kind === 'oneOnOne') return names[0] || (c.lastMessage && !c.lastMessage.isMine ? c.lastMessage.fromName : '') || t('Unbekannt')
    if (names.length === 0) return t('Gruppenchat')
    const first = names.map((n) => (others.length > 2 ? n.split(/[\s,]+/)[0] : n))
    const shown = first.slice(0, 4).join(', ')
    return others.length > 4 ? `${shown} +${others.length - 4}` : shown
  }

  // 1:1-IDs enthalten beide Objekt-IDs: 19:<oidA>_<oidB>@unq.gbl.spaces
  private membersFromOneOnOneId(id: string): string[] {
    const m = id.match(/^19:([0-9a-f-]{36})_([0-9a-f-]{36})@unq\.gbl\.spaces$/i)
    if (!m) return []
    const mine = this.record.mri?.replace('8:orgid:', '')
    const other = m[1] === mine ? m[2] : m[1]
    return other === mine ? [] : [`8:orgid:${other}`]
  }

  // Mitglieder nacheinander laden, sonst bremst Teams mit HTTP 429
  private membersQueue: string[] = []
  private membersRunning = false
  private enqueueMembers(id: string): void {
    if (!this.membersQueue.includes(id)) this.membersQueue.push(id)
    void this.runMembersQueue()
  }
  private async runMembersQueue(): Promise<void> {
    if (this.membersRunning) return
    this.membersRunning = true
    try {
      while (this.membersQueue.length) {
        const id = this.membersQueue.shift()!
        await this.loadMembers(id)
        await new Promise((r) => setTimeout(r, 800))
      }
    } finally {
      this.membersRunning = false
    }
  }

  private async loadMembers(conversationId: string): Promise<void> {
    try {
      const t = await this.api.thread(conversationId)
      const members: string[] = (t.members ?? []).map((m: any) => m.id).filter((m: string) => m && m !== this.record.mri)
      const chat = this.chats.get(conversationId)
      if (chat) {
        chat.members = members
        if (t.properties?.topic) chat.topic = htmlToText(t.properties.topic)
        this.queuePeople(members)
        this.recomputeTitles()
        this.scheduleSnapshot()
      }
    } catch {
      /* ignore */
    }
  }

  // ---------- Personen ----------

  private queuePeople(mris: string[]): void {
    let added = false
    for (const m of mris) {
      if (!m || !m.startsWith('8:') || this.unresolvable.has(m)) continue
      const p = this.people.get(m)
      if (p && p.displayName && p.displayName !== m && (p as any).full) continue
      this.peopleQueue.add(m)
      added = true
    }
    if (added) {
      clearTimeout(this.peopleTimer)
      this.peopleTimer = setTimeout(() => void this.flushPeople(), 200)
    }
  }

  private async flushPeople(): Promise<void> {
    if (!this.engine.tokens.has('mt')) {
      this.peopleTimer = setTimeout(() => void this.flushPeople(), 3000)
      return
    }
    const all = [...this.peopleQueue]
    this.peopleQueue.clear()
    for (let i = 0; i < all.length; i += 100) {
      const chunk = all.slice(i, i + 100)
      try {
        const res = await this.api.fetchShortProfiles(chunk)
        for (const u of res?.value ?? []) {
          if (!u.mri) continue
          const p: Person & { full?: boolean } = {
            mri: u.mri,
            displayName: u.displayName || [u.givenName, u.surname].filter(Boolean).join(' ') || u.email || u.mri,
            email: u.email,
            upn: u.userPrincipalName,
            jobTitle: u.jobTitle,
            department: u.department,
            objectId: u.objectId,
            type: u.userType === 'Guest' ? 'guest' : u.type === 'Bot' ? 'bot' : 'user',
            full: true
          }
          this.people.set(u.mri, p)
        }
      } catch (e) {
        log.warn(`[${this.id}] fetchShortProfile failed`, (e as Error).message)
      }
      // Externe Personen (andere Organisationen) liefert nur fetchFederated
      const missing = chunk.filter((m) => !(this.people.get(m) as any)?.full)
      if (missing.length) {
        try {
          const res = await this.api.fetchFederated(missing)
          for (const u of res?.value ?? []) {
            const mri = u.mri || missing.find((m) => m.endsWith(u.objectId ?? '__'))
            if (!mri) continue
            this.people.set(mri, {
              mri,
              displayName: u.displayName || [u.givenName, u.surname].filter(Boolean).join(' ') || u.email || mri,
              email: u.email,
              upn: u.userPrincipalName,
              jobTitle: u.jobTitle,
              objectId: u.objectId,
              type: 'guest',
              full: true
            } as Person & { full: boolean })
          }
        } catch {
          /* ignorieren */
        }
        for (const m of missing) if (!(this.people.get(m) as any)?.full) this.unresolvable.add(m)
      }
    }
    this.recomputeTitles()
    this.scheduleSnapshot()
    this.savePeopleCache()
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

  private savePeopleCache(): void {
    try {
      writeFileSync(this.peopleCacheFile(), JSON.stringify([...this.people.values()]))
    } catch {
      /* ignore */
    }
  }

  // Mandanten des Kontos, wie sie der Mandantenwechsel der Web-App anzeigt
  async listTenants(): Promise<TenantInfo[]> {
    const raw = await this.api.json('mt', `${this.api.base('mt')}/beta/users/tenantsv2?invalidate=${Date.now()}`)
    const tenants = parseTenants(raw, this.record.tenantId)
    // Name des eigenen Mandanten für die Kopfzeile in der Chatliste merken
    const own = tenants.find((t) => t.current)
    if (own?.tenantName && own.tenantName !== this.record.tenantName) {
      this.record = { ...this.record, tenantName: own.tenantName }
      this.emit('record-updated', this.record)
    }
    return tenants
  }

  async getPeople(mris: string[]): Promise<Person[]> {
    const missing = mris.filter((m) => m.startsWith('8:') && !(this.people.get(m) as any)?.full)
    if (missing.length && this.engine.tokens.has('mt')) {
      this.peopleQueue = new Set([...this.peopleQueue, ...missing])
      await this.flushPeople()
    }
    return mris.map((m) => this.people.get(m) ?? { mri: m, displayName: m })
  }

  // Wen man im Kanal mit @ erwähnen kann. Die Mitgliederliste bleibt zehn Minuten gemerkt, damit
  // nicht jedes Öffnen des Kanals sie neu lädt.
  private channelMembers = new Map<string, { at: number; mris: Promise<string[]> }>()

  async getChannelMembers(teamId: string, channelId: string): Promise<Person[]> {
    const source = mentionMembersThread(teamId, channelId, this.channelIndex.get(channelId))
    let hit = this.channelMembers.get(source)
    if (!hit || Date.now() - hit.at >= 10 * 60_000) {
      const entry = { at: Date.now(), mris: this.loadThreadMembers(source) }
      this.channelMembers.set(source, entry)
      // Fehler nicht merken, der nächste Versuch fragt neu
      entry.mris.catch(() => this.channelMembers.get(source) === entry && this.channelMembers.delete(source))
      hit = entry
    }
    // Namen jedes Mal aus dem Personenspeicher: Fehlte beim ersten Mal das Token, kommen sie beim
    // nächsten @. Nicht auflösbare nicht bei jedem Tastendruck neu anfragen.
    const mris = await hit.mris
    await this.getPeople(mris.filter((m) => !this.unresolvable.has(m)))
    return mris
      .map((m) => this.people.get(m))
      .filter((p): p is Person => !!p?.displayName && p.displayName !== p.mri)
      .sort((a, b) => compareText(a.displayName, b.displayName))
  }

  // Große Teams: nur die ersten 1000 Mitglieder, weitere findet die Verzeichnissuche
  private async loadThreadMembers(threadId: string): Promise<string[]> {
    const mris = new Set<string>()
    let next: string | undefined
    do {
      const page = await this.api.threadMembers(threadId, next)
      for (const m of threadMemberMris(page, this.record.mri)) mris.add(m)
      next = typeof page?.nextLink === 'string' && page.nextLink !== next ? page.nextLink : undefined
    } while (next && mris.size < 1000)
    return [...mris].slice(0, 1000)
  }

  // GIFs für den GIF-Knopf im Eingabefeld. Ein leerer Suchbegriff liefert, was Giphy gerade beliebt findet.
  async searchGifs(query: string): Promise<Gif[]> {
    return parseGiphys(await this.api.searchGiphy(query.trim(), getLocale()))
  }

  // contacts: auch Kontakte nur mit Mailadresse (Externe, frühere Empfänger). Die gehen nur in Mail
  // und Termin, Chat, Anruf und Erwähnung brauchen eine Teams-Kennung.
  async searchPeople(query: string, contacts = false): Promise<Person[]> {
    const q = query.trim()
    if (!q) return []
    // Personen aus Chats und Kanälen, auch wenn die Suche gerade nicht antwortet
    const local = [...this.people.values()].filter((p) => p.mri !== this.record.mri && matchesPerson(p, q)).slice(0, 8)
    let found: Person[]
    try {
      // Substrate sortiert nach Relevanz, wie das Feld „An“ in Teams: Wem man oft schreibt, der steht oben
      const directory = parseSubstratePeople(await this.api.searchSubstrate(q), this.record.mri).filter((p) => contacts || !isContact(p))
      for (const p of directory) if (!isContact(p) && !this.people.has(p.mri)) this.people.set(p.mri, p)
      found = mergePeople([directory, local])
    } catch {
      let mt: Person[] = []
      try {
        const res = await this.api.searchUsersMt(q)
        mt = (res?.value ?? res ?? [])
          .filter((u: any) => u.mri && u.mri !== this.record.mri)
          .map((u: any) => ({ mri: u.mri, displayName: u.displayName, email: u.email, upn: u.userPrincipalName, jobTitle: u.jobTitle, objectId: u.objectId }))
      } catch (e) {
        log.warn(`[${this.id}] people search failed`, (e as Error).message)
      }
      found = mergePeople([mt, local])
    }
    return found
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

  // ---------- Snapshot ----------

  scheduleSnapshot(): void {
    clearTimeout(this.snapshotTimer)
    this.snapshotTimer = setTimeout(() => this.emit('snapshot', this.snapshot()), 250)
  }

  snapshot(): AccountSnapshot {
    const people: Record<string, Person> = {}
    for (const [k, v] of this.people) people[k] = { mri: v.mri, displayName: v.displayName, email: v.email, upn: v.upn, jobTitle: v.jobTitle, department: v.department, objectId: v.objectId }
    const presence: Record<string, Presence> = {}
    for (const [k, v] of this.presence) presence[k] = v
    return {
      accountId: this.id,
      me: this.me,
      // Kanal-Unterhaltungen ohne Team (z.B. verlassene Teams) nicht anzeigen
      chats: sortChats([...this.chats.values()].filter((c) => c.kind !== 'channel')),
      teams: this.teams,
      folders: this.folders,
      people,
      presence,
      syncedAt: Date.now()
    }
  }

  // ---------- Nachrichten ----------

  private names = (mri: string): string | undefined => this.people.get(mri)?.displayName
  // Eigene Nachrichten: properties, die beim Bearbeiten wieder mitgehen müssen (editProperties)
  private editProps = new Map<string, Record<string, unknown>>()

  private toMessage(raw: any): Message {
    const msg = mapChatsvcMessage(raw, this.record.mri ?? '', this.names)
    if (msg.isMine) this.rememberEditProps(msg.conversationId, msg.id, editProperties(raw.properties))
    // Weitergeleitet: Vom ursprünglichen Absender steht nur die MRI dabei, den Namen nachladen (Chat, Kanal, Thread)
    if (msg.forwarded && !msg.forwarded.fromName) this.queuePeople([msg.forwarded.from])
    return msg
  }

  private rememberEditProps(conversationId: string, messageId: string, props: Record<string, unknown>): void {
    const key = `${conversationId}|${messageId}`
    this.editProps.delete(key)
    this.editProps.set(key, props)
    if (this.editProps.size > 2000) this.editProps.delete(this.editProps.keys().next().value!)
  }

  async getMessages(conversationId: string, before?: number): Promise<Message[]> {
    const toMessages = (r: any): Message[] =>
      (r?.messages ?? []).filter((m: any) => !/^Control\//.test(m.messagetype || '')).map((m: any) => this.toMessage(m))
    let res: any
    let msgs: Message[]
    if (before) {
      const link = this.olderLinks.get(conversationId, before)
      if (!link) return []
      res = await this.api.messagesByUrl(link)
      msgs = toMessages(res)
    } else {
      res = await this.api.messages(conversationId, 60)
      msgs = toMessages(res)
    }
    const back = res?._metadata?.backwardLink
    if (back && msgs.length) this.olderLinks.set(conversationId, Math.min(...msgs.map((m) => m.time)), back)
    const unknown = [...new Set(msgs.map((m) => m.from).filter((f) => f && !this.people.has(f)))]
    if (unknown.length) this.queuePeople(unknown)
    for (const m of msgs) {
      if (m.from && m.fromName && !this.people.has(m.from)) this.people.set(m.from, { mri: m.from, displayName: m.fromName })
    }
    return msgs.sort((a, b) => a.time - b.time || Number(a.id) - Number(b.id))
  }

  async getChannelThreads(teamId: string, channelId: string): Promise<ChannelThread[]> {
    try {
      const res = await this.api.channelPosts(teamId, channelId, 30)
      const chains: any[] = res?.replyChains ?? []
      const threads: ChannelThread[] = []
      for (const ch of chains) {
        const msgs: Message[] = (ch.messages ?? [])
          .filter((m: any) => !/^Control\//.test(m.messageType || m.messagetype || ''))
          .map((m: any) => this.toMessage({ ...m, conversationId: channelId }))
          .sort((a: Message, b: Message) => a.time - b.time)
        const rootId = String(ch.id ?? msgs[0]?.parentId ?? msgs[0]?.id)
        const root = msgs.find((m) => m.id === rootId) ?? msgs[0]
        if (!root) continue
        const replies = msgs.filter((m) => m !== root)
        threads.push({ id: rootId, root, replies, replyCount: Math.max(replies.length, Number(ch.replyCount ?? 0) || 0), lastActivity: msgs[msgs.length - 1]?.time ?? root.time })
      }
      if (threads.length > 0) return threads.sort((a, b) => a.lastActivity - b.lastActivity)
    } catch (e) {
      log.warn(`[${this.id}] csa channel failed, fallback chatsvc`, (e as Error).message)
    }
    const res = await this.api.messages(channelId, 200)
    const msgs: Message[] = (res?.messages ?? [])
      .filter((m: any) => !/^Control\//.test(m.messagetype || ''))
      .map((m: any) => this.toMessage(m))
    const byRoot = new Map<string, Message[]>()
    for (const m of msgs) {
      const root = m.parentId ?? m.id
      if (!byRoot.has(root)) byRoot.set(root, [])
      byRoot.get(root)!.push(m)
    }
    const threads: ChannelThread[] = []
    for (const [rootId, list] of byRoot) {
      list.sort((a, b) => a.time - b.time)
      const root = list.find((m) => m.id === rootId) ?? list[0]
      const replies = list.filter((m) => m !== root)
      threads.push({ id: rootId, root, replies, replyCount: replies.length, lastActivity: list[list.length - 1].time })
    }
    return threads.sort((a, b) => a.lastActivity - b.lastActivity)
  }

  async getThreadReplies(channelId: string, rootId: string): Promise<Message[]> {
    const res = await this.api.messages(`${channelId};messageid=${rootId}`, 200)
    return (res?.messages ?? [])
      .filter((m: any) => !/^Control\//.test(m.messagetype || ''))
      .map((m: any) => this.toMessage(m))
      .sort((a: Message, b: Message) => a.time - b.time)
  }

  // Lädt die Dateien hoch und gibt sie im Chat für alle Mitglieder frei. Im Kanal gilt die
  // Berechtigung des Teams, dort teilt auch die Web-App nicht.
  private async uploadChatFiles(conversationId: string, files: ChatFile[]): Promise<Record<string, unknown>[]> {
    const channel = this.channelIndex.has(conversationId)
    let target: UploadTarget
    const graph = (url: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => this.api.files(url, init)
    if (channel) {
      const groupId = this.channelGroups.get(conversationId)
      if (!groupId) throw new Error(t('Für diesen Kanal kennt Teams keinen Dateiordner.'))
      target = await channelFilesTarget(graph, groupId, conversationId)
    } else {
      this.chatFilesTarget ??= chatFilesTarget(graph).catch((e) => {
        if (e instanceof ApiError && (e.status === 401 || e.status === 403 || e.status === 404)) throw new Error(t('Dieses Konto hat kein OneDrive, darum lassen sich hier keine Dateien senden.'))
        throw e
      })
      target = await this.chatFilesTarget.catch((e) => {
        this.chatFilesTarget = undefined
        throw e
      })
    }
    let recipients: ReturnType<typeof inviteRecipients> = []
    // Notizen an mich selbst (48:notes) haben niemanden zum Freigeben
    if (!channel && !conversationId.startsWith('48:')) {
      const members = await this.api
        .thread(conversationId)
        .then((t) => (t?.members ?? []).map((m: any) => String(m.id)) as string[])
        .catch(() => this.chats.get(conversationId)?.members ?? [])
      const others = members.filter((m) => m && m !== this.record.mri)
      recipients = inviteRecipients(others.map((mri) => ({ mri, email: this.people.get(mri)?.email })))
      // Ohne Empfänger käme die Datei an, ließe sich aber von niemandem öffnen
      if (!recipients.length) throw new Error(t('Die Mitglieder dieses Chats ließen sich nicht ermitteln, die Datei wurde nicht gesendet.'))
    }
    const out: Record<string, unknown>[] = []
    for (const f of files) {
      const item = await uploadDriveFile(graph, (url, init) => this.api.uploadSession(url, init), target, f.name, f.data)
      let share: { shareUrl?: string; shareId?: string } = {}
      try {
        share = await inviteMembers(graph, item, recipients)
      } catch (e) {
        log.warn(`[files] Freigabe fehlgeschlagen: ${(e as Error).message}`)
        throw new Error(t('{name} liegt in deinem OneDrive, ließ sich aber nicht für die Chatmitglieder freigeben.', { name: item.name }))
      }
      out.push(filesEntry(item, { ...share, channel }))
    }
    return out
  }

  async sendMessage(
    conversationId: string,
    html: string,
    opts: { replyToId?: string; subject?: string; importance?: 'normal' | 'high' | 'urgent'; files?: ChatFile[]; clientMessageId?: string } = {}
  ): Promise<Message> {
    // Die iPhone-App gibt ihre eigene mit, damit ein erneuter Versuch dieselbe Nachricht meint
    const cmid = opts.clientMessageId ?? clientMessageId()
    const target = opts.replyToId ? `${conversationId};messageid=${opts.replyToId}` : conversationId
    const mentions = outgoingMentions(html)
    html = mentions.html
    // Eingefügte Bilder kommen als data:-URL aus dem Eingabefeld und gehen vorher zu Teams
    const images = await replaceInlineImages(html, (data, mime) => this.api.uploadImage(conversationId, data, mime))
    html = images.html
    // Dateien liegen danach im OneDrive bzw. Kanalordner, die Nachricht verweist darauf
    const files = opts.files?.length ? await this.uploadChatFiles(conversationId, opts.files) : []
    const body = {
      content: html,
      messagetype: 'RichText/Html',
      contenttype: 'text',
      amsreferences: images.ids,
      clientmessageid: cmid,
      imdisplayname: this.me?.displayName ?? this.record.displayName ?? '',
      properties: {
        importance: opts.importance && opts.importance !== 'normal' ? opts.importance : '',
        subject: opts.subject ?? '',
        ...(files.length ? { files: JSON.stringify(files) } : {}),
        ...(mentions.entries.length ? { mentions: JSON.stringify(mentions.entries) } : {})
      }
    }
    const res = await this.api.sendMessage(target, body)
    const id = String(res?.OriginalArrivalTime ?? Date.now())
    this.rememberEditProps(conversationId, id, editProperties(body.properties))
    const chat = this.chats.get(conversationId)
    const msg: Message = {
      id,
      conversationId,
      clientMessageId: cmid,
      type: 'RichText/Html',
      kind: 'text',
      from: this.record.mri ?? '',
      fromName: body.imdisplayname,
      isMine: true,
      time: Number(id) || Date.now(),
      html,
      text: htmlToText(html),
      subject: opts.subject || undefined,
      importance: opts.importance === 'normal' ? undefined : opts.importance,
      reactions: [],
      attachments: files.map((f) => ({ kind: 'file' as const, name: String(f.fileName), url: String(f.objectUrl), fileType: String(f.fileType) })),
      ...(mentions.mentions.length ? { mentions: mentions.mentions } : {}),
      parentId: opts.replyToId
    }
    if (chat) {
      chat.lastMessage = { id, from: msg.from, fromName: msg.fromName, text: msg.text.slice(0, 200), time: msg.time, isMine: true }
      chat.lastActivity = msg.time
      chat.unread = false
      chat.hidden = false
      this.scheduleSnapshot()
    }
    setTimeout(() => void this.deltaSync(), 1500)
    return msg
  }

  async editMessage(conversationId: string, messageId: string, html: string): Promise<void> {
    const mentions = outgoingMentions(html)
    const kept = this.editProps.get(`${conversationId}|${messageId}`)
    const images = await replaceInlineImages(mentions.html, (data, mime) => this.api.uploadImage(conversationId, data, mime))
    await this.api.editMessage(conversationId, messageId, {
      content: images.html,
      messagetype: 'RichText/Html',
      contenttype: 'text',
      amsreferences: amsImageIds(images.html),
      imdisplayname: this.me?.displayName ?? '',
      // Teams ersetzt beim Bearbeiten alle properties: die bisherigen mitschicken, dazu die Erwähnungen.
      ...(kept || mentions.entries.length ? { properties: { ...kept, mentions: JSON.stringify(mentions.entries) } } : {})
    })
  }

  // Weiterleiten an jedes Ziel einzeln, wie die Teams-Web-App (sie schickt nie mehrere Ziele in einem Aufruf).
  // Eine Person ohne Chat bekommt einen neuen 1:1-Chat. Scheitert ein Ziel, gehen die übrigen trotzdem raus.
  // Rückgabe: je Ziel null oder der Fehler, damit der Dialog nur die gescheiterten noch einmal anbietet.
  async forwardMessage(message: { id: string; conversationId: string }, targets: ForwardTarget[], comment: string): Promise<(string | null)[]> {
    const out: (string | null)[] = []
    for (const target of targets) {
      try {
        const id = target.kind === 'person' ? await this.createChat([target.mri]) : target.id
        const body = forwardBody(id, message.id, comment, { clientMessageId: clientMessageId(), displayName: this.me?.displayName ?? this.record.displayName ?? '' })
        const error = forwardError(await this.api.forwardMessages(message.conversationId, body))
        if (error) throw new Error(error)
        const chat = this.chats.get(id)
        if (chat) chat.hidden = false
        out.push(null)
      } catch (e) {
        log.warn(`[forward] Weiterleiten fehlgeschlagen: ${(e as Error).message}`)
        out.push((e as Error).message || String(e))
      }
    }
    setTimeout(() => void this.deltaSync(), 1500)
    return out
  }

  async deleteMessage(conversationId: string, messageId: string): Promise<void> {
    await this.api.deleteMessage(conversationId, messageId)
  }

  async setReaction(conversationId: string, messageId: string, key: string, on: boolean): Promise<void> {
    await this.api.setEmotion(conversationId, messageId, key, on)
  }

  async markRead(conversationId: string, messageId: string): Promise<void> {
    const chat = this.chats.get(conversationId)
    const channel = this.channelIndex.get(conversationId)
    const already = chat ? !chat.unread && (chat.consumptionHorizon ?? 0) >= Number(messageId) : channel ? !channel.unread : false
    if (already) return
    await this.api.setConsumptionHorizon(conversationId, `${messageId};${Date.now()};${messageId}`)
    if (chat) {
      chat.unread = false
      chat.consumptionHorizon = Number(messageId)
    }
    if (channel) {
      channel.unread = false
      for (const tm of this.teams) tm.unread = tm.channels.some((c) => c.unread && c.isFavorite)
    }
    this.scheduleSnapshot()
    this.emit('changed')
  }

  async setChatMuted(conversationId: string, muted: boolean): Promise<void> {
    await this.api.setConversationAlerts(conversationId, !muted)
    const chat = this.chats.get(conversationId)
    if (chat) chat.muted = muted
    this.scheduleSnapshot()
    this.emit('changed')
  }

  // Lesestand der anderen Teilnehmer (Nachrichten-ID bis zu der gelesen wurde)
  async getReadHorizons(conversationId: string): Promise<Record<string, number>> {
    const res = await this.api.consumptionHorizons(conversationId)
    const out: Record<string, number> = {}
    for (const h of res?.consumptionhorizons ?? []) {
      if (!h.id || h.id === this.record.mri) continue
      out[h.id] = parseHorizon(h.consumptionhorizon)
    }
    return out
  }

  async sendTyping(conversationId: string): Promise<void> {
    await this.api.sendMessage(conversationId, { content: '', messagetype: 'Control/Typing', contenttype: 'Application/Message' }).catch(() => undefined)
  }

  async createChat(mris: string[], topic?: string): Promise<string> {
    const me = this.record.mri
    if (!me) throw new Error(t('Eigenes Konto noch nicht bekannt'))
    if (mris.length === 1 && !topic) {
      const existing = [...this.chats.values()].find((c) => c.kind === 'oneOnOne' && c.members.length === 1 && c.members[0] === mris[0])
      if (existing) return existing.id
    }
    const members = [me, ...mris].map((id) => ({ id, role: 'Admin' }))
    const props: Record<string, unknown> =
      mris.length === 1 && !topic
        ? { threadType: 'chat', fixedRoster: true, uniquerosterthread: true, chatFilesIndexId: '2' }
        : { threadType: 'chat', fixedRoster: false, uniquerosterthread: false, chatFilesIndexId: '2', ...(topic ? { topic } : {}) }
    const res = await this.api.createThread(members, props)
    if (!res.ok) throw new ApiError(res.status, t('Chat konnte nicht erstellt werden ({status})', { status: res.status }), await res.text().catch(() => ''))
    const loc = res.headers.get('location') || ''
    const m = loc.match(/threads\/([^/?]+)/)
    let id = m ? decodeURIComponent(m[1]) : ''
    if (!id) {
      const j = await res.json().catch(() => ({}))
      id = j?.threadResource?.id || j?.id || ''
    }
    if (!id) throw new Error(t('Chat-ID unbekannt'))
    if (!this.chats.has(id)) {
      this.chats.set(id, {
        id,
        kind: mris.length === 1 && !topic ? 'oneOnOne' : 'group',
        title: '',
        topic,
        members: mris,
        lastActivity: Date.now(),
        unread: false
      })
      this.queuePeople(mris)
      this.recomputeTitles()
      this.scheduleSnapshot()
    }
    return id
  }

  // ---------- Kalender, Aktivität, Anrufe ----------

  // Kalender für die Seitenleiste, zehn Minuten zwischengespeichert. Ohne Graph- und Outlook-Token
  // oder wenn beide scheitern, steht nur der Hauptkalender da (den lädt die App auch über Teams).
  private calendarList?: { at: number; list: Promise<CalendarInfo[]> }

  getCalendars(): Promise<CalendarInfo[]> {
    const c = this.calendarList
    if (c && Date.now() - c.at < 10 * 60_000) return c.list
    const only: CalendarInfo[] = [{ id: 'default', name: t('Kalender'), isDefault: true }]
    const list = this.api.calendars().then((r) => {
      if (!r) return undefined
      return mapCalendars(r.list, { defaultId: r.defaultId, upn: this.record.upn, defaultName: t('Kalender') })
    })
    const entry = {
      at: Date.now(),
      list: list.then(
        (l) => {
          // Nur eine echte Liste merken, ohne Token kommt sie vielleicht gleich
          if (!l && this.calendarList === entry) this.calendarList = undefined
          return l ?? only
        },
        (e) => {
          if (this.calendarList === entry) this.calendarList = undefined
          log.warn(`[calendar] Kalenderliste nicht abrufbar: ${(e as Error).message}`)
          return only
        }
      )
    }
    this.calendarList = entry
    return entry.list
  }

  // Termine der gewählten Kalender, ohne Auswahl des Hauptkalenders. Nacheinander, weil Exchange schon bei
  // wenigen gleichzeitigen Anfragen je Postfach drosselt. Ein Kalender, der scheitert, fehlt nur selbst.
  async getCalendar(start: number, end: number, calendarIds: string[] = ['default']): Promise<CalendarEvent[]> {
    const from = new Date(start).toISOString()
    const to = new Date(end).toISOString()
    const out: CalendarEvent[] = []
    let firstError: unknown
    let answered = 0
    for (const id of new Set(calendarIds)) {
      try {
        const { source, data } = id === 'default' ? await this.api.calendarView(from, to) : await this.api.calendarViewOf(id, from, to)
        for (const e of mapCalendarItems(source, data)) out.push({ ...e, calendarId: id })
        answered++
      } catch (e) {
        firstError ??= e
      }
    }
    if (calendarIds.length && !answered) throw firstError
    return out.sort((a, b) => a.start - b.start)
  }

  async getEventAttendees(eventId: string): Promise<EventAttendees> {
    const { source, data: e } = await this.api.eventDetails(eventId)
    // mt: organizerAddress, Outlook: Organizer, Graph: organizer
    const organizerEmail: string | undefined = e?.organizerAddress || e?.Organizer?.EmailAddress?.Address || e?.organizer?.emailAddress?.address || undefined
    // Fehlt der Einladungstext in der Antwort aus mt, über Outlook oder Graph nachfragen. Ohne Text geht es auch.
    const body =
      eventBodyText(e) ??
      (source === 'mt' ? eventBodyText((await this.api.eventDetails(eventId, true).catch(() => undefined))?.data) : undefined)
    return { attendees: mapAttendees(e?.attendees ?? e?.Attendees, organizerEmail) ?? [], organizerEmail, body }
  }

  async createEvent(ev: NewCalendarEvent): Promise<void> {
    if (!ev.subject.trim()) throw new Error(t('Titel fehlt'))
    if (!(ev.end > ev.start)) throw new Error(t('Das Ende muss nach dem Beginn liegen'))
    const { source } = await this.api.createEvent(ev)
    log.info(`[calendar] Termin angelegt über ${source}`)
  }

  async respondToEvent(eventId: string, r: EventResponse): Promise<void> {
    const { source } = await this.api.respondToEvent(eventId, r)
    log.info(`[calendar] Antwort ${r.reply} über ${source}${r.sendResponse ? '' : ' (ohne Mail an den Organisator)'}`)
  }

  getEventSeriesId(eventId: string): Promise<string | undefined> {
    return this.api.eventSeriesId(eventId)
  }

  async deleteEvent(eventId: string, series = false): Promise<void> {
    const { source } = await this.api.deleteEvent(eventId)
    log.info(`[calendar] ${series ? 'Serie' : 'Termin'} gelöscht über ${source}`)
  }

  // ---------- E-Mail ----------

  // Profilbilder zu Absendern und Empfängern: Adresse → MRI, dann wie in Chats (media-protocol.ts)
  private mailPeople = new MailDirectory((list) => this.lookupMailAddresses(list))

  // Erst unter den Personen aus Chats suchen, das klappt auch, wenn Teams gerade nicht antwortet
  mriForMailAddress(address: string): Promise<string | undefined> {
    const a = address.trim().toLowerCase()
    const known = mailMatches([a], [this.me, ...this.people.values()]).get(a)
    return known ? Promise.resolve(known) : this.mailPeople.resolve(a)
  }

  // Ohne Teams-Token (Anmeldung läuft) gibt es keine Suche, dann bleibt die Karte bei Name und Adresse
  async getMailPerson(address: string): Promise<Person | null> {
    if (!this.engine.tokens.has('mt')) return null
    const mri = await this.mriForMailAddress(address)
    if (!mri) return null
    const [p] = await this.getPeople([mri])
    return p && p.displayName !== mri ? p : null
  }

  private async lookupMailAddresses(list: string[]): Promise<Map<string, string>> {
    const res = await this.api.fetchShortProfilesByMail(list)
    return mailMatches(list, res?.value ?? [])
  }

  // Welche Ordner-ID zu welchem Standardordner gehört, ändert sich nicht: einmal je Sitzung fragen.
  // Was scheitert, fragt der nächste Abruf erneut, was es nicht gibt (404, z. B. kein Archiv), nicht mehr.
  private mailKinds = new Map<string, MailFolderKind>()
  // Alle Lesezugriffe auf das Postfach teilen sich vier Plätze, Geöffnetes vor Vorgeladenem. Exchange
  // drosselt schon bei wenigen gleichzeitigen Anfragen je Postfach (429, im Live-Test bei sieben).
  private mailLimit = new Limiter(4)
  private mailImages = new MailImageStore({
    list: (id, high) => this.mailLimit.run(() => listAttachments(this.api, id), high, id).then((att) => inlineToLoad(att.map(mapAttachment))),
    promote: (id) => this.mailLimit.promote(id),
    fetch: async (id, attachmentId, high) => {
      const full = await this.mailLimit.run(() => this.api.mailAttachment(id, attachmentId), high, id)
      const cid = contentId(full?.contentId)
      if (!cid || typeof full?.contentBytes !== 'string') return undefined
      return { cid, type: String(full.contentType || 'application/octet-stream'), data: Buffer.from(full.contentBytes, 'base64') }
    }
  })
  private mailKindsDone = new Set<MailFolderKind>()
  // Gleichzeitige Abrufe (Neu laden während des Zwei-Minuten-Abrufs) teilen sich einen
  private mailFoldersRun?: Promise<MailFolder[]>

  // Gleichzeitig, über das Limit des Postfachs: nacheinander kostete das beim ersten Laden ein Vielfaches
  // Hinter geöffneten Mails und Listen: Die Liste ist wichtiger als die Symbole der Ordner.
  private async resolveMailKinds(): Promise<void> {
    await Promise.all(
      WELL_KNOWN.filter((k) => !this.mailKindsDone.has(k)).map(async (k) => {
        try {
          const f = await this.mailLimit.run(() => this.api.mailWellKnown(k), false)
          this.mailKinds.set(String(f.id), k)
          this.mailKindsDone.add(k)
        } catch (e) {
          if (e instanceof ApiError && e.status === 404) this.mailKindsDone.add(k)
        }
      })
    )
  }

  // background: vorgeladen, Geöffnetes geht vor
  getMailFolders(background = false): Promise<MailFolder[]> {
    if (this.mailFoldersRun) return this.mailFoldersRun
    const run = (async () => {
      const [list] = await Promise.all([this.mailLimit.run(() => this.api.mailFolders(), !background), this.resolveMailKinds()])
      const items: any[] = list?.value ?? []
      return sortFolders(items.map((f) => mapFolder(f, this.mailKinds.get(String(f.id)))))
    })().finally(() => {
      // Nur die eigene: Nach einem Schreiben kann schon eine neue laufen
      if (this.mailFoldersRun === run) this.mailFoldersRun = undefined
    })
    this.mailFoldersRun = run
    return run
  }

  // null, solange es noch keinen Token für Mail gibt (kein Fehler, nur noch nichts da)
  async getMailUnread(): Promise<number | null> {
    if (!this.api.hasMailToken()) return null
    const f = await this.api.mailWellKnown('inbox')
    return Number(f?.unreadItemCount) || 0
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
  private mailHandled(id: string): void {
    if (this.mailWatch.forget(id)) this.emit('changed')
  }

  // background: vorgeladen (Überfahren, nach dem Start). promoteMailList holt sie nach vorn, sobald man den Ordner öffnet.
  async listMail(folderId: string, next?: string, background = false): Promise<MailPage> {
    const res = await this.mailLimit.run(async () => this.api.mailMessages(folderId, next), !background, `list:${folderId}`)
    const items = ((res?.value ?? []) as any[]).map((m) => mapSummary(m, this.id))
    const page = { items, next: res?.['@odata.nextLink'] || undefined }
    if (folderId !== 'inbox' && this.mailKinds.get(folderId) !== 'inbox') return page
    return { ...page, items: await this.markReplied(items, background, folderId) }
  }

  // Posteingang: Welche Mails ich schon beantwortet habe, aus den gesendeten Mails seit der ältesten Mail
  // der Seite. Scheitert die Abfrage, fehlt nur der Hinweis.
  private async markReplied(items: MailSummary[], background: boolean, folderId: string): Promise<MailSummary[]> {
    const since = Math.min(...items.map((m) => m.received).filter(Boolean))
    if (!Number.isFinite(since)) return items
    try {
      // Neueste zuerst, bis zur ältesten Mail der Seite, höchstens fünf Seiten (500 gesendete Mails)
      const sent: any[] = []
      let next: string | undefined
      for (let page = 0; page < 5; page++) {
        const res = await this.mailLimit.run(() => this.api.mailSentSince(since, next), !background, `list:${folderId}`)
        sent.push(...(res?.value ?? []))
        next = res?.['@odata.nextLink'] || undefined
        if (!next) break
      }
      return markReplied(items, sent)
    } catch (e) {
      log.warn(`[${this.id}] Gesendete Mails für den Posteingang nicht geladen: ${errorSummary(e)}`)
      return items
    }
  }

  // Suche der App im ganzen Postfach (alle Ordner), Exchange sortiert die Treffer nach Datum. Teams-Einträge
  // (Anrufprotokolle, Chats) fallen weg. Bleibt davon zu wenig übrig, die nächsten Seiten dazu, höchstens vier.
  async searchMail(query: string, next?: string, top = 25): Promise<MailPage> {
    const search = exchangeMailSearch(query)
    if (!search) return { items: [] }
    const items: MailSummary[] = []
    let cursor = next
    for (let page = 0; page < 4 && items.length < top; page++) {
      const res = await this.mailLimit.run(() => this.api.mailQuery({ search, top, messageClass: true }, cursor), true)
      const raw: any[] = res?.value ?? []
      items.push(...raw.filter((m) => !isTeamsItem(m)).map((m) => mapSummary(m, this.id)))
      cursor = res?.['@odata.nextLink'] || undefined
      if (!cursor) break
    }
    return { items, next: cursor }
  }

  // Für den MCP-Server: Ordner oder ganzes Postfach, neueste zuerst
  async queryMail(q: MailQuery, next?: string): Promise<{ items: MailSummary[]; next?: string }> {
    const res = await this.api.mailQuery(q, next)
    const items: any[] = res?.value ?? []
    return { items: items.map((m) => mapSummary(m, this.id)), next: res?.['@odata.nextLink'] || undefined }
  }

  // Termin zu einer Einladungs-Mail. Fehlt er (schon abgelehnt oder gelöscht), undefined.
  async getMailEvent(mailId: string): Promise<CalendarEvent | undefined> {
    const m = await this.api.mailEvent(mailId)
    const e = m?.event
    if (!e || typeof e !== 'object') return undefined
    const [ev] = mapCalendarItems('graph', [e])
    return ev?.id && ev.start && ev.end ? ev : undefined
  }

  // Nachricht und Anhangsliste parallel, ohne die eingebetteten Bilder, damit der Text sofort steht.
  // Die Bilder holt der Leser über tmimg://mailcid (mailImage), Inline-Anhänge stehen mit isInline in
  // der Liste. background: nur vorgeladen, die geöffnete Mail geht vor.
  async getMail(id: string, background = false): Promise<MailMessage> {
    const high = !background
    const [m, att] = await Promise.all([this.mailLimit.run(() => this.api.mailMessage(id), high), this.mailLimit.run(() => listAttachments(this.api, id), high)])
    const attachments = att.map(mapAttachment)
    this.mailImages.remember(id, inlineToLoad(attachments))
    return mapMessage(m, this.id, attachments, {})
  }

  promoteMailList(folderId: string): void {
    this.mailLimit.promote(`list:${folderId}`)
  }

  // Eingebettetes Bild nach Content-ID für tmimg://mailcid, sobald es geladen ist
  mailImage(id: string, cid: string): Promise<ImageEntry | undefined> {
    return this.mailImages.image(id, cid)
  }

  // Bilder einer Mail schon laden (beim Überfahren in der Liste), hinter geöffneten Mails
  prefetchMailImages(id: string): void {
    void this.mailImages.load(id, false).catch(() => undefined)
  }

  // Verlauf für die Chat-Ansicht über alle Ordner: Anhänge je Mail für die passende Blase (ohne eingebettete
  // Bilder, nur Mails mit Anhang) und die eigenen gesendeten Mails mit ihrem neuen Teil, damit auch Antworten
  // erscheinen, die nicht in der geöffneten Mail stehen.
  async getMailThread(conversationId: string, background = false): Promise<MailThread> {
    const high = !background
    const [res] = await Promise.all([this.mailLimit.run(() => this.api.mailConversation(conversationId), high), this.resolveMailKinds()])
    const value = (res?.value ?? []) as any[]
    const sentFolderId = [...this.mailKinds].find(([, k]) => k === 'sentitems')?.[0]
    const { mine, others } = splitThread(value, { sentFolderId, address: this.record.upn })
    const found = value.filter((m) => m?.id && m.hasAttachments).slice(0, THREAD_FILE_MAILS)
    const [lists, replies] = await Promise.all([
      Promise.all(found.map((m) => this.mailLimit.run(() => listAttachments(this.api, String(m.id)), high))),
      Promise.all(
        mine.map((m) =>
          this.mailLimit.run(() => this.api.mailReply(String(m.id)), high).then(
            (r) => mapReply(r),
            (e) => (log.warn(`[${this.id}] Eigene Antwort im Verlauf nicht geladen: ${errorSummary(e)}`), undefined)
          )
        )
      )
    ])
    const files = found.flatMap((m, i): MailThreadFiles[] => {
      const attachments = lists[i].map(mapAttachment).filter((a) => !a.isInline)
      if (!attachments.length) return []
      return [{ id: String(m.id), from: mapSummary(m, this.id).from, sent: Date.parse(m.sentDateTime) || Date.parse(m.receivedDateTime) || 0, attachments }]
    })
    return { files, replies: replies.filter((r): r is MailReply => !!r), others }
  }

  // Mails einer Unterhaltung für die aufgeklappte Zeile der Liste, über alle Ordner (auch eigene gesendete),
  // neueste zuerst. Gelöschte und Junk-Mails fehlen wie in Outlook.
  async getMailConversation(conversationId: string): Promise<MailSummary[]> {
    const [res] = await Promise.all([this.mailLimit.run(() => this.api.mailConversationMails(conversationId), true), this.resolveMailKinds()])
    return conversationMails(((res?.value ?? []) as any[]).map((m) => mapSummary(m, this.id)), (id) => this.mailKinds.get(id))
  }

  // Welcher Inline-Anhang welches Bild ist, damit die Liste eingebettete Anhänge weglässt
  getMailImageIndex(id: string): Promise<Record<string, string>> {
    return this.mailImages.index(id)
  }

  // Signaturen aus Outlook: Liste mit den Standards, dann alle Texte in einer Anfrage, wie Outlook im Web
  async getMailSignatures(): Promise<MailSignatures> {
    const list = parseSignatureList(await this.mailLimit.run(() => this.api.outlookSettings(signatureListUrl()), true))
    const bodies = list.names.length
      ? parseSignatureBodies(await this.mailLimit.run(() => this.api.outlookSettings(signatureBodiesUrl(list.names), true), true), list.names)
      : []
    return mailSignatures(list, bodies)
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

  async setMailRead(id: string, isRead: boolean): Promise<void> {
    await this.api.setMailRead(id, isRead)
    if (isRead) this.mailHandled(id)
    // Eine Ordnerabfrage, die schon läuft, begann davor: Die nächste startet neu
    this.mailFoldersRun = undefined
  }

  async deleteMail(id: string): Promise<void> {
    await this.api.moveMail(id, 'deleteditems')
    this.mailHandled(id)
    this.mailFoldersRun = undefined
  }

  async archiveMail(id: string): Promise<void> {
    await this.api.moveMail(id, 'archive')
    this.mailHandled(id)
    this.mailFoldersRun = undefined
  }

  // folderId wie in getMailFolders, der Posteingang 'inbox'
  async moveMail(id: string, folderId: string): Promise<void> {
    await this.api.moveMail(id, folderId)
    this.mailHandled(id)
    this.mailFoldersRun = undefined
  }

  async setMailFlag(id: string, flagged: boolean): Promise<void> {
    await this.api.setMailFlag(id, flagged)
  }

  // Reaktionen wie in Outlook. null: Entwurf, oder der Absender hat Reaktionen abgeschaltet.
  async getMailReactions(id: string): Promise<MailReactions | null> {
    const [m, own] = await Promise.all([this.mailLimit.run(() => this.api.mailReactions(id), true), this.ownMailAddresses()])
    return mapReactions(m, own)
  }

  // Anmeldename und Absender der neuesten gesendeten Mail (siehe ownAddressUrl), einmal je Sitzung
  private ownAddresses?: Promise<string[]>
  private ownMailAddresses(): Promise<string[]> {
    const upn = this.record.upn ? [this.record.upn] : []
    this.ownAddresses ??= this.mailLimit
      .run(() => this.api.mailOwnAddress(), true)
      .then((res) => [...upn, ...((res?.value ?? []) as any[]).map((m) => String(m?.from?.emailAddress?.address ?? '')).filter(Boolean)])
      .catch((e) => {
        log.warn(`[${this.id}] Eigene Mailadresse nicht gelesen: ${errorSummary(e)}`)
        this.ownAddresses = undefined
        return upn
      })
    return this.ownAddresses
  }

  // Je Mail nacheinander und mit Abstand (REACTION_GAP_MS): Schnelle Wechsel verwirft Exchange sonst still.
  // Danach der Stand vom Server, null wenn er sich nicht lesen ließ (gesetzt ist die Reaktion trotzdem).
  private reacting = new Map<string, Promise<unknown>>()
  private reactedAt = new Map<string, number>()
  setMailReaction(id: string, reaction: MailReactionType | null): Promise<MailReactions | null> {
    const run = (this.reacting.get(id) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const wait = (this.reactedAt.get(id) ?? 0) + REACTION_GAP_MS - Date.now()
        if (wait > 0) await new Promise((r) => setTimeout(r, wait))
        try {
          await this.api.reactToMail(id, reaction)
        } finally {
          this.reactedAt.set(id, Date.now())
        }
        // Die neue Reaktion steht nicht immer sofort in allen Eigenschaften. Ließ sich nichts lesen: null
        let r: MailReactions | null = null
        let settled = false
        for (const delay of [0, 1_000, 2_000]) {
          if (delay) await new Promise((x) => setTimeout(x, delay))
          try {
            r = await this.getMailReactions(id)
            settled = reactionSettled(r, reaction)
            if (settled) break
          } catch (e) {
            log.warn(`[${this.id}] Reaktionen nicht neu geladen: ${errorSummary(e)}`)
          }
        }
        // Exchange hat die Änderung verworfen: Andere sehen weiter die alte Reaktion
        if (r && !settled) {
          log.warn(`[${this.id}] Reaktion von Exchange verworfen`)
          throw new Error(t('Exchange hat die Reaktion nicht übernommen. Versuche es in ein, zwei Minuten noch einmal.'))
        }
        return r
      })
    this.reacting.set(id, run)
    void run.finally(() => this.reacting.get(id) === run && this.reacting.delete(id)).catch(() => undefined)
    return run
  }

  // Entwurf unter „Entwürfe“ anlegen oder ändern. Scheitert ein Schritt nach dem Anlegen, kommt die ID
  // trotzdem zurück (mit error), damit die App nicht beim nächsten Speichern einen zweiten anlegt.
  async saveMailDraft(d: MailDraftSave): Promise<MailDraftSaved> {
    const big = d.add.find((f) => Buffer.from(f.data, 'base64').length > MAX_ATTACHMENT_BYTES)
    if (big) throw new ExpectedError(t('{name} ist größer als 3 MB', { name: big.name }))
    const reply = d.source && d.kind !== 'new' ? { id: d.source, kind: d.kind } : undefined
    let id = d.id
    let template: string | undefined
    let last: any
    if (!id) {
      last = await this.api.createMailDraft(reply ? replyDraftBody(d) : newDraftBody(d), reply)
      id = String(last.id)
      if (reply) template = draftTemplate(last.body)
      log.info(`[mail] Entwurf angelegt (${d.kind})`)
    }
    const added: Record<string, string> = {}
    try {
      // Eine neue Mail steht schon vollständig da, eine Antwort braucht noch Text und Empfänger
      if (d.id || reply) last = await this.api.patchMail(id, draftPatch(d, template))
      for (const f of d.add) {
        const a = await this.api.addMailAttachment(id, f)
        if (a?.id) added[f.key] = String(a.id)
      }
      for (const a of d.remove) {
        await this.api.deleteMailAttachment(id, a).catch((e) => {
          // Schon weg (etwa in Outlook entfernt): gilt als erledigt
          if (!(e instanceof ApiError && e.status === 404)) throw e
        })
      }
      if (d.add.length || d.remove.length) last = await this.api.mailModified(id)
    } catch (e) {
      log.warn(`[mail] Entwurf nicht vollständig gespeichert: ${errorSummary(e)}`)
      // Stand nach dem, was geklappt hat: Sonst hielte die App ihre eigene Änderung für eine aus Outlook
      const after = Date.parse((await this.api.mailModified(id).catch(() => undefined))?.lastModifiedDateTime)
      return { id, template, added, ...(after ? { modified: after } : {}), error: e instanceof Error ? e.message : String(e) }
    }
    const modified = Date.parse(last?.lastModifiedDateTime)
    return { id, template, added, ...(modified ? { modified } : {}) }
  }

  async sendMailDraft(id: string): Promise<void> {
    const { source } = await this.api.sendMailDraft(id)
    log.info(`[mail] gesendet über ${source}`)
  }

  async getActivity(): Promise<ActivityItem[]> {
    const res = await this.api.messages('48:notifications', 60)
    const items = (res?.messages ?? []).map((m: any) => mapActivity(m, this.names)).filter(Boolean) as ActivityItem[]
    this.activityItems = items.sort((a, b) => b.time - a.time)
    this.activityComplete = !res?._metadata?.backwardLink || (res?.messages ?? []).some((m: any) => Number(m.id) <= this.activityHorizon)
    return this.applyActivityRead()
  }

  private async refreshActivityCount(): Promise<void> {
    try {
      await this.getActivity()
    } catch {
      /* ignore */
    }
  }

  // Mitteilungen für neue Erwähnungen und Antworten im Aktivitäts-Feed (wie Teams).
  // In einem Chat meldet schon die Chat-Mitteilung die Nachricht, außer der Chat ist stummgeschaltet:
  // Erwähnungen kommen dann trotzdem durch.
  private async notifyActivity(previousId: string): Promise<void> {
    try {
      const items = await this.getActivity()
      if (!this.started) return
      const fresh = items.filter((it) => !it.read && Number(it.id) > Number(previousId) && (it.type === 'mention' || it.type === 'reply'))
      for (const it of fresh.slice(0, 3).reverse()) {
        const conv = it.conversationId ?? ''
        const chat = this.chats.get(conv)
        if (chat && !(chat.muted && it.type === 'mention')) continue
        if (!chat && !this.channelIndex.has(conv)) continue
        if (Date.now() - (this.notifiedAt.get(conv) ?? 0) < 120_000) continue
        this.emit('notify', {
          accountId: this.id,
          conversationId: conv,
          kind: 'activity',
          teamId: it.teamId,
          activityId: it.id,
          title: `${it.actorName || t('Jemand')} ${it.title}`,
          body: it.preview || it.location || '',
          senderMri: it.actor
        })
      }
    } catch {
      /* ignore */
    }
  }

  // Ist die Unterhaltung (bzw. der Aktivitätseintrag) einer Mitteilung noch ungelesen?
  isUnread(key: { conversationId: string; kind: NotifyPayload['kind']; activityId?: string }): boolean {
    if (key.kind === 'mail') return this.mailWatch.isUnread(key.conversationId)
    if (key.kind === 'activity') return !!key.activityId && !isActivityRead(key.activityId, this.activityHorizon, this.activityRead)
    if (key.kind === 'channel') return !!this.channelIndex.get(key.conversationId)?.unread
    return !!this.chats.get(key.conversationId)?.unread
  }

  private applyActivityRead(): ActivityItem[] {
    for (const it of this.activityItems) it.read = isActivityRead(it.id, this.activityHorizon, this.activityRead)
    this.activityUnread = this.activityItems.filter((i) => !i.read).length
    this.emit('changed')
    return this.activityItems
  }

  // Ein Eintrag ist angeklickt. Ist damit alles bis zu ihm gelesen, rückt der Horizont auf dem Server
  // nach, dann gilt das auch in Teams und nach einem Neustart.
  markActivityItemRead(id: string): ActivityItem[] {
    this.activityRead.add(id)
    const items = this.applyActivityRead()
    const h = advanceHorizon(
      items.map((i) => i.id),
      this.activityHorizon,
      this.activityRead
    )
    if (this.activityComplete && h > this.activityHorizon) void this.setActivityHorizon(h).catch((e: Error) => log.warn(`[activity] Horizont: ${e.message}`))
    return items
  }

  // Nacheinander schreiben: Käme ein älterer Horizont nach einem neueren an, übernähme der nächste Sync ihn
  private setActivityHorizon(h: number): Promise<void> {
    const run = this.horizonWrite.then(async () => {
      if (h <= this.activityHorizon) return
      await this.api.setConsumptionHorizon('48:notifications', `${h};${Date.now()};${h}`)
      this.activityHorizon = Math.max(this.activityHorizon, h)
    })
    this.horizonWrite = run.catch(() => undefined)
    return run
  }

  async markActivityRead(): Promise<ActivityItem[]> {
    const res = await this.api.messages('48:notifications', 1)
    const newest = res?.messages?.[0]?.id
    if (newest) await this.setActivityHorizon(Number(newest))
    return this.applyActivityRead()
  }

  async getCallHistory(): Promise<CallLogEntry[]> {
    const res = await this.api.callHistory(60)
    const myMri = this.record.mri ?? ''
    const entries = (res?.messages ?? []).map((m: any) => mapCallLog(m, myMri)).filter(Boolean) as CallLogEntry[]
    const unknown = entries.map((e) => e.peerMri).filter((m): m is string => !!m && !this.people.has(m))
    if (unknown.length) await this.getPeople(unknown)
    for (const e of entries) if (!e.peerName && e.peerMri) e.peerName = this.people.get(e.peerMri)?.displayName
    return entries.sort((a, b) => b.time - a.time)
  }
}

function countsForSort(type: string | undefined): boolean {
  return !!type && !/^(Event\/Call|ThreadActivity\/|Control\/)/i.test(type)
}

function fallbackName(mri: string): string | undefined {
  if (mri.startsWith('4:')) return mri.slice(2)
  if (mri.startsWith('28:')) return 'App'
  return undefined
}

function safeThreadId(data: unknown): string | undefined {
  try {
    const d = typeof data === 'string' ? JSON.parse(data) : data
    return (d as any)?.threadId
  } catch {
    return undefined
  }
}

// Höchstens so viele Mails eines Verlaufs nach ihren Anhängen fragen
const THREAD_FILE_MAILS = 20

async function listAttachments(api: TeamsApi, id: string): Promise<any[]> {
  try {
    const res = await api.mailAttachments(id)
    return res?.value ?? []
  } catch (e) {
    log.warn('[mail] Anhänge nicht geladen', (e as Error).message)
    return []
  }
}

// Zweiten Empfänger an einen Rückruf hängen, der schon belegt sein kann
function chain(prev: (() => void) | undefined, next: () => void): () => void {
  return () => {
    prev?.()
    next()
  }
}

// Termine aus Teams (mt), Graph oder Outlook in die gemeinsame Form
function mapCalendarItems(source: string, data: any): CalendarEvent[] {
  const items: any[] = data?.value ?? data?.events ?? (Array.isArray(data) ? data : [])
  return items
    .map((e: any): CalendarEvent => {
      if (source === 'graph' || source === 'outlook') {
        const s = e.start?.dateTime ?? e.Start?.DateTime
        const en = e.end?.dateTime ?? e.End?.DateTime
        const organizerEmail: string | undefined = e.organizer?.emailAddress?.address ?? e.Organizer?.EmailAddress?.Address
        return {
          id: e.id ?? e.Id,
          subject: e.subject ?? e.Subject ?? t('(Kein Titel)'),
          start: Date.parse(s + (/[zZ]|[+-]\d\d:\d\d$/.test(s) ? '' : 'Z')),
          end: Date.parse(en + (/[zZ]|[+-]\d\d:\d\d$/.test(en) ? '' : 'Z')),
          isAllDay: !!(e.isAllDay ?? e.IsAllDay),
          location: e.location?.displayName ?? e.Location?.DisplayName,
          organizer: e.organizer?.emailAddress?.name ?? e.Organizer?.EmailAddress?.Name,
          organizerEmail,
          joinUrl: e.onlineMeeting?.joinUrl ?? e.OnlineMeeting?.JoinUrl ?? e.onlineMeetingUrl ?? undefined,
          isOnlineMeeting: !!(e.isOnlineMeeting ?? e.IsOnlineMeeting),
          isCancelled: !!(e.isCancelled ?? e.IsCancelled),
          showAs: e.showAs ?? e.ShowAs,
          myResponse: e.responseStatus?.response ?? e.ResponseStatus?.Response,
          isPrivate: (e.sensitivity ?? '') === 'private',
          iCalUId: e.iCalUId ?? e.ICalUId ?? undefined,
          attendees: mapAttendees(e.attendees ?? e.Attendees, organizerEmail)
        }
      }
      return {
        id: e.objectId ?? e.id ?? e.iCalUID ?? String(Math.random()),
        subject: e.subject ?? t('(Kein Titel)'),
        start: toMs(e.startTime ?? e.start),
        end: toMs(e.endTime ?? e.end),
        isAllDay: !!(e.isAllDayEvent ?? e.isAllDay),
        location: e.location ?? undefined,
        organizer: e.organizerName ?? undefined,
        organizerEmail: e.organizerAddress ?? undefined,
        joinUrl: e.skypeTeamsMeetingUrl || e.onlineMeetingUrl || e.joinUrl || undefined,
        isOnlineMeeting: !!(e.isOnlineMeeting || e.skypeTeamsMeetingUrl),
        isCancelled: !!e.isCancelled,
        showAs: e.showAs,
        myResponse: e.myResponseType ?? e.responseType,
        threadId: e.skypeTeamsData ? safeThreadId(e.skypeTeamsData) : undefined,
        isPrivate: !!e.isPrivate,
        iCalUId: e.iCalUID ?? e.iCalUId ?? e.icalUid ?? undefined,
        // mt-beta liefert Teilnehmer mit, mt-v2.1 nicht (dann lädt getEventAttendees sie nach)
        attendees: mapAttendees(e.attendees, e.organizerAddress)
      }
    })
    .filter((e) => e.start && e.end)
}
