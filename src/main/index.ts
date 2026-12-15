import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, Notification, powerMonitor, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync } from 'node:fs'
import { hostname } from 'node:os'
import { basename, join } from 'node:path'
import { AccountService, type AccountRecord, type MeetingStarted, type NotifyPayload } from './account'
import { EventReminders, fetchRange, joinLink, reminderBody, REMINDER_FETCH_INTERVAL, REMINDER_TICK, startedBody } from './event-reminders'
import { ICLOUD_IMAP, ICloudAccount, type ICloudRecord, type ICloudServers } from './icloud/account'
import { canStorePasswords, loadICloud, saveICloud } from './icloud/store'
import { GOOGLE_IMAP, GoogleAccount, type GoogleRecord, type GoogleServers } from './google/account'
import { loadGoogle, saveGoogle } from './google/store'
import { GOOGLE_ENDPOINTS, GoogleAuthError, revokeToken, signIn, type GoogleClient, type SignIn } from './google/oauth'
import { GOOGLE_API } from './google/calendar'
import { CallManager } from './calls'
import { TeamsSounds } from './teams-sounds'
import { handleMediaProtocol, registerMediaScheme } from './media-protocol'
import { holdPreviewPdf } from './preview-files'
import { imageAction } from './image-actions'
import { chooseFolder, deliverAttachment, downloadsDir, saveAttachmentsTo, showSavedFile, type AttachmentFile } from './mail-files'
import { SignatureModel } from './signature-model'
import { CallNotes } from './call-notes'
import { compressAudio, NotesHelper } from './call-notes-helper'
import { AUTO_LANGUAGE, callNotesLanguage, languageCandidates } from '@shared/call-notes'
import { store } from './store'
import { PlenumSync, type SyncConnection } from './sync/plenum-sync'
import { serverEndpoints } from './sync/server-config'
import type { PlenumAccountState } from '@shared/sync/state'
import type { SyncedAccountData } from '@shared/sync/accounts'
import { createMainWindow, uiWindows, windowIcon } from './windows'
import { AppTray } from './tray'
import { MainWindow, releaseSeconds } from './main-window'
import { currentBundlePath, renameBundleAfterQuit, Updater } from './updater'
import { log } from './log'
import { migrateLegacyUserData, renamedBundlePath } from './legacy-data'
import { LiveNotifications, type NotificationKey } from './live-notifications'
import { refreshNotificationIcon } from './notification-icon'
import { appVariant, dataName, displayName, legacyDataNames } from './variant'
import { analytics } from './analytics'
import { startResourceMonitor } from './resource-monitor'
import { isAppError, setupCrashReporting, setupUiAnalytics, trackApiCall, trackApiFailure, trackFocus, usageContext, watchAccount } from './usage'
import { dockBadge } from '@shared/badge'
import { accountUses, primaryAccountId } from '@shared/accounts'
import { McpServer } from './mcp/server'
import { RemoteMcp, type StoredRemoteSecret } from './mcp/remote'
import { McpProtocol, type McpObserver } from './mcp/protocol'
import { feedbackEvent, initializeEvent, toolCallEvent, type McpEvent } from './mcp/analytics'
import { createTools, SERVER_INSTRUCTIONS } from './mcp/tools'
import { mcpAccount } from './mcp/source'
import { mcpFilesDir, pruneMcpFiles, saveMcpFile } from './mcp/files'
import type { ToolDef } from './mcp/protocol'
import { agentWorkspace, AgentService } from './agent/service'
import { displayProblem, HEADLESS_SCREEN, modeFeatures, serverModeRequested } from './server-mode'
import { handleServerPage, SERVER_PAGE_PREFIX, type ServerPageDeps } from './server-page'
import { screenFrame, screenSeq, sendScreenInput } from './remote-screen'
import { fillSignInForm, readSignInForm } from './sign-in-form'
import { listenCliSocket, type CliSocket } from './cli-socket'
import { allowSecretFiles, canStoreSecrets, decryptSecret, encryptSecret, secretStorage } from './secrets'
import { createAppTools, draftMailTool } from './agent/app-tools'
import { inProcessServer } from './agent/inprocess'
import { observedQuery } from './agent/observability'
import { AGENT_SERVER, type AgentAction } from '@shared/agent'
import { openPermissionSettings, permissions, requestPermission } from './permissions'
import { scrubText, settingsChanges, settingsSnapshot, updateEvents } from '@shared/analytics'
import type { ApiMethods } from '@shared/ipc'
import { mailKeyAction } from '@shared/mail-keys'
import { isSettingsShortcut } from '@shared/platform'
import { getLocale, resolveLocale, setLocale, setTimeFormat, t, type Locale } from '@shared/i18n'
import { PresenceSync, SYNC_EVERY } from './presence-sync'
import { eventReminderFor, type AppSettings, type DebugInfo, type NavigateRequest, type UpdateState } from '@shared/types'

// ---------- Chromium-Schalter (vor app.ready) ----------
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
// IsolateSandboxedIframes: Jede angezeigte Mail (iframe mit sandbox, ohne Skripte) bekäme sonst einen
// eigenen Renderer-Prozess, unter Linux gemessen 75 MB.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns,MediaSessionService,IsolateSandboxedIframes')
// Netzwerkdienst im Hauptprozess statt in einem eigenen Hilfsprozess (unter Linux gemessen 90 MB weniger).
// Stürzt er ab, endet damit die ganze App statt nur der Dienst; Chromium selbst macht es auf Android so.
app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2')
app.commandLine.appendSwitch('allow-loopback-in-peer-connection')
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
if (process.env.TM_DEBUG_PORT) app.commandLine.appendSwitch('remote-debugging-port', process.env.TM_DEBUG_PORT)

// Headless-Client (server-mode.ts): ohne Fenster, still gegenüber Teams, MCP-Server immer an.
// Unter Linux läuft `plenum --headless --ozone-platform=headless` ohne X-Server.
const serverMode = serverModeRequested(process.argv, process.env)
const features = modeFeatures(serverMode)
if (serverMode) {
  // Kein Dock-Symbol und kein Menü unter macOS, auch nicht kurz beim Start
  if (process.platform === 'darwin') app.setActivationPolicy('accessory')
  // Ohne Schlüsselbund (Linux-Server) Plenum-Sitzung und iCloud-Passwörter in Dateien mit 0600 (secrets.ts)
  allowSecretFiles(true)
  const ozone = app.commandLine.getSwitchValue('ozone-platform')
  const problem = displayProblem(process.platform, ozone, process.env)
  if (problem) {
    console.error(problem)
    process.exit(1)
  }
  if (ozone === 'headless') app.commandLine.appendSwitch('ozone-override-screen-size', HEADLESS_SCREEN)
  // Keine Oberfläche, die eine GPU bräuchte. Das bisschen Zeichnen fürs Anmeldefenster läuft im Hauptprozess,
  // das spart den eigenen GPU-Prozess.
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('in-process-gpu')
}

// Dev läuft mit eigenem Namen und eigenem Datenordner neben der installierten App:
// eigene Konten, Einstellungen, Anmeldungen, Logs und Instanzsperre.
// app.setName muss vor app.ready laufen, Electron leitet daraus auch den Keychain-Eintrag ab.
const variant = appVariant(app.isPackaged, app.getVersion())
const appName = displayName(variant)
app.setName(dataName(variant))

// Bis November 2026 hieß die App „Teams Everywhere“, davor „Teams Mac“. Der alte Datenordner
// enthält Konten, Einstellungen und die Anmeldungen (Partitions) und zieht einmalig um.
// PLENUM_USER_DATA_DIR startet die App mit einem eigenen Datenordner, z. B. zum Testen von Updates.
// TE_USER_DATA_DIR ist der alte Name, den der Updater von Teams Everywhere beim Neustart setzt.
const customUserDataDir = process.env.PLENUM_USER_DATA_DIR || process.env.TE_USER_DATA_DIR
// Die Skripte in updater.ts erben die Umgebung und geben nur PLENUM_USER_DATA_DIR weiter
if (customUserDataDir) process.env.PLENUM_USER_DATA_DIR = customUserDataDir
const userDataDir = customUserDataDir || join(app.getPath('appData'), dataName(variant))
const legacyDataDir = customUserDataDir
  ? undefined
  : legacyDataNames(variant)
      .map((name) => join(app.getPath('appData'), name))
      .find((dir) => existsSync(dir))
const migration = legacyDataDir ? migrateLegacyUserData(legacyDataDir, userDataDir) : 'none'
// Läuft die alte App noch, startet die App nur kurz mit einem Wegwerf-Ordner, meldet das und beendet sich.
// So entsteht der neue Ordner nicht leer, und der Umzug klappt beim nächsten Start. Scheitert das
// Verschieben, bleibt die App vorerst im alten Ordner und versucht es beim nächsten Start wieder.
// Hat ein gleichzeitiger Start den Ordner schon verschoben, gilt der neue.
const failedDir = migration === 'failed' && !existsSync(userDataDir) ? legacyDataDir : undefined
app.setPath('userData', migration === 'legacy-running' ? join(app.getPath('temp'), 'plenum-waiting') : (failedDir ?? userDataDir))

// Das erste Update auf Plenum installiert noch der Updater von Teams Everywhere, unter dem alten
// Pfad. Dann beendet sich die App, ein Skript benennt das Bundle um und startet es neu.
// Bundle-ID, Datenordner und Mitteilungsrechte bleiben dabei gleich.
if (app.isPackaged && process.platform === 'darwin' && variant !== 'dev' && migration !== 'legacy-running') {
  const target = renamedBundlePath(currentBundlePath(), appName)
  if (target && renameBundleAfterQuit(target)) app.exit(0)
}

registerMediaScheme()

if (!app.requestSingleInstanceLock()) {
  app.quit()
}

// build.appId in package.json. Sie stammt noch aus der Zeit als „Teams Everywhere“ und bleibt:
// Der Updater nimmt nur Bundles mit derselben ID an, und macOS knüpft Mitteilungen daran.
const BUNDLE_ID = 'io.github.timschulzrc.teamseverywhere'
const isMac = process.platform === 'darwin'
// Nur Linux und Windows, siehe tray.ts
const tray = new AppTray({ name: appName, show: () => showMain(), quit: () => app.quit() })

// Wird nach einer Weile im Versteck freigegeben, siehe main-window.ts
const mainWindow = new MainWindow({
  create: createMainWindow,
  quitting: () => quitting,
  releaseMs: releaseSeconds(process.env.PLENUM_UI_RELEASE_S) * 1000,
  broadcast,
  onRelease: () => log.info('Hauptfenster versteckt, Oberfläche freigegeben')
})
let settings: AppSettings
const accounts = new Map<string, AccountService>()
// Konten ohne Teams (iCloud, Google): nur Mail (lesen) und Kalender, getrennt von den Microsoft-Konten
type OtherAccount = ICloudAccount | GoogleAccount
const others = new Map<string, OtherAccount>()
let calls: CallManager
// Mitschriften von Anrufen auf dem Mac (Experiment callNotesLab)
let callNotes: CallNotes | undefined
// Klassische Teams-Töne für Klingeln und Freiton
let sounds: TeamsSounds
let updater: Updater
let mcp: McpServer
// Headless-Client: Socket (Windows: Named Pipe) für den Befehl „plenum“
let cliSocket: CliSocket | undefined
let agent: AgentService
// Optionales Plenum-Konto: Abgleich von Konten und Einstellungen mit dem Plenum-Server
let plenum: PlenumSync | undefined
// MCP von überall (mcp/remote.ts) und die letzte Verbindung von Plenum Sync dafür
let remote: RemoteMcp | undefined
let plenumConnection: SyncConnection | null = null
let quitting = false
let focusContext: { accountId?: string; conversationId?: string } = {}

function broadcast(event: string, payload: unknown): void {
  for (const w of uiWindows) if (!w.isDestroyed()) w.webContents.send('event', event, payload)
}

function accountList() {
  return [...accounts.values()].map((a) => a.info())
}

let accountsTimer: NodeJS.Timeout | undefined
let lastBadge = -1
function emitAccounts(): void {
  clearTimeout(accountsTimer)
  accountsTimer = setTimeout(() => {
    const list = accountList()
    broadcast('accounts', list)
    syncSettingsProps()
    const badge = dockBadge(list)
    if (badge !== lastBadge) log.info(`Dock-Zahl: ${badge}`)
    lastBadge = badge
    app.setBadgeCount(badge)
    tray.setUnread(badge)
    // Gelesene Unterhaltungen: Mitteilung aus der Mitteilungszentrale nehmen, wie der Punkt am Dock
    liveNotifications.closeRead(stillOpen)
  }, 150)
}

function saveRecords(): void {
  store.saveAccounts([...accounts.values()].map((a) => a.record))
  plenum?.localChanged()
}

// ---------- iCloud ----------

// Ungepackt (Entwicklung, Tests) lassen sich IMAP und CalDAV auf eigene Server umlenken:
// PLENUM_ICLOUD_IMAP=host:port[:plain|:insecure], PLENUM_ICLOUD_CALDAV=http://…
function icloudServers(): ICloudServers {
  const fetchFn: ICloudServers['fetch'] = (url, init) => fetch(url, init)
  const imapEnv = app.isPackaged ? undefined : process.env.PLENUM_ICLOUD_IMAP
  const caldav = app.isPackaged ? undefined : process.env.PLENUM_ICLOUD_CALDAV
  if (!imapEnv) return { imap: ICLOUD_IMAP, caldav, fetch: fetchFn }
  const [host, port, mode] = imapEnv.split(':')
  return { imap: { host, port: Number(port), secure: mode !== 'plain', rejectUnauthorized: mode === 'insecure' ? false : undefined }, caldav, fetch: fetchFn }
}

function otherList() {
  return [...others.values()].map((a) => a.info())
}

let othersTimer: NodeJS.Timeout | undefined
function emitOthers(): void {
  clearTimeout(othersTimer)
  othersTimer = setTimeout(() => broadcast('other-accounts', otherList()), 100)
}

function saveICloudRecords(): void {
  saveICloud([...others.values()].filter((a) => a instanceof ICloudAccount).map((a) => ({ record: a.record, password: a.password })))
  plenum?.localChanged()
}

function saveGoogleRecords(): void {
  saveGoogle(
    [...others.values()]
      .filter((a) => a instanceof GoogleAccount)
      .map((a) => ({ record: a.record, refreshToken: a.refreshToken }))
  )
}

function saveOther(acct: OtherAccount): void {
  if (acct instanceof GoogleAccount) saveGoogleRecords()
  else saveICloudRecords()
}

function addOtherService(acct: OtherAccount): void {
  others.set(acct.id, acct)
  acct.on('changed', emitOthers)
  acct.on('record-updated', () => {
    saveOther(acct)
    emitOthers()
  })
}

// ---------- Google ----------

// OAuth-Anwendung der App, beim Bauen aus GOOGLE_CLIENT_ID und GOOGLE_CLIENT_SECRET (Repo-Variable und -Secret).
// Ohne sie kann der Build kein Google-Konto anmelden. Das Secret einer Desktop-Anwendung ist nach Google kein
// Geheimnis (es steckt in jeder ausgelieferten App), PKCE schützt den Austausch.
declare const __GOOGLE_CLIENT_ID__: string
declare const __GOOGLE_CLIENT_SECRET__: string
function builtInGoogleClient(): GoogleClient | undefined {
  const clientId = (typeof __GOOGLE_CLIENT_ID__ === 'string' ? __GOOGLE_CLIENT_ID__ : '').trim()
  const clientSecret = (typeof __GOOGLE_CLIENT_SECRET__ === 'string' ? __GOOGLE_CLIENT_SECRET__ : '').trim()
  return clientId && clientSecret ? { clientId, clientSecret } : undefined
}

// Ungepackt (Entwicklung, Tests) lassen sich Anmeldung, API und IMAP auf eigene Server umlenken:
// PLENUM_GOOGLE_OAUTH=http://… (…/auth, …/token, …/revoke), PLENUM_GOOGLE_API=http://…,
// PLENUM_GOOGLE_IMAP=host:port[:plain|:insecure]
function googleServers(): GoogleServers {
  const env = (name: string) => (app.isPackaged ? undefined : process.env[name])
  const oauth = env('PLENUM_GOOGLE_OAUTH')
  const imapEnv = env('PLENUM_GOOGLE_IMAP')
  const [host, port, mode] = imapEnv?.split(':') ?? []
  return {
    imap: imapEnv ? { host, port: Number(port), secure: mode !== 'plain', rejectUnauthorized: mode === 'insecure' ? false : undefined } : GOOGLE_IMAP,
    api: env('PLENUM_GOOGLE_API') ?? GOOGLE_API,
    endpoints: oauth ? { auth: `${oauth}/auth`, token: `${oauth}/token`, revoke: `${oauth}/revoke` } : GOOGLE_ENDPOINTS,
    fetch: (url, init) => fetch(url, init)
  }
}

// Laufende Anmeldung im Browser, höchstens eine
let googleSignIn: SignIn | undefined

// Mail und Kalender eines Kontos, Microsoft, iCloud oder Google
interface MailCalendarSource {
  getMailFolders: AccountService['getMailFolders']
  getMailUnread: AccountService['getMailUnread']
  listMail: AccountService['listMail']
  searchMail: AccountService['searchMail']
  getMail: AccountService['getMail']
  getMailImageIndex: AccountService['getMailImageIndex']
  getMailThread: AccountService['getMailThread']
  getMailConversation: AccountService['getMailConversation']
  prefetchMailImages: AccountService['prefetchMailImages']
  getMailAttachment: AccountService['getMailAttachment']
  setMailRead: AccountService['setMailRead']
  deleteMail: AccountService['deleteMail']
  archiveMail: AccountService['archiveMail']
  setMailFlag: AccountService['setMailFlag']
  getCalendars: AccountService['getCalendars']
  getCalendar: AccountService['getCalendar']
  getEventAttendees: AccountService['getEventAttendees']
}

function source(id: string): MailCalendarSource {
  return others.get(id) ?? get(id)
}

// Senden und Signaturen gibt es nur in Microsoft-Konten
function microsoft(id: string): AccountService {
  if (others.has(id)) throw new Error(t('Mit iCloud- und Google-Konten kann die App bisher keine Mails senden.'))
  return get(id)
}

// Gastmandanten mit dem Mandanten ihres Hauptkontos: Sie entstanden, solange das Hauptkonto fälschlich
// einen Gastmandanten als eigenen gespeichert hatte, und zeigten dessen Chats doppelt
function markDuplicates(): void {
  for (const a of accounts.values()) {
    // Nur gegen den bestätigten Heimatmandanten: Ein alter Eintrag kann noch einen Gastmandanten tragen
    const home = a.record.parentId ? accounts.get(a.record.parentId)?.record.homeTenantId : undefined
    const dup = !!home && a.record.tenantId?.toLowerCase() === home.toLowerCase()
    // Anruf-Trouter abmelden, solange die Tokens noch da sind. Ohne Tokens startet er nicht wieder.
    if (dup && !a.isDuplicate) void calls?.stopAccount(a.id)
    a.setDuplicate(dup)
  }
}

// start: false beim App-Start, dann starten die Konten erst nach markDuplicates
function addAccountService(rec: AccountRecord, autoShowLogin: boolean, start = true): AccountService {
  const acct = new AccountService(rec, { autoShowLogin: autoShowLogin && features.autoSignIn, server: serverMode })
  accounts.set(rec.id, acct)
  // Ohne Anruf-Trouter klingelt es im Servermodus nicht, Anrufe kommen nur auf den anderen Geräten an
  if (features.calls) calls?.setupSession(acct)
  watchAccount(acct)
  acct.on('changed', emitAccounts)
  acct.on('record-updated', () => {
    saveRecords()
    markDuplicates()
    emitAccounts()
  })
  acct.on('snapshot', (s) => broadcast('snapshot', s))
  acct.on('conversation-updated', (ids) => broadcast('conversation-updated', { accountId: rec.id, conversationIds: ids }))
  acct.on('read-receipts', (ids) => broadcast('read-receipts', { accountId: rec.id, conversationIds: ids }))
  acct.on('presence', (p) => broadcast('presence', { accountId: rec.id, presence: p }))
  acct.on('typing', (t) => broadcast('typing', { accountId: rec.id, ...t }))
  acct.on('activity-updated', () => broadcast('activity-updated', { accountId: rec.id }))
  if (features.notifications) {
    // Mail für dieses Konto ausgeschaltet (Einstellungen › Konten): keine Mitteilungen zu neuen Mails
    acct.on('notify', (n) => (n.kind === 'mail' && !accountUses(settings, n.accountId, 'mail') ? undefined : showNotification(n)))
    acct.on('meeting-started', (m) => notifyMeetingStarted(m))
    // Kalender für Terminerinnerungen gleich holen, sobald das Konto verbunden ist, nicht erst beim nächsten Abruf
    acct.on('changed', () => {
      if (acct.engine.status === 'ready' && !reminderFetched.has(acct.id)) void fetchReminders(acct)
    })
  }
  if (start) acct.start()
  return acct
}

// Konten entfernen, in den Einstellungen oder auf einem anderen Gerät (Plenum-Konto). Nimmt sie sofort aus
// den Listen und der gespeicherten Liste, aufgeräumt wird danach. Gastmandanten melden sich über ihr
// Hauptkonto an und gehen mit ihm. Ein gleichzeitiges addTenant findet das Konto dann nicht mehr.
async function removeAccounts(ids: string[]): Promise<void> {
  const oth = ids.flatMap((id) => others.get(id) ?? [])
  for (const o of oth) others.delete(o.id)
  const gone: AccountService[] = []
  for (const id of ids) {
    const a = accounts.get(id)
    if (!a) continue
    for (const acct of [a, ...[...accounts.values()].filter((c) => c.record.parentId === id)]) if (!gone.includes(acct)) gone.push(acct)
  }
  for (const acct of gone) {
    accounts.delete(acct.id)
    reminders.drop(acct.id)
    reminderFetched.delete(acct.id)
  }
  if (oth.some((o) => o instanceof ICloudAccount)) saveICloudRecords()
  if (oth.some((o) => o instanceof GoogleAccount)) saveGoogleRecords()
  if (gone.length) saveRecords()
  for (const o of oth) {
    await o.stop()
    // Google: Zugriff der App auf das Konto gleich zurückziehen
    if (o instanceof GoogleAccount && o.refreshToken) void revokeToken(googleServers().endpoints, o.refreshToken)
  }
  if (oth.length) emitOthers()
  // Vom Abgleich gesetzten Status zurücknehmen, solange die Konten noch angemeldet sind
  await Promise.all(gone.map((acct) => presenceSync?.drop(acct.id, () => acct.setMyPresence('Reset'))))
  for (const acct of gone) {
    await calls.removeAccount(acct.id)
    await acct.stop()
    await acct.engine.clearData().catch(() => undefined)
  }
  if (gone.length) emitAccounts()
}

// Konten, die ein anderes Gerät ins Plenum-Konto gebracht hat. Microsoft-Konten warten auf die Anmeldung
// (die Adresse ist schon eingetragen), iCloud-Konten auf das app-spezifische Passwort.
function addSyncedAccounts(list: { key: string; data: SyncedAccountData }[]): void {
  const mainByKey = new Map<string, string>()
  for (const a of accounts.values()) if (!a.record.parentId && a.record.upn) mainByKey.set(`ms:${a.record.upn.trim().toLowerCase()}`, a.id)
  let ms = false
  let ic = false
  for (const { key, data } of list) {
    if (data.kind === 'icloud') {
      // Ohne Schlüsselbund lässt sich auch das Passwort später nicht speichern
      if (!canStorePasswords()) continue
      if ([...others.values()].some((a) => a instanceof ICloudAccount && a.record.appleId.toLowerCase() === data.appleId.toLowerCase())) continue
      const rec: ICloudRecord = { id: randomUUID().slice(0, 8), appleId: data.appleId, displayName: data.displayName, address: data.address, mailUser: data.mailUser, createdAt: Date.now() }
      const acct = new ICloudAccount(rec, '', icloudServers())
      addOtherService(acct)
      acct.start()
      ic = true
      continue
    }
    const parentId = data.parentKey ? mainByKey.get(data.parentKey) : undefined
    if (data.parentKey && !parentId) continue
    if (!data.parentKey && mainByKey.has(key)) continue
    const rec: AccountRecord = {
      id: randomUUID().slice(0, 8),
      upn: data.upn,
      tenantId: data.tenantId,
      homeTenantId: data.parentKey ? undefined : data.homeTenantId,
      tenantName: data.tenantName,
      displayName: data.displayName,
      mri: data.parentKey ? undefined : data.mri,
      parentId,
      createdAt: Date.now()
    }
    addAccountService(rec, false)
    if (!data.parentKey) mainByKey.set(key, rec.id)
    ms = true
  }
  if (ms) {
    markDuplicates()
    saveRecords()
    emitAccounts()
  }
  if (ic) {
    saveICloudRecords()
    emitOthers()
  }
}

// ---------- Plenum-Konto (siehe sync/plenum-sync.ts) ----------

function startPlenum(): void {
  plenum = new PlenumSync({
    dir: app.getPath('userData'),
    server: serverEndpoints(process.env, app.isPackaged),
    host: {
      microsoftRecords: () => [...accounts.values()].map((a) => a.record),
      icloudRecords: () => [...others.values()].flatMap((a) => (a instanceof ICloudAccount ? [a.record] : [])),
      settings: () => settings,
      addAccounts: (list) => addSyncedAccounts(list),
      removeAccounts: (ids) => void removeAccounts(ids),
      patchSettings: (patch) => void applySettings(patch)
    },
    secrets: { available: canStoreSecrets, encrypt: encryptSecret, decrypt: decryptSecret },
    device: { name: hostname(), platform: process.platform, appVersion: app.getVersion() },
    emit: (state) => {
      broadcast('plenum-account', state)
      remote?.refresh()
    },
    log,
    connection: (conn) => {
      plenumConnection = conn
      remote?.attach(conn)
    },
    beforeSignOut: async () => {
      await remote?.signedOut()
    }
  })
  plenum.start()
}

function plenumState(): PlenumAccountState {
  return plenum?.current ?? { status: 'unavailable' }
}

function requirePlenum(): PlenumSync {
  if (!plenum) throw new Error(t('Kein Plenum-Server eingerichtet.'))
  return plenum
}

// ---------- Terminerinnerungen (siehe event-reminders.ts) ----------

const reminders = new EventReminders()
// Konten, deren Kalender mindestens einmal abgefragt wurde, und laufende Abfragen
const reminderFetched = new Set<string>()
const reminderFetching = new Set<string>()
// Während einer laufenden Abfrage geändert (Termin gelöscht): danach noch einmal abfragen
const reminderStale = new Set<string>()
// Letzter Fehler je Konto, damit das Log nicht alle zwei Minuten dasselbe schreibt
const reminderErrors = new Map<string, string>()

// Gastmandanten haben im fremden Mandanten keinen eigenen Kalender, der Kalender zeigt sie auch nicht
function reminderAccounts(): AccountService[] {
  return [...accounts.values()].filter((a) => !a.record.parentId && !a.isDuplicate)
}

// ---------- Status der Konten abgleichen (siehe presence-sync.ts) ----------

let presenceSync: PresenceSync | undefined

function setupPresenceSync(): void {
  presenceSync = new PresenceSync(
    {
      // Alle laufenden Microsoft-Konten, Gastmandanten eingeschlossen: Jeder hat in Teams seinen eigenen Status
      accounts: () => [...accounts.values()].filter((a) => !a.isDuplicate && a.engine.status === 'ready' && !!a.record.mri).map((a) => a.id),
      // Ein Anruf in Plenum zählt sofort als beschäftigt, auch bevor Teams den Status umstellt
      read: async (id) => {
        const own = await get(id).ownAvailability()
        return calls?.inCallAccountId === id && own !== 'DoNotDisturb' ? 'Busy' : own
      },
      force: (id, availability) => get(id).setMyPresence(availability ?? 'Reset'),
      saveForced: (forced) => store.savePresenceSync(forced),
      log: (line) => log.info(line),
      // Fehler höchstens alle 30 Minuten je Richtung, sonst alle 15 s eins, solange der Dienst streikt
      track: (event, props) =>
        analytics.track(event, props, event === 'presence_sync_failed' ? { throttle: { key: `presence-sync-${props.action}`, ms: 30 * 60_000 } } : {})
    },
    store.loadPresenceSync()
  )
  presenceSync.enabled = !!settings.syncPresence
  setInterval(() => void presenceSync?.tick(), SYNC_EVERY)
}

// Stand der Einstellungen für die Nutzungsdaten (docs/analytics.md). Hängt auch an Konten
// (Terminerinnerung je Hauptkonto), Outlook-Signaturen und dem MCP-Server.
// settingsProps() geht mit app_started raus, syncSettingsProps() danach nur bei Änderung.
let sentSettingsProps = ''
function settingsProps(): ReturnType<typeof settingsSnapshot> {
  const props = settingsSnapshot(settings, { mainAccountIds: reminderAccounts().map((a) => a.id), mcpEnabled: !!mcp?.info().enabled, mcpRemoteEnabled: !!remote?.info().enabled })
  sentSettingsProps = JSON.stringify(props)
  return props
}

function syncSettingsProps(): void {
  const before = sentSettingsProps
  const props = settingsProps()
  if (before && sentSettingsProps !== before) analytics.setProperties(props)
}

// Erinnerungen nur, wenn sie an sind und der Kalender des Kontos in der App gezeigt wird
function remindsFor(id: string): boolean {
  return eventReminderFor(settings, id) !== false && accountUses(settings, id, 'calendar')
}

async function fetchReminders(acct: AccountService): Promise<void> {
  // Servermodus: keine Mitteilungen, also auch keine Erinnerungen, auch nicht nach Plenum Sync
  if (!features.notifications || acct.record.parentId || acct.isDuplicate) return
  if (!remindsFor(acct.id)) {
    reminders.drop(acct.id)
    return
  }
  if (acct.engine.status !== 'ready') return
  if (reminderFetching.has(acct.id)) {
    reminderStale.add(acct.id)
    return
  }
  reminderFetching.add(acct.id)
  reminderFetched.add(acct.id)
  try {
    const { start, end } = fetchRange(Date.now())
    const events = await acct.getCalendar(start, end)
    // Während des Abrufs entfernt oder ausgeschaltet
    if (!accounts.has(acct.id) || !remindsFor(acct.id)) return
    // Veraltet (Termin inzwischen gelöscht): nicht übernehmen, finally fragt neu
    if (reminderStale.has(acct.id)) return
    reminders.setEvents(acct.id, events)
    if (reminderErrors.delete(acct.id)) log.info(`[${acct.id}] Kalender für Erinnerungen wieder erreichbar`)
    remindEvents()
  } catch (e) {
    const text = (e as Error).message
    if (reminderErrors.get(acct.id) !== text) log.warn(`[${acct.id}] Kalender für Erinnerungen nicht abrufbar: ${text}`)
    reminderErrors.set(acct.id, text)
  } finally {
    reminderFetching.delete(acct.id)
    if (reminderStale.delete(acct.id)) void fetchReminders(acct)
  }
}

function fetchAllReminders(): void {
  for (const a of reminderAccounts()) void fetchReminders(a)
}

function remindEvents(): void {
  // Vorbei oder schon in der Besprechung: Erinnerung aus der Mitteilungszentrale nehmen, auch wenn Mitteilungen
  // inzwischen aus sind
  liveNotifications.closeRead(stillOpen)
  // Aus: nichts als erinnert merken, damit fällige Erinnerungen nach dem Einschalten noch kommen
  if (!settings.notifications) return
  const now = Date.now()
  const due = reminders.due(now, (id) => {
    const a = accounts.get(id)
    return a && !a.record.parentId && !a.isDuplicate && accountUses(settings, id, 'calendar') ? eventReminderFor(settings, id) : false
  })
  for (const { accountId, event } of due) {
    if (calls.inMeeting(event.threadId, joinLink(event))) continue
    showNotification({
      accountId,
      conversationId: event.id,
      kind: 'event',
      title: event.subject,
      body: reminderBody(event, now),
      until: event.end,
      joinUrl: joinLink(event),
      threadId: event.threadId
    })
  }
}

// Jemand hat die Besprechung gestartet, wie in Teams mit Teilnehmen. Gehört sie zu einem Termin in den nächsten
// Stunden, ersetzt die Mitteilung dessen Erinnerung, und die Erinnerung zum Beginn entfällt.
function notifyMeetingStarted(m: MeetingStarted): void {
  if (!settings.notifications) return
  const now = Date.now()
  const match = reminders.started({ threadId: m.conversationId, joinUrl: m.joinUrl }, now)
  const event = match?.event
  if (calls.inMeeting(m.conversationId)) return
  showNotification({
    accountId: m.accountId,
    conversationId: event?.id ?? m.conversationId,
    kind: 'event',
    title: event?.subject || m.topic || t('Besprechung'),
    body: startedBody(m.name, event),
    // Ohne Termin: Ende aus dem Chat, bei Serien ist das oft der erste Termin, dann eine Stunde
    until: event?.end ?? (m.end && m.end > now ? m.end : now + 60 * 60_000),
    joinUrl: m.joinUrl || (event && joinLink(event)),
    chatId: m.conversationId,
    threadId: m.conversationId
  })
}

// Mitteilung noch offen lassen? Unterhaltungen und Mails, solange sie ungelesen sind, Termine bis zu ihrem Ende
// oder bis man in der Besprechung ist. Vorschau, Verbinden und Lobby zählen noch nicht, das kann scheitern.
function stillOpen(k: NotificationKey): boolean {
  if (k.kind === 'event') return Date.now() < (k.until ?? 0) && !(calls.state?.phase === 'in-call' && calls.inMeeting(k.threadId, k.joinUrl))
  return accounts.get(k.accountId)?.isUnread(k) ?? false
}

const liveNotifications = new LiveNotifications<Notification>()
// Letzter Fehler von macOS beim Anzeigen, z. B. wenn Mitteilungen für die App aus sind
let notificationError: string | undefined

function showNotification(n: NotifyPayload): void {
  if (!settings.notifications) return
  const focused = mainWindow.isFocused()
  if (focused && focusContext.accountId === n.accountId && focusContext.conversationId === n.conversationId) return
  const acct = accounts.get(n.accountId)
  const presence = acct?.record.mri ? acct.presence.get(acct.record.mri) : undefined
  if (presence?.availability === 'DoNotDisturb') return
  const notif = createNotification({
    title: n.title,
    subtitle: notificationSubtitle(acct),
    // Bei Terminen nur Uhrzeit und Ort, die Vorschau-Einstellung gilt für Nachrichten und Mails
    body: settings.showMessagePreview || n.kind === 'event' ? n.body : n.kind === 'mail' ? t('Neue E-Mail') : t('Neue Nachricht'),
    silent: !settings.notificationSound,
    actions: n.joinUrl ? [{ type: 'button', text: t('Teilnehmen') }] : undefined,
    // Terminerinnerungen bleiben stehen, bis man teilnimmt, sie schließt oder der Termin vorbei ist. Unter Linux
    // und Windows über timeoutType, auf dem Mac legt das der Mitteilungsstil der App fest („Dauerhaft“, Hinweis in
    // Einstellungen › Benachrichtigungen).
    timeoutType: n.kind === 'event' ? 'never' : 'default'
  })
  // Neue Mitteilung zu einem Termin ersetzt die ältere (Erinnerung vorher, dann Beginn oder Start)
  if (n.kind === 'event') liveNotifications.closeWhere((k) => k.kind === 'event' && k.conversationId === n.conversationId)
  liveNotifications.add(notif, n)
  notif.on('click', () => {
    liveNotifications.forget(notif)
    analytics.track('notification_clicked', { kind: n.kind }, { active: true })
    if (n.activityId) acct?.markActivityItemRead(n.activityId)
    const nav: NavigateRequest =
      n.kind === 'mail'
        ? { accountId: n.accountId, view: 'mail', mailId: n.conversationId }
        : n.kind === 'event'
          ? n.chatId
            ? { accountId: n.accountId, view: 'chat', conversationId: n.chatId }
            : { accountId: n.accountId, view: 'calendar' }
          : {
            accountId: n.accountId,
            view: n.kind === 'channel' ? 'teams' : n.kind === 'activity' ? 'activity' : 'chat',
            conversationId: n.conversationId,
            teamId: n.teamId
          }
    mainWindow.navigate(nav)
  })
  notif.on('action', () => {
    liveNotifications.forget(notif)
    analytics.track('notification_join_clicked', { kind: n.kind }, { active: true })
    if (acct && n.joinUrl) calls.joinMeeting(acct, n.joinUrl)
  })
  notif.on('close', () => liveNotifications.forget(notif))
  notif.show()
  log.info(`Benachrichtigung angezeigt (${n.kind})`)
}

// Mit mehreren Konten steht das Konto unter dem Titel
function notificationSubtitle(acct: AccountService | undefined): string | undefined {
  if (accounts.size < 2) return undefined
  return [acct?.record.displayName || acct?.record.upn, acct?.record.parentId && acct.record.tenantName].filter(Boolean).join(' · ')
}

// Legt eine Mitteilung an und merkt sich, ob macOS sie angenommen hat. show() ruft der Aufrufer,
// nachdem er seine eigenen Listener angehängt hat.
function createNotification(opts: Electron.NotificationConstructorOptions): Notification {
  // Untertitel kennt nur macOS. Sonst steht das Konto in der ersten Zeile des Texts.
  if (!isMac && opts.subtitle) opts = { ...opts, subtitle: undefined, body: opts.body ? `${opts.subtitle}\n${opts.body}` : opts.subtitle }
  const notif = new Notification(opts)
  notif.on('show', () => {
    notificationError = undefined
  })
  notif.on('failed', (_e, error) => {
    liveNotifications.forget(notif)
    if (notificationError !== error) {
      log.warn(`Benachrichtigung abgelehnt: ${error}`)
      analytics.track('notification_failed', { error })
    }
    notificationError = error
  })
  return notif
}

// Testmitteilung aus den Einstellungen. Löst beim ersten Mal die Rückfrage von macOS aus.
// Die Referenz hält sie in der Mitteilungszentrale, bis die nächste Testmitteilung kommt.
let testNotif: Notification | undefined
function testNotification(): Promise<{ ok: boolean; error?: string }> {
  return showTestNotification(createNotification({ title: appName, body: t('So sehen Mitteilungen von neuen Nachrichten aus.'), silent: !settings.notificationSound }))
}

// Beispiel-Erinnerung aus den Einstellungen (nur Dev-Variante): ein Termin in 15 Minuten mit Teilnehmen-Knopf.
// Teilnehmen und Klick öffnen beide nur den Kalender, im Test gibt es keine Besprechung.
function testEventReminder(): Promise<{ ok: boolean; error?: string }> {
  const now = Date.now()
  const acct = accounts.get(primaryAccountId([...accounts.values()].map((a) => a.record), settings.primaryAccountId) ?? '')
  const event = {
    id: 'test',
    subject: t('Beispieltermin'),
    start: now + 15 * 60_000,
    end: now + 45 * 60_000,
    isAllDay: false,
    isOnlineMeeting: true,
    location: t('Microsoft Teams-Besprechung')
  }
  const notif = createNotification({
    title: event.subject,
    subtitle: notificationSubtitle(acct),
    body: reminderBody(event, now),
    silent: !settings.notificationSound,
    actions: [{ type: 'button', text: t('Teilnehmen') }]
  })
  const open = () => mainWindow.navigate({ accountId: acct?.id ?? '', view: 'calendar' })
  notif.on('click', open)
  notif.on('action', () => {
    log.info('Testerinnerung: Teilnehmen geklickt')
    open()
  })
  return showTestNotification(notif)
}

function showTestNotification(notif: Notification): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    testNotif = notif
    // Ohne Rückmeldung von Electron gilt der Test als nicht bestätigt
    const timer = setTimeout(() => resolve({ ok: false, error: t('keine Rückmeldung von macOS') }), 5000)
    notif.once('show', () => {
      clearTimeout(timer)
      resolve({ ok: true })
    })
    notif.once('failed', (_e, error) => {
      clearTimeout(timer)
      resolve({ ok: false, error })
    })
    notif.show()
  })
}

function showMain(): void {
  mainWindow.show()
}

function get(id: string): AccountService {
  const a = accounts.get(id)
  if (!a) {
    // Die ID nur ins Log, die Meldung geht auch in die Fehlerberichte
    log.warn(`Konto ${id} nicht gefunden`)
    throw new Error(t('Konto nicht gefunden'))
  }
  return a
}

// ---------- IPC-API ----------
// Neues Microsoft-Konto: Anmeldefenster öffnet gleich (im Headless-Client über „plenum login“). upn: Adresse, die
// Microsoft im Anmeldefenster schon einträgt.
function addAccount(upn?: string): string {
  const rec: AccountRecord = { id: randomUUID().slice(0, 8), upn, createdAt: Date.now() }
  const acct = addAccountService(rec, true)
  saveRecords()
  acct.showLogin()
  emitAccounts()
  return rec.id
}

function addTenant(id: string, tenantId: string, tenantName?: string): string {
  const parent = get(id)
  if (parent.record.parentId) throw new Error(t('Mandanten gehören zum Hauptkonto'))
  const own = () => tenantId.toLowerCase() === (parent.record.homeTenantId ?? parent.record.tenantId)?.toLowerCase()
  if (own()) throw new Error(t('Das ist der eigene Mandant des Kontos'))
  const existing = [...accounts.values()].find((a) => a.record.parentId === id && a.record.tenantId === tenantId)
  if (existing) return existing.id
  const rec: AccountRecord = {
    id: randomUUID().slice(0, 8),
    parentId: id,
    tenantId,
    tenantName,
    displayName: parent.record.displayName,
    upn: parent.record.upn,
    createdAt: Date.now()
  }
  // Der Gastmandant meldet sich still über die Sitzung des Hauptkontos an (OwnTokens, guest)
  log.info('Gastmandant angelegt')
  analytics.track('tenant_added', {}, { active: true })
  addAccountService(rec, true)
  markDuplicates()
  saveRecords()
  emitAccounts()
  return rec.id
}

// iCloud-Konto mit app-spezifischem Passwort hinzufügen oder ein neues Passwort für ein vorhandenes setzen
async function setICloudAccount(appleIdRaw: string, passwordRaw: string): Promise<string> {
  const appleId = appleIdRaw.trim()
  // App-spezifische Passwörter zeigt Apple als xxxx-xxxx-xxxx-xxxx, Leerzeichen beim Kopieren fallen weg
  const password = passwordRaw.replace(/\s+/g, '')
  if (!appleId || !password) throw new Error(t('Apple-ID und Passwort fehlen'))
  if (!canStorePasswords()) throw new Error(t('Die App kann das Passwort auf diesem Gerät nicht verschlüsselt speichern.'))
  const existing = [...others.values()].find((a): a is ICloudAccount => a instanceof ICloudAccount && a.record.appleId.toLowerCase() === appleId.toLowerCase())
  const rec: ICloudRecord = existing ? { ...existing.record } : { id: randomUUID().slice(0, 8), appleId, createdAt: Date.now() }
  const acct = new ICloudAccount(rec, password, icloudServers())
  try {
    await acct.verify()
  } catch (e) {
    await acct.stop()
    log.warn('iCloud-Anmeldung abgelehnt', (e as Error).name)
    const auth = e instanceof Error && (e.name === 'AuthError' || (e as { authenticationFailed?: boolean }).authenticationFailed)
    throw new Error(auth ? t('iCloud hat die Anmeldung abgelehnt. Prüfe die Apple-ID und nimm ein app-spezifisches Passwort, nicht das Passwort der Apple-ID.') : t('iCloud nicht erreichbar.'))
  }
  if (existing) {
    others.delete(existing.id)
    await existing.stop()
  }
  addOtherService(acct)
  acct.start()
  saveICloudRecords()
  emitOthers()
  analytics.track('icloud_account_added', { replaced: !!existing }, { active: true })
  return rec.id
}

type Handler<K extends keyof ApiMethods> = (
  ...args: Parameters<ApiMethods[K]>
) => ReturnType<ApiMethods[K]> | Promise<ReturnType<ApiMethods[K]>>

function createHandlers(sender: () => BrowserWindow | null): { [K in keyof ApiMethods]: Handler<K> } {
  return {
    listAccounts: () => accountList(),
    addAccount: () => addAccount(),
    removeAccount: (id) => removeAccounts([id]),
    getPlenumAccount: () => plenumState(),
    requestPlenumCode: (email) => requirePlenum().requestCode(email),
    verifyPlenumCode: (email, code) => requirePlenum().verifyCode(email, code),
    cancelPlenumCode: () => plenum?.cancelCode(),
    signOutPlenum: () => requirePlenum().signOut(),
    listTenants: (id) => get(id).listTenants(),
    addTenant: (id, tenantId, tenantName) => addTenant(id, tenantId, tenantName),
    showLogin: (id) => get(id).showLogin(),
    listOtherAccounts: () => otherList(),
    addICloudAccount: (appleId, password) => setICloudAccount(appleId, password),
    googleSignInInfo: () => ({ builtInClient: !!builtInGoogleClient() }),
    addGoogleAccount: async ({ email }) => {
      if (!canStorePasswords()) throw new Error(t('Die App kann die Anmeldung auf diesem Gerät nicht verschlüsselt speichern.'))
      const client = builtInGoogleClient()
      if (!client) throw new Error(t('Dieser Build von Plenum kann sich nicht mit Google verbinden.'))
      const servers = googleServers()
      googleSignIn?.cancel()
      const run = signIn({
        endpoints: servers.endpoints,
        client,
        open: (url) => void shell.openExternal(url),
        loginHint: email?.trim() || undefined,
        texts: { done: t('Angemeldet. Du kannst dieses Fenster schließen und zu Plenum zurückkehren.'), failed: t('Anmeldung nicht abgeschlossen. Versuch es in Plenum noch einmal.') },
        fetch: servers.fetch
      })
      googleSignIn = run
      let tokens
      try {
        tokens = await run.result
      } catch (e) {
        const m = (e as Error).message
        log.warn('Google-Anmeldung gescheitert', e instanceof GoogleAuthError ? m : (e as Error).name)
        if (m === 'cancelled') throw new Error(t('Anmeldung abgebrochen.'))
        if (m === 'timeout') throw new Error(t('Die Anmeldung im Browser hat zu lange gedauert. Versuch es noch einmal.'))
        if (e instanceof GoogleAuthError) {
          throw new Error(m === 'access_denied' ? t('Du hast den Zugriff im Browser abgelehnt.') : t('Google hat die Anmeldung abgelehnt.'))
        }
        throw new Error(t('Google nicht erreichbar.'))
      } finally {
        if (googleSignIn === run) googleSignIn = undefined
      }
      if (!tokens.refreshToken || !tokens.email) throw new Error(t('Google hat die Anmeldung abgelehnt.'))
      const existing = [...others.values()].find((a): a is GoogleAccount => a instanceof GoogleAccount && a.record.email.toLowerCase() === tokens.email!.toLowerCase())
      const rec: GoogleRecord = {
        ...(existing ? existing.record : { id: randomUUID().slice(0, 8), createdAt: Date.now() }),
        email: tokens.email,
        displayName: tokens.name || existing?.record.displayName,
        scopes: tokens.scopes
      }
      const acct = new GoogleAccount(rec, tokens.refreshToken, client, servers)
      acct.useTokens(tokens)
      if (existing) {
        others.delete(existing.id)
        await existing.stop()
      }
      addOtherService(acct)
      acct.start()
      saveGoogleRecords()
      emitOthers()
      analytics.track('google_account_added', { replaced: !!existing }, { active: true })
      return rec.id
    },
    cancelGoogleSignIn: () => googleSignIn?.cancel(),
    reloadAccount: (id) => (others.has(id) ? others.get(id)?.reconnect() : get(id).reconnect()),
    getDebugInfo: (id): DebugInfo => {
      const a = get(id)
      return {
        accountId: id,
        // Adressen aus authz
        endpoints: Object.fromEntries(a.engine.tokens.ownBases),
        tokens: [
          // Selbst geholte Tokens (SilentAuth)
          ...[...a.engine.tokens.own.values()].map((t) => ({ family: 'own', audience: t.aud, expires: t.exp })),
          // Selbst geholter Skype-Token (authz)
          ...(a.engine.tokens.ownSkype ? [{ family: 'own', audience: 'skypetoken', expires: a.engine.tokens.ownSkype.exp }] : [])
        ]
      }
    },
    debugRaw: async (id, family, url, method, body) => {
      if (!process.env.TM_DEBUG_PORT) throw new Error(t('Nur im Entwicklungsmodus'))
      const a = get(id)
      return a.api.json(family as Parameters<typeof a.api.json>[0], url.replace(/^(chatsvc|csa|mt):/, (_m, f: string) => a.api.base(f as 'chatsvc')), { method, body })
    },
    getSnapshot: (id) => {
      const a = accounts.get(id)
      return a ? a.snapshot() : null
    },
    refresh: (id) => void get(id).fullSync(),
    getMessages: (id, conv, before) => get(id).getMessages(conv, before),
    getChannelThreads: (id, teamId, channelId) => get(id).getChannelThreads(teamId, channelId),
    getThreadReplies: (id, channelId, rootId) => get(id).getThreadReplies(channelId, rootId),
    sendMessage: (id, conv, html, opts) => get(id).sendMessage(conv, html, opts),
    editMessage: (id, conv, mid, html) => get(id).editMessage(conv, mid, html),
    forwardMessage: (id, msg, targets, comment) => get(id).forwardMessage(msg, targets, comment),
    deleteMessage: (id, conv, mid) => get(id).deleteMessage(conv, mid),
    setReaction: (id, conv, mid, key, on) => get(id).setReaction(conv, mid, key, on),
    markRead: (id, conv, mid) => get(id).markRead(conv, mid),
    setChatMuted: (id, conv, muted) => get(id).setChatMuted(conv, muted),
    getReadHorizons: (id, conv) => get(id).getReadHorizons(conv),
    sendTyping: (id, conv) => get(id).sendTyping(conv),
    searchPeople: (id, q, contacts) => get(id).searchPeople(q, contacts),
    getChannelMembers: (id, teamId, channelId) => get(id).getChannelMembers(teamId, channelId),
    searchGifs: (id, q) => get(id).searchGifs(q),
    getPeople: (id, mris) => get(id).getPeople(mris),
    // iCloud- und Google-Konten haben kein Teams-Verzeichnis
    getMailPerson: async (id, address) => (await accounts.get(id)?.getMailPerson(address)) ?? null,
    getPresence: (id, mris) => get(id).getPresence(mris),
    // Erst nach dem Setzen: Scheitert es, bleibt der Status beim Abgleich und wird später zurückgenommen
    setMyPresence: async (id, av) => {
      await get(id).setMyPresence(av)
      presenceSync?.userSet(id)
    },
    getOutOfOffice: (id) => get(id).getOutOfOffice(),
    setOutOfOffice: (id, o) => get(id).setOutOfOffice(o),
    createChat: (id, mris, topic) => get(id).createChat(mris, topic),
    openChatWith: async (id, mri) => {
      const conversationId = await get(id).createChat([mri])
      mainWindow.navigate({ accountId: id, view: 'chat', conversationId })
    },
    reorderFolder: (id, folderId, order) => get(id).folderActions([{ action: 'ReorderItems', folderId, newItemsOrder: order }]),
    addToFolder: (id, folderId, itemId, index) => get(id).folderActions([{ action: 'AddItem', folderId, itemId, itemIndex: index ?? 0 }]),
    removeFromFolder: (id, folderId, itemId) => get(id).folderActions([{ action: 'RemoveItem', folderId, itemId }]),
    getCalendars: (id) => source(id).getCalendars(),
    getCalendar: (id, s, e, calendarIds) => source(id).getCalendar(s, e, calendarIds),
    getEventAttendees: (id, eventId) => source(id).getEventAttendees(eventId),
    createEvent: (id, ev) => (others.get(id) ?? get(id)).createEvent(ev),
    moveEvent: async (id, eventId, calendarId) => {
      const other = others.get(id)
      // Graph und Outlook REST können Termine nicht zwischen Kalendern verschieben
      if (!other) throw new Error(t('Termine in Microsoft-Konten lassen sich nicht in einen anderen Kalender verschieben.'))
      await other.moveEvent(eventId, calendarId)
    },
    respondToEvent: (id, eventId, r) => microsoft(id).respondToEvent(eventId, r),
    getMailEvent: (id, mailId) => microsoft(id).getMailEvent(mailId),
    getEventSeriesId: async (id, eventId) => (await microsoft(id).getEventSeriesId(eventId)) ?? null,
    deleteEvent: async (id, eventId, series) => {
      const acct = microsoft(id)
      await acct.deleteEvent(eventId, series)
      // Keine Erinnerung an einen Termin, den es nicht mehr gibt
      void fetchReminders(acct)
    },
    getMailFolders: (id, background) => source(id).getMailFolders(background),
    getMailUnread: (id) => source(id).getMailUnread(),
    listMail: (id, folderId, next, background) => source(id).listMail(folderId, next, background),
    searchMail: (id, q, next, top) => source(id).searchMail(q, next, top),
    promoteMailList: (id, folderId) => accounts.get(id)?.promoteMailList(folderId),
    getMail: (id, mid, background) => source(id).getMail(mid, background),
    getMailImageIndex: (id, mid) => source(id).getMailImageIndex(mid),
    getMailThread: (id, cid, background) => source(id).getMailThread(cid, background),
    getMailConversation: (id, cid) => source(id).getMailConversation(cid),
    prefetchMailImages: (id, mid) => source(id).prefetchMailImages(mid),
    openMailAttachment: async (id, mid, aid, mode) => deliverAttachment(sender(), await source(id).getMailAttachment(mid, aid), mode),
    saveMailAttachments: async (id, mid, aids, target) => {
      const folder = target === 'choose' ? await chooseFolder(sender()) : downloadsDir()
      if (!folder) return null
      // Was keine Datei ist (angehängte Mail, Link), überspringen statt alles abzubrechen
      const files: AttachmentFile[] = []
      let skipped = 0
      let firstError: unknown
      for (const aid of aids) {
        try {
          files.push(await source(id).getMailAttachment(mid, aid))
        } catch (e) {
          skipped++
          firstError ??= e
        }
      }
      if (!files.length) throw firstError ?? new Error(t('Keine Anhänge zum Speichern'))
      const paths = await saveAttachmentsTo(folder, files)
      return { folder, inDownloads: folder === downloadsDir(), paths, skipped }
    },
    showSavedFile: (path) => showSavedFile(path),
    loadMailSignatures: async (id) => {
      const sigs = await microsoft(id).getMailSignatures()
      settings = { ...settings, mailSignatures: { ...settings.mailSignatures, [id]: sigs } }
      store.saveSettings(settings)
      broadcast('settings', settings)
      syncSettingsProps()
      return sigs
    },
    setMailRead: (id, mid, isRead) => source(id).setMailRead(mid, isRead),
    deleteMail: (id, mid) => source(id).deleteMail(mid),
    archiveMail: (id, mid) => source(id).archiveMail(mid),
    setMailFlag: (id, mid, flagged) => source(id).setMailFlag(mid, flagged),
    // Reaktionen gibt es nur bei Exchange Online. iCloud bietet sie gar nicht erst an.
    getMailReactions: (id, mid) => (others.has(id) ? null : get(id).getMailReactions(mid)),
    setMailReaction: (id, mid, reaction) => microsoft(id).setMailReaction(mid, reaction),
    saveMailDraft: (id, draft) => microsoft(id).saveMailDraft(draft),
    sendMailDraft: (id, draftId) => microsoft(id).sendMailDraft(draftId),
    // Nur für das Experiment Mail als Chat, ohne es klappt die App keine Signatur ein
    findSignaturesWithModel: (parts) => (!settings.mailChatLab || settings.mailSignatureModel === false ? null : signatureModel.find(parts)),
    signatureModelAvailable: () => signatureModel.available(),
    listDrive: (id, loc, next) => get(id).listDrive(loc, next),
    getDriveSources: (id) => get(id).getDriveSources(),
    openDriveItem: async (id, file, mode) => deliverAttachment(sender(), await get(id).getDriveFile(file), mode),
    previewDriveItem: async (id, file) => {
      const p = await get(id).previewDriveItem(file)
      if (p.kind === 'pdf') return { kind: 'pdf', name: p.name, url: holdPreviewPdf(p.name, p.data) }
      if (p.kind === 'none') return p
      return { kind: p.kind, name: p.name, mime: p.mime, data: p.data }
    },
    uploadDriveFiles: (id, folder, files) => get(id).uploadDriveFiles(folder, files),
    createDriveFolder: (id, folder, name) => get(id).createDriveFolder(folder, name),
    getActivity: (id) => get(id).getActivity(),
    markActivityRead: (id) => get(id).markActivityRead(),
    markActivityItemRead: (id, activityId) => get(id).markActivityItemRead(activityId),
    getCallHistory: (id) => get(id).getCallHistory(),
    listCallNotes: () => (notesOn() ? (callNotes?.list() ?? []) : []),
    getCallNote: (id) => (notesOn() ? (callNotes?.get(id) ?? null) : null),
    deleteCallNote: (id) => callNotes?.delete(id),
    retryCallNote: (id) => (notesOn() ? callNotes?.retry(id) : undefined),
    redoCallNote: (id, language) => (notesOn() ? callNotes?.redo(id, language) : undefined),
    callNotesStatus: async () => {
      const candidates = notesCandidates()
      const s = await notesHelper.status(notesLanguage() === AUTO_LANGUAGE ? (candidates[0] ?? 'en-US') : notesLanguage())
      return { ...s, candidates }
    },
    // Termine aus iCloud: Teams-Besprechungen über das Hauptkonto, andere Links öffnet calls im Browser
    joinMeeting: (id, url) => {
      if (!others.has(id)) return calls.joinMeeting(get(id), url)
      const main = accounts.get(primaryAccountId([...accounts.values()].map((a) => a.record), settings.primaryAccountId) ?? '')
      if (main) return calls.joinMeeting(main, url)
      if (/^https:/.test(url)) void shell.openExternal(url)
    },
    startCall: (id, target, video) => calls.startCall(get(id), target, video),
    callAction: (action, arg) => calls.action(action, arg),
    getCallState: () => calls.state,
    saveNavState: (nav) => mainWindow.saveNav(nav),
    // Nur die Oberfläche des Hauptfensters (MainApp) ruft das auf
    restoreMainState: () => mainWindow.restore(),
    getCallTranscript: () => calls.transcript,
    getIncomingCall: () => calls.incoming,
    teamsSound: (sound) => sounds.get(sound),
    answerIncoming: (call, mode) => calls.answer(call, mode),
    openCallWindow: () => calls.openCallWindow(),
    openCallChat: () =>
      calls.openCallChat((accountId, conversationId) => mainWindow.navigate({ accountId, view: 'chat', conversationId })),
    popoutStream: (streamId, label) => calls.popout(streamId, label),
    setCallCompact: (on) => calls.setCompact(on),
    pickDisplaySource: (sid) => calls.pickDisplaySource(sid),
    openScreenCaptureSettings: () => {
      if (process.platform === 'darwin') void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture')
    },
    getCallDevices: () => calls.getDevices(),
    setCallDevice: (kind, did) => calls.setDevice(kind, did),
    setCallSound: (sound) => calls.setSound(sound),
    addCallParticipant: (person) => calls.addParticipant(person),
    getSettings: () => settings,
    getLocale: () => ({ locale: getLocale(), system: systemLocale() }),
    setSettings: (patch) => applySettings(patch),
    openExternal: (url) => {
      if (/^(https?|mailto|tel):/.test(url)) void shell.openExternal(url)
    },
    imageAction: (src, action, x, y) => {
      const win = sender()
      if (win) return imageAction(win, src, action, x, y)
    },
    setBadge: (n) => {
      app.setBadgeCount(n)
    },
    getNotificationStatus: () => ({ supported: Notification.isSupported(), error: notificationError }),
    testNotification: () => testNotification(),
    testEventReminder: () => testEventReminder(),
    openNotificationSettings: () => {
      // Dev läuft mit eigener Bundle-ID, siehe scripts/dev-app.mjs und .github/workflows/pr-build.yml
      const id = variant === 'dev' ? `${BUNDLE_ID}.dev` : BUNDLE_ID
      void shell.openExternal(`x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${id}`)
    },
    getPermissions: () => permissions(),
    requestPermission: (kind) => requestPermission(kind),
    openPermissionSettings: (kind) => openPermissionSettings(kind),
    closeWindow: () => sender()?.close(),
    setAlwaysOnTop: (on) => {
      sender()?.setAlwaysOnTop(on, 'floating')
    },
    getUpdateState: () => updater.state,
    checkForUpdates: () => updater.check(),
    downloadUpdate: () => void updater.download(),
    installUpdate: () => updater.install(),
    getMcpInfo: () => mcp.info(),
    setMcpEnabled: async (on) => {
      const info = await mcp.setEnabled(on)
      syncSettingsProps()
      return info
    },
    resetMcpToken: () => mcp.resetToken(),
    getMcpRemote: () => remote?.info() ?? null,
    setMcpRemoteEnabled: (on) => (on ? requireRemote().enable() : requireRemote().disable()),
    rotateMcpRemote: () => requireRemote().rotate(),
    watchMcpRemoteDevices: (on) => remote?.watchDevices(on),
    getAgentStatus: (refresh) => agent.getStatus(refresh),
    agentSignIn: (method) => agent.startSignIn(method),
    agentSignInCode: (code) => agent.signInCode(code),
    agentSignInCancel: () => agent.cancelSignIn(),
    listAgentChats: () => agent.list(),
    getAgentChat: (id) => agent.get(id),
    deleteAgentChat: (id) => agent.delete(id),
    setAgentChatDone: (id, done) => {
      agent.setDone(id, done)
      analytics.track('agent_chat_done', { done })
    },
    retitleAgentChat: (id) => agent.retitle(id),
    openAgentChatFolder: async (id) => {
      const dir = agent.folder(id)
      if (!dir) throw new Error('Den Chat gibt es nicht mehr')
      const err = await shell.openPath(dir)
      if (err) throw new Error(err)
    },
    markAgentChatSeen: (id) => agent.markSeen(id),
    sendAgentMessage: async (chatId, text, refs, focus, files) => {
      if (!settings.agentLab) throw new Error('Der Agent ist ausgeschaltet (Einstellungen › Experimente)')
      const id = await agent.send(chatId ?? undefined, text, refs, focus, files ?? [])
      analytics.track('agent_message_sent', { refs: refs.length, files: files?.length ?? 0, focus: focus?.kind ?? 'none', new_chat: !chatId }, { active: true })
      return id
    },
    stopAgent: (id) => agent.stop(id),
    answerAgentPermission: (chatId, itemId, answer) => agent.answer(chatId, itemId, answer),
    setAgentChatPermissionMode: (chatId, mode) => {
      agent.setChatPermissionMode(chatId, mode)
      analytics.track('agent_permission_mode_changed', { mode: mode ?? 'default', scope: 'chat' })
    },
    getAnalyticsInfo: () => ({ available: analytics.available, installId: analytics.installId }),
    sendFeedback: (kind, message) => analytics.sendFeedback(kind, message)
  }
}

// Werkzeuge über Plenums Daten, für den lokalen MCP-Server und den Agenten in der App.
// Nutzungsdaten: nur welches Werkzeug, nie Argumente oder Ergebnisse, je Werkzeug höchstens alle 10 Minuten.
function plenumTools(event: string, extra: (deps: { accounts: () => ReturnType<typeof mcpAccount>[] }) => ToolDef[] = () => []): ToolDef[] {
  const deps = {
    accounts: () => [...accounts.values()].map(mcpAccount),
    saveFile: saveMcpFile,
    callNotes: () => (notesOn() ? (callNotes ?? null) : null)
  }
  return [...createTools(deps), ...extra(deps)].map((t) => ({
    ...t,
    run: (args: Record<string, unknown>) => {
      analytics.track(event, { tool: t.name }, { throttle: { key: `${event}-${t.name}`, ms: 10 * 60_000 } })
      return t.run(args)
    }
  }))
}

// PostHog MCP Analytics: Handshakes und Werkzeugaufrufe externer Agenten, nur Werkzeug, Client, Dauer und Fehlerart.
// Dazu Rückmeldungen über send_feedback (fehlende Fähigkeiten, Probleme, Lob).
function mcpObserver(name: string): McpObserver {
  const server = { name, version: app.getVersion() }
  const send = (e: McpEvent) => analytics.track(e.event, e.props, { sessionId: e.sessionId, timestamp: e.timestamp, maxText: e.maxText })
  return {
    initialize: (client) => send(initializeEvent(server, client)),
    toolCall: (call) => send(toolCallEvent(server, call)),
    // send_feedback nur in Builds mit PostHog-Schlüssel. Ist der Schalter aus, antwortet das Werkzeug entsprechend.
    feedback: analytics.available
      ? (report) => {
          if (!analytics.sending) return false
          send(feedbackEvent(server, report))
          return true
        }
      : undefined
  }
}

function mcpProtocol(name: string, tools: ToolDef[], observer?: McpObserver, instructions = SERVER_INSTRUCTIONS): McpProtocol {
  return new McpProtocol({ name, title: appName, version: app.getVersion(), instructions }, tools, (tool, err) => {
    log.warn(`[mcp] ${tool} fehlgeschlagen`, err.message)
    // Wie bei den Aufrufen der Oberfläche: HTTP-Fehler der Dienste und Netzwerkabbrüche sind keine Fehler der App
    if (!isAppError(err)) return
    // Meldungen aus Werkzeugen können Dateinamen oder Inhalte tragen. In die Fehlerberichte gehen
    // nur Werkzeug, Fehlerart, ein Code wie ENOENT und die Stackframes, nie die Meldung.
    const code = (err as NodeJS.ErrnoException).code
    const safe = new Error(`MCP-Werkzeug ${tool} fehlgeschlagen${typeof code === 'string' && /^[A-Z0-9_]{2,40}$/.test(code) ? ` (${code})` : ''}`)
    safe.name = err.name
    const frames = (err.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l))
    safe.stack = [`${safe.name}: ${safe.message}`, ...frames].join('\n')
    analytics.captureError(safe, { source: 'mcp', handled: true, props: { tool } })
  }, observer)
}

// Lokaler MCP-Server: Claude Code, Codex & Co. lesen darüber Chats, Dateien, Anrufe und Kalender aller Konten.
// Stable und Nightly teilen sich Daten und Port, Dev hat beides getrennt und läuft daneben.
function startMcp(): void {
  const name = variant === 'dev' ? 'plenum-dev' : 'plenum'
  // Mail-Entwürfe wie beim Agenten in der App. Anhänge nur aus Plenums Ablage, andere Dateien kopiert das
  // Programm erst dorthin, dann gelten seine eigenen Rechte.
  // Der Entwurf öffnet sich im Fenster, ohne Fenster (Servermodus) gibt es das Werkzeug nicht
  const tools = plenumTools('mcp_tool_called', (deps) =>
    features.ui
      ? [
          draftMailTool(
            { accounts: deps.accounts, act: openDraft, primary: primaryId, fileRoots: () => [mcpFilesDir()] },
            { files: `saved_to aus read_mail_attachment oder read_file. Andere lokale Dateien erst in den Ordner ${mcpFilesDir()} kopieren (anlegen, falls er fehlt).` }
          )
        ]
      : []
  )
  mcp = new McpServer({
    file: join(app.getPath('userData'), 'mcp.json'),
    defaultPort: variant === 'dev' ? 47312 : 47311,
    name,
    protocol: mcpProtocol(name, tools, mcpObserver(name)),
    onChange: (info) => broadcast('mcp', info),
    log: (level, msg) => log[level](msg),
    page: serverMode ? { prefix: SERVER_PAGE_PREFIX, handle: (req, res, rest) => handleServerPage(req, res, rest, serverPageDeps) } : undefined,
    // Servermodus: Der MCP-Server ist der Zweck, also immer an
    alwaysOn: serverMode
  })
  startRemoteMcp(name, tools)
  void pruneMcpFiles().then((gone) => {
    if (gone.length) log.info(`[mcp] ${gone.length} alte Abrufe aus ${mcpFilesDir()} gelöscht`)
  })
  void mcp.start().then(async () => {
    if (!serverMode) return
    try {
      if (!quitting) cliSocket = await listenCliSocket(app.getPath('userData'), (req, res, rest) => handleServerPage(req, res, rest, terminalDeps))
    } catch (e) {
      console.error(`Plenum: ${t('Der Befehl „plenum“ erreicht den Server nicht: {error}', { error: (e as Error).message })}`)
    }
    const info = mcp.info()
    if (!info.running || !info.url) return console.error(`Plenum: ${t('Der MCP-Server läuft nicht.')} ${info.error ?? ''}`)
    // Die Adressen tragen den Schlüssel: nur im Terminal zeigen, nicht im Protokoll eines Dienstes
    if (!process.stdout.isTTY) return console.log(`Plenum: ${t('MCP-Server auf Port {port}, Schlüssel in {file}', { port: new URL(info.url).port, file: join(app.getPath('userData'), 'mcp.json') })}`)
    console.log(`Plenum: ${t('MCP-Server: {url}', { url: info.url })}`)
    console.log(`Plenum: ${t('Konten und Anmeldung: {url}', { url: `${info.url.replace(/\/mcp\//, `/${SERVER_PAGE_PREFIX}/`)}/` })}`)
  })
}

// Konten, die die Seite des Servermodus in diesem Lauf angelegt hat (abandonSignIn)
const serverAdded = new Set<string>()

// Seite des Servermodus: Konten, Gastmandanten und das Anmeldefenster ohne Bildschirm
const serverPageDeps: ServerPageDeps = {
  accounts: () =>
    [...accounts.values()].map((a) => {
      const info = a.info()
      const win = a.signInWindow
      return {
        id: info.id,
        label: info.label,
        address: a.record.upn,
        parentId: info.parentId,
        tenantId: info.tenantId,
        status: info.status,
        statusDetail: info.statusDetail,
        screen: win ? { seq: screenSeq(win) ?? 0 } : undefined,
        signingIn: a.signingIn || undefined
      }
    }),
  addAccount: (address) => {
    const id = addAccount(address)
    serverAdded.add(id)
    return id
  },
  signIn: (id) => get(id).showLogin(),
  cancelSignIn: (id) => get(id).cancelSignIn(),
  removeAccount: (id) => removeAccounts([id]),
  // Nur ein Konto, das dieser Lauf über die Seite angelegt hat: Nach einem Neustart weiß Plenum nicht mehr, ob
  // Microsoft es schon angemeldet hat. Dann bleibt es, sonst ginge eine fertige Anmeldung verloren.
  abandonSignIn: async (id) => {
    const a = get(id)
    a.cancelSignIn()
    if (!serverAdded.has(id)) return 'unknown'
    if (a.signingIn || a.signedIn || a.info().status === 'ready') return 'signed-in'
    serverAdded.delete(id)
    await removeAccounts([id])
    return 'removed'
  },
  tenants: (id) => get(id).listTenants(),
  addTenant,
  frame: (id) => {
    const win = accounts.get(id)?.signInWindow
    return win ? screenFrame(win) : undefined
  },
  input: (id, ev) => {
    const win = accounts.get(id)?.signInWindow
    if (win) sendScreenInput(win, ev)
  },
  form: (id) => {
    const win = accounts.get(id)?.signInWindow
    return win ? readSignInForm(win) : undefined
  },
  fill: (id, submit) => {
    const win = accounts.get(id)?.signInWindow
    return win ? fillSignInForm(win, submit) : 'gone'
  },
  mcp: () => mcp.info()
}

// Socket des Befehls „plenum“: dieselben Routen, dazu Plenum Sync und iCloud-Konten
const terminalDeps: ServerPageDeps = {
  ...serverPageDeps,
  terminal: {
    sync: () => ({ ...plenumState(), storage: secretStorage() }),
    requestCode: (email) => requirePlenum().requestCode(email),
    verifyCode: (email, code) => requirePlenum().verifyCode(email, code),
    cancelCode: () => plenum?.cancelCode(),
    signOutSync: () => requirePlenum().signOut(),
    icloud: () =>
      [...others.values()].flatMap((a) => {
        if (!(a instanceof ICloudAccount)) return []
        const info = a.info()
        return { id: info.id, appleId: a.record.appleId, label: info.label, status: info.status, statusDetail: info.statusDetail, needsPassword: info.needsPassword }
      }),
    setICloud: setICloudAccount,
    mcpRemote: () => remote?.info() ?? null,
    setMcpRemote: (on) => (on ? requireRemote().enable() : requireRemote().disable()),
    rotateMcpRemote: () => requireRemote().rotate()
  }
}

function requireRemote(): RemoteMcp {
  if (!remote) throw new Error(t('MCP von überall ist nicht verfügbar.'))
  return remote
}

// MCP von überall: dieselben Werkzeuge, Aufrufe kommen über den Plenum-Server statt über den Port.
// Das Geheimnis der Adresse liegt in mcp-remote.json, nur auf dem Gerät, das es erzeugt hat: verschlüsselt mit
// dem Schlüsselbund, im Headless-Client ohne Schlüsselbund im Klartext mit 0600 (secrets.ts).
function startRemoteMcp(name: string, tools: ToolDef[]): void {
  const instructions = `${SERVER_INSTRUCTIONS} Diese Verbindung läuft über den Plenum-Server zu Plenum auf einem Gerät des Nutzers. Pfade wie saved_to liegen auf jenem Gerät, nicht bei dir.`
  remote = new RemoteMcp({
    siteUrl: serverEndpoints(process.env, app.isPackaged)?.siteUrl ?? null,
    protocol: mcpProtocol(name, tools, mcpObserver(name), instructions),
    headless: serverMode,
    answers: () => settings.mcpRemoteAnswers !== false,
    signedIn: () => !!plenum?.signedIn,
    loadSecret: () => {
      const stored = store.loadMcpRemote()
      if (!stored?.secret || !canStoreSecrets()) return undefined
      return { userId: stored.userId, secret: decryptSecret(stored.secret), previous: stored.previous ? decryptSecret(stored.previous) : undefined }
    },
    saveSecret: (entry: StoredRemoteSecret | undefined) => {
      if (!entry) return store.saveMcpRemote(undefined)
      if (!canStoreSecrets()) throw new Error(t('Die App kann die Adresse auf diesem Gerät nicht verschlüsselt speichern.'))
      store.saveMcpRemote({ userId: entry.userId, secret: encryptSecret(entry.secret), previous: entry.previous ? encryptSecret(entry.previous) : undefined })
    },
    emit: (info) => {
      broadcast('mcp-remote', info)
      syncSettingsProps()
    },
    log
  })
  remote.attach(plenumConnection)
}

// Entwürfe und Öffnen in der App, für den Agenten und den MCP-Server. Ist die Oberfläche freigegeben, baut
// Plenum das Hauptfenster neu und öffnet den Entwurf, sobald es geladen ist.
function openDraft(a: AgentAction): boolean {
  mainWindow.act(a)
  return true
}

const primaryId = () => primaryAccountId([...accounts.values()].map((a) => a.record), settings.primaryAccountId)

// Agent in der App: Claude Code des Nutzers mit Plenums Werkzeugen im Prozess, dazu Entwürfe und Öffnen in der App
function startAgent(): void {
  const agentDir = join(app.getPath('userData'), 'agent')
  const tools = plenumTools('agent_tool_called', (deps) =>
    createAppTools({
      accounts: deps.accounts,
      act: openDraft,
      primary: primaryId,
      fileRoots: () => [mcpFilesDir(), agentWorkspace(agentDir)]
    })
  )
  agent = new AgentService({
    dir: agentDir,
    tools,
    server: () => inProcessServer(mcpProtocol(AGENT_SERVER, tools)),
    settings: () => ({ claudePath: settings.agentClaudePath, model: settings.agentModel, titleModel: settings.agentTitleModel, permissionMode: settings.agentPermissionMode }),
    emitStatus: (s) => broadcast('agent-status', s),
    emitChats: (list) => broadcast('agent-chats', list),
    emitItem: (chatId, item) => broadcast('agent-item', { chatId, item }),
    openExternal: (url) => void shell.openExternal(url),
    log: (level, msg) => log[level](msg),
    query: observedQuery(
      () => analytics.aiSink(),
      (e) => log.warn('PostHog AI', scrubText(e instanceof Error ? e.message : String(e), 300))
    )
  })
}

function applySettings(patch: Partial<AppSettings>): AppSettings {
  const prev = settings
  settings = { ...settings, ...patch }
  store.saveSettings(settings)
  // Vor dem Zählen: Das Ausschalten selbst geht nicht mehr raus, das Einschalten schon
  const usageDataOn = settings.usageData !== false
  const usageDataTurnedOn = usageDataOn && prev.usageData === false
  analytics.setEnabled(usageDataOn)
  for (const c of settingsChanges(prev, settings)) analytics.track(c.event, c.props, { active: true })
  // Was sich geändert hat, während nichts gesendet wurde, kommt mit dem Einschalten nach
  if (usageDataTurnedOn) analytics.setProperties(settingsProps())
  else syncSettingsProps()
  if (patch.theme) nativeTheme.themeSource = settings.theme
  if ('language' in patch) applyLocale()
  if ('timeFormat' in patch) setTimeFormat(settings.timeFormat)
  if ('eventReminders' in patch || 'accountParts' in patch) fetchAllReminders()
  if ('syncPresence' in patch && presenceSync) {
    presenceSync.enabled = !!settings.syncPresence
    void presenceSync.tick()
  }
  if ('agentPermissionMode' in patch) agent?.applyPermissionMode()
  if ('mcpRemoteAnswers' in patch) remote?.refresh()
  // Experiment aus: laufende Chats und eine offene Anmeldung beenden
  if (patch.agentLab === false) agent?.shutdown()
  if ('callNotesLab' in patch && !!prev.callNotesLab !== !!settings.callNotesLab) {
    calls?.notesSettingChanged()
    if (notesOn()) callNotes?.recover()
    broadcast('call-notes', notesOn() ? (callNotes?.list() ?? []) : [])
  }
  // Kürzer aufheben: älterer Ton geht gleich, die Liste zeigt die neuen Fristen
  if ('callNotesKeepAudio' in patch && callNotes) {
    callNotes.expire()
    broadcast('call-notes', notesOn() ? callNotes.list() : [])
  }
  broadcast('settings', settings)
  pushPrefs()
  plenum?.localChanged()
  return settings
}

function pushPrefs(): void {
  calls?.setPreferredDevices({ camera: settings.preferredCamera, mic: settings.preferredMic, speaker: settings.preferredSpeaker })
}

const usage = usageContext(() => accounts)
const isUiContents = (wc: Electron.WebContents) => [...uiWindows].some((w) => !w.isDestroyed() && w.webContents === wc)

function setupIpc(): void {
  setupUiAnalytics(isUiContents)
  ipcMain.handle('api', async (e, name: keyof ApiMethods, ...args: unknown[]) => {
    const handlers = createHandlers(() => BrowserWindow.fromWebContents(e.sender))
    const fn = handlers[name] as (...a: unknown[]) => unknown
    if (!fn) throw new Error(`Unbekannte Methode ${name}`)
    const started = Date.now()
    try {
      const result = await fn(...args)
      trackApiCall(name, args, result, Date.now() - started, usage)
      return result
    } catch (err) {
      log.warn(`api ${name} failed`, (err as Error).message)
      trackApiFailure(name, err)
      throw err
    }
  })
  ipcMain.on('focus-context', (_e, ctx: { accountId?: string; conversationId?: string }) => {
    focusContext = ctx
  })
}

// Sprache der Oberfläche, wenn die Einstellung „Systemsprache“ ist
function systemLocale(): Locale {
  return resolveLocale('system', app.getPreferredSystemLanguages())
}

// Setzt die Sprache aus den Einstellungen und baut alles neu, was schon Text zeigt
function applyLocale(): void {
  const next = resolveLocale(settings.language, app.getPreferredSystemLanguages())
  if (next === getLocale()) return
  setLocale(next)
  log.info(`Sprache: ${next}`)
  // Ohne Fenster gibt es kein Menü (Servermodus)
  if (features.ui) buildMenu()
  updater.localeChanged()
  broadcast('locale', next)
  for (const a of accounts.values()) a.localeChanged()
}

function buildMenu(): void {
  tray.refresh()
  if (!isMac) return Menu.setApplicationMenu(Menu.buildFromTemplate(otherMenu()))
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: appName,
      submenu: [
        { role: 'about', label: t('Über {app}', { app: appName }) },
        {
          label: t('Nach Updates suchen …'),
          click: () => {
            mainWindow.navigate({ accountId: '', view: 'settings', settingsPage: 'updates' })
            void updater.check()
          }
        },
        { type: 'separator' },
        {
          label: t('Einstellungen …'),
          accelerator: 'Cmd+,',
          click: () => openSettings()
        },
        { type: 'separator' },
        { role: 'hide', label: t('{app} ausblenden', { app: appName }) },
        { role: 'hideOthers', label: t('Andere ausblenden') },
        { role: 'unhide', label: t('Alle einblenden') },
        { type: 'separator' },
        { role: 'quit', label: t('{app} beenden', { app: appName }) }
      ]
    },
    {
      label: t('Bearbeiten##Menü'),
      submenu: [
        { role: 'undo', label: t('Widerrufen') },
        { role: 'redo', label: t('Wiederholen##Menü') },
        { type: 'separator' },
        { role: 'cut', label: t('Ausschneiden') },
        { role: 'copy', label: t('Kopieren') },
        { role: 'paste', label: t('Einsetzen') },
        { role: 'selectAll', label: t('Alles auswählen') }
      ]
    },
    {
      label: t('Darstellung##Menü'),
      submenu: [
        { role: 'reload', label: t('Neu laden##Menü') },
        { role: 'toggleDevTools', label: t('Entwicklerwerkzeuge') },
        { type: 'separator' },
        { role: 'resetZoom', label: t('Originalgröße') },
        { role: 'zoomIn', label: t('Vergrößern##Menü') },
        { role: 'zoomOut', label: t('Verkleinern##Menü') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('Vollbild') }
      ]
    },
    {
      label: t('Fenster##Menü'),
      submenu: [
        { role: 'minimize', label: t('Im Dock ablegen') },
        { role: 'zoom', label: t('Zoomen') },
        { label: appName, accelerator: 'Cmd+0', click: () => showMain() },
        { type: 'separator' },
        { role: 'front', label: t('Alle nach vorne bringen') }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// Linux und Windows: Menüleiste im Fenster, erscheint mit Alt. Ausblenden, Dock und „Alle nach
// vorne bringen“ gibt es dort nicht.
function otherMenu(): Electron.MenuItemConstructorOptions[] {
  return [
    {
      label: t('Datei##Menü'),
      submenu: [
        { label: t('Einstellungen …'), accelerator: 'Ctrl+,', click: () => openSettings() },
        {
          label: t('Nach Updates suchen …'),
          click: () => {
            mainWindow.navigate({ accountId: '', view: 'settings', settingsPage: 'updates' })
            void updater.check()
          }
        },
        { type: 'separator' },
        { role: 'close', label: t('Fenster schließen') },
        { role: 'quit', label: t('{app} beenden', { app: appName }) }
      ]
    },
    {
      label: t('Bearbeiten##Menü'),
      submenu: [
        { role: 'undo', label: t('Widerrufen') },
        { role: 'redo', label: t('Wiederholen##Menü') },
        { type: 'separator' },
        { role: 'cut', label: t('Ausschneiden') },
        { role: 'copy', label: t('Kopieren') },
        { role: 'paste', label: t('Einsetzen') },
        { role: 'selectAll', label: t('Alles auswählen') }
      ]
    },
    {
      label: t('Darstellung##Menü'),
      submenu: [
        { role: 'reload', label: t('Neu laden##Menü') },
        { role: 'toggleDevTools', label: t('Entwicklerwerkzeuge') },
        { type: 'separator' },
        { role: 'resetZoom', label: t('Originalgröße') },
        { role: 'zoomIn', label: t('Vergrößern##Menü') },
        { role: 'zoomOut', label: t('Verkleinern##Menü') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('Vollbild') }
      ]
    },
    {
      label: t('Fenster##Menü'),
      submenu: [{ role: 'minimize', label: t('Minimieren') }, { label: appName, click: () => showMain() }]
    },
    {
      label: t('Hilfe##Menü'),
      submenu: [{ role: 'about', label: t('Über {app}', { app: appName }) }]
    }
  ]
}

function openSettings(): void {
  mainWindow.navigate({ accountId: '', view: 'settings' })
}

// ⌘ , bzw. Strg+, vor der Seite abfangen: Electron gibt das Kürzel erst an die Seite im vorderen Fenster
// und nur ohne preventDefault an das Menü. Teams-Web und Anmeldeseiten schlucken es sonst.
app.on('web-contents-created', (_e, wc) => {
  wc.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && mailKeyAction(input) && !input.isAutoRepeat) forwardMailKey(wc, input.key)
    if (!isSettingsShortcut(input, process.platform)) return
    e.preventDefault()
    if (!input.isAutoRepeat) openSettings()
  })
})

// Entfernen und Backspace für die offene Mail, wenn der Fokus im Mailtext steht: Der liegt in einem
// iframe ohne Skripte, seine Tasten erreichen die Seite nicht. Die Seite prüft selbst, ob es die Mail ist.
function forwardMailKey(wc: Electron.WebContents, key: string): void {
  const frame = wc.focusedFrame
  if (!frame || frame === wc.mainFrame || !isUiContents(wc)) return
  wc.send('event', 'mail-key', key)
}

// Linux und Windows: Die Menüleiste aller Fenster (auch Anmeldung und Teams) erscheint erst mit Alt
if (!isMac) {
  app.on('browser-window-created', (_e, win) => {
    win.setAutoHideMenuBar(true)
    win.setMenuBarVisibility(false)
  })
}

app.on('second-instance', () => {
  if (features.ui) showMain()
})
app.on('activate', () => {
  if (features.ui) showMain()
})
app.on('browser-window-focus', (_e, win) => trackFocus(win, isUiContents))
// Signaturen mit Apple Intelligence (native/mail-signatures.swift), gebaut von scripts/native.mjs
const signatureModel = new SignatureModel(
  app.isPackaged ? join(process.resourcesPath, 'native', 'mail-signatures') : join(app.getAppPath(), 'out', 'native', 'mail-signatures'),
  { log }
)
// Mitschriften mit Speech und Apple Intelligence (native/call-notes.swift), ebenso gebaut
const notesHelper = new NotesHelper(app.isPackaged ? join(process.resourcesPath, 'native', 'call-notes') : join(app.getAppPath(), 'out', 'native', 'call-notes'), { log })
// Experiment an und ein Mac mit dem Hilfsprogramm
const notesOn = (): boolean => !!settings?.callNotesLab && notesHelper.present
const notesLanguage = (): string => callNotesLanguage(settings.callNotesLanguage)
// Für die automatische Erkennung: Sprachen des Macs, der Oberfläche, Deutsch und Englisch
const notesCandidates = (): string[] => languageCandidates(app.getPreferredSystemLanguages(), getLocale())
const notesKeepDays = (): number => settings.callNotesKeepAudio ?? 30

// Bei SIGTERM sauber beenden, damit Cookies und Speicher geschrieben werden
process.on('SIGTERM', () => app.quit())
process.on('SIGINT', () => app.quit())

app.on('before-quit', () => {
  // Nach dem Senden der Nutzungsdaten ruft will-quit app.quit() ein zweites Mal
  if (quitting) return
  quitting = true
  for (const a of accounts.values()) void a.engine.ses.cookies.flushStore().catch(() => undefined)
  // Laufenden Anruf beenden und die Endpunkte abmelden, damit Teams nicht weiter hierher klingelt und zustellt.
  // will-quit wartet kurz darauf.
  // Vom Abgleich gesetzten Status vorher zurücknehmen, solange die Konten noch Tokens haben. Höchstens eine
  // Sekunde, sonst holt das der nächste Start nach.
  const released = Promise.race([presenceSync?.releaseAll(), new Promise((r) => setTimeout(r, 1_000))])
  const stopAccounts = released.then(() => Promise.all([...accounts.values()].map((a) => a.stop())))
  shutdownWork = Promise.all([calls?.stopAll(), callNotes?.stopAll(), stopAccounts, ...[...others.values()].map((a) => a.stop())]).then(() => undefined)
  void mcp?.stop()
  // Erst dem Server sagen, dass hier niemand mehr antwortet, dann die Verbindung schließen
  const remoteStopped = Promise.race([remote?.stop(), new Promise((r) => setTimeout(r, 1_500))]).then(() => plenum?.stop())
  shutdownWork = Promise.all([shutdownWork, remoteStopped]).then(() => undefined)
  cliSocket?.close()
  agent?.shutdown()
  signatureModel.stop()
  notesHelper.close()
})
// Wartende Nutzungsdaten noch senden, höchstens zwei Sekunden lang. Ohne PostHog-Client
// (kein Schlüssel) beendet sich die App in einem Durchgang.
let analyticsDrain: 'idle' | 'running' | 'done' = 'idle'
let shutdownWork: Promise<void> | undefined
app.on('will-quit', (e) => {
  if (analyticsDrain === 'done' || (analyticsDrain === 'idle' && !analytics.needsDrain && !shutdownWork)) return
  e.preventDefault()
  if (analyticsDrain === 'running') return
  analyticsDrain = 'running'
  // Ist nichts mehr zu senden, löst shutdown() noch während dieses Ereignisses auf. Ein app.quit() hier
  // ignoriert Electron, weil es das Beenden gerade erst abbricht, deshalb erst in der nächsten Runde.
  const unregister = Promise.race([shutdownWork, new Promise((r) => setTimeout(r, 2_000))])
  void Promise.all([analytics.shutdown(), unregister]).finally(() => {
    analyticsDrain = 'done'
    setImmediate(() => app.quit())
  })
})
app.on('window-all-closed', () => {
  /* App bleibt aktiv wie Teams */
})

void app.whenReady().then(() => {
  // Headless-Client: Datenordner nur für den Benutzer. Ohne Schlüsselbund liegen dort Geheimnisse im Klartext
  // (secrets.ts), Electron legt ihn sonst mit den Rechten der umask an.
  if (serverMode && process.platform !== 'win32') {
    try {
      chmodSync(app.getPath('userData'), 0o700)
    } catch (e) {
      log.warn(`Datenordner: Rechte nicht gesetzt (${(e as Error).message})`)
    }
  }
  settings = store.loadSettings()
  setLocale(resolveLocale(settings.language, app.getPreferredSystemLanguages()))
  setTimeFormat(settings.timeFormat)
  if (migration === 'legacy-running' && legacyDataDir) {
    const legacyName = basename(legacyDataDir)
    if (serverMode) {
      console.error(`Plenum: „${legacyName}“ läuft noch. Erst beenden, dann Plenum neu starten.`)
      app.quit()
      return
    }
    dialog.showMessageBoxSync({
      type: 'warning',
      message: t('Bitte beende zuerst „{name}“', { name: legacyName }),
      detail: t('{app} übernimmt beim ersten Start die Konten und Anmeldungen aus „{name}“. Das geht nur, solange die alte App nicht läuft. Beende „{name}“ und starte {app} dann erneut.', {
        app: appName,
        name: legacyName
      })
    })
    app.quit()
    return
  }
  app.setAboutPanelOptions({ applicationName: appName, applicationVersion: app.getVersion(), iconPath: windowIcon() })
  // Dev läuft als Electron.app aus node_modules und hätte sonst deren Icon. Erzeugt von `pnpm run icons`,
  // PR-Builds bringen das Dev-Icon im Bundle mit.
  if (variant === 'dev' && !app.isPackaged) app.dock?.setIcon(join(app.getAppPath(), 'build/icon-dev.png'))
  // Startet unter macOS Notification Center neu, im Headless-Client gibt es keine Mitteilungen
  if (features.notifications) refreshNotificationIcon()
  if (!isMac && features.ui) tray.start()
  nativeTheme.themeSource = settings.theme
  analytics.setEnabled(settings.usageData !== false)
  const launch = analytics.init({ variant, dynamic: () => ({ account_count: accounts.size }) })
  setupCrashReporting(isUiContents)
  let lastUpdate: UpdateState | undefined
  updater = new Updater(
    (state) => {
      if (lastUpdate) for (const ev of updateEvents(lastUpdate, state)) analytics.track(ev.event, ev.props)
      lastUpdate = state
      broadcast('update-state', state)
    },
    () => app.quit()
  )
  lastUpdate = updater.state
  // Ohne Oberfläche auch ohne Electrons Standardmenü und dessen Tastenkürzel
  if (features.ui) buildMenu()
  else Menu.setApplicationMenu(null)
  setupIpc()
  // Beginnt ein Anruf, verschwindet die Erinnerung an diese Besprechung gleich, nicht erst im nächsten Takt
  calls = new CallManager((event, payload) => {
    broadcast(event, payload)
    if (event === 'call-state') liveNotifications.closeRead(stillOpen)
  }, () => quitting)
  // Ein Gerätewechsel im Anruf wird der neue Standard in den Einstellungen
  const deviceKey = { mic: 'preferredMic', camera: 'preferredCamera', speaker: 'preferredSpeaker' } as const
  calls.onDevicePicked = (kind, label) => {
    if (settings[deviceKey[kind]] !== label) applySettings({ [deviceKey[kind]]: label })
  }
  callNotes = new CallNotes({
    dir: join(app.getPath('userData'), 'call-notes'),
    helper: notesHelper,
    language: notesLanguage,
    candidates: notesCandidates,
    keepAudioDays: notesKeepDays,
    compress: compressAudio,
    changed: (list) => broadcast('call-notes', notesOn() ? list : []),
    log,
    processed: (r) => analytics.track('call_notes_processed', { status: r.status, error: r.error ?? null, minutes: r.minutes, lines: r.lines, summary: r.summary })
  })
  calls.notes = { enabled: notesOn, mode: () => settings.callNotesMode ?? 'manual', languages: () => notesCandidates(), store: callNotes }
  // Mitschriften, die beim letzten Beenden noch liefen oder warteten; Ton fertiger Mitschriften löschen
  callNotes.recover(notesOn())
  // Aufgehobenen Ton löschen, sobald seine Zeit um ist
  setInterval(() => callNotes?.expire(), 60 * 60_000)
  sounds = new TeamsSounds({ dir: join(app.getPath('userData'), 'sounds'), fetch: (url) => net.fetch(url), log: (text) => log.info(text) })
  if (features.calls) setTimeout(() => void sounds.warm(), 20_000)
  pushPrefs()
  if (features.ui) handleMediaProtocol((id) => accounts.get(id), (id) => others.get(id))

  const records = store.loadAccounts()
  // Das Anmeldefenster öffnet beim Start nur für das Hauptkonto von selbst
  const primary = primaryAccountId(records, settings.primaryAccountId)
  for (const r of records) addAccountService(r, r.id === primary, false)
  // Doppelte Gastmandanten erkennen, bevor sie Tokens holen
  markDuplicates()
  for (const a of accounts.values()) a.start()
  for (const { record, password } of loadICloud()) {
    const acct = new ICloudAccount(record, password, icloudServers())
    addOtherService(acct)
    acct.start()
  }
  for (const { record, refreshToken } of loadGoogle()) {
    const acct = new GoogleAccount(record, refreshToken, builtInGoogleClient() ?? { clientId: '', clientSecret: '' }, googleServers())
    addOtherService(acct)
    acct.start()
  }
  startPlenum()
  startMcp()
  if (features.agent) startAgent()
  if (features.ui) showMain()
  if (features.notifications) {
    setInterval(fetchAllReminders, REMINDER_FETCH_INTERVAL)
    setInterval(remindEvents, REMINDER_TICK)
  }

  if (launch.updatedFrom) analytics.track('app_updated', { from_version: launch.updatedFrom })
  analytics.track(
    'app_started',
    { launch_ms: Math.round(process.uptime() * 1000), first_launch: launch.firstLaunch, updated_from: launch.updatedFrom, notifications: settings.notifications, language: getLocale(), language_setting: settings.language ?? 'system' },
    {
      active: true,
      set: { app_version: app.getVersion(), app_channel: variant, os_version: process.getSystemVersion(), arch: process.arch, account_count: accounts.size, plenum_account: plenum?.signedIn ?? false, ...settingsProps() },
      setOnce: { first_version: app.getVersion() }
    }
  )

  // Präsenz: Aktivität melden, damit sie nicht auf „Abwesend“ fällt, solange man am Rechner ist.
  // Der Servermodus legt gar keinen Präsenz-Endpunkt an, Teams bildet den Status aus den anderen Geräten.
  if (features.presence) {
    const reportActivity = (): void => {
      const idle = powerMonitor.getSystemIdleTime()
      const locked = powerMonitor.getSystemIdleState(1) === 'locked'
      for (const a of accounts.values()) a.reportActivity(idle, locked)
    }
    setInterval(reportActivity, 30_000)
    setTimeout(reportActivity, 5_000)
    powerMonitor.on('lock-screen', reportActivity)
    powerMonitor.on('unlock-screen', reportActivity)
    // Status zwischen den Konten abgleichen setzt den Status in Teams, im Servermodus nie
    setupPresenceSync()
  }
  powerMonitor.on('suspend', () => {
    calls?.suspend()
    for (const a of accounts.values()) a.suspend()
  })
  powerMonitor.on('resume', () => {
    calls?.resume()
    for (const a of accounts.values()) a.resume()
    // Termine können sich im Ruhezustand geändert haben
    if (features.notifications) fetchAllReminders()
  })
  startResourceMonitor({ accounts: () => accounts.values(), calls: () => calls, uiWindows })
  setTimeout(pushPrefs, 5000)
  if (features.updates) updater.start()
})

export { accounts, calls }
