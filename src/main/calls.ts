/* eslint-disable @typescript-eslint/no-explicit-any */
// Anrufe ohne Teams-Web-App. Signalisierung je Konto in src/main/calling (eigener Trouter, Anrufdienst),
// Medien im versteckten Medienfenster (src/renderer/src/media/host.ts). Anruf- und Pop-out-Fenster bekommen
// die Videos über die Medienbrücke, Zustand und Befehle laufen über call-state und callAction.
import { BrowserWindow, desktopCapturer, dialog, ipcMain, screen, session, shell, systemPreferences, webContents, type DesktopCapturerSource } from 'electron'
import { randomUUID } from 'node:crypto'
import { release } from 'node:os'
import type { AccountService } from './account'
import type { BridgeMessage, CallAction, CallDevices, CallNoteInfo, CallNotesMode, CallParticipant, CallState, IncomingCall, MediaStreamInfo, Person, TranscriptEntry } from '@shared/types'
import type { CallNotes, NoteMeta } from './call-notes'
import { createCallWindow, createIncomingWindow, createMediaWindow, createPopoutWindow, uiWindows } from './windows'
import { log } from './log'
import { analytics } from './analytics'
import { isTeamsUrl, mayReceiveTokens } from './engine/hosts'
import { chromeUserAgent } from './engine/engine'
import { TEAMS_CLIENT_VERSION } from './engine/teams-auth'
import { msg, t, type Msg } from '@shared/i18n'
import { displayResponse } from './display-response'
import { CallingEngine } from './calling/engine'
import { callbackUrl, clientInformation, CONVERSATION_PATHS, modalities, newId, parseMeetingLink, type IncomingInvite, type LocalParticipant, type MeetingLink } from './calling/ngc'
import type { CallSession, EndReason, SessionEvent } from './calling/session'
import { TRAP_URL, TurnCredentials } from './calling/turn'
import { openSocket, stableEndpointId } from './calling/trouter'
import { localToNgc, ngcToLocal, offerPlan, type MediaLabel } from '@shared/calling/sdp-ngc'
import { admitBody, consentBody, muteOthersBody, publishHandBody, reactionBody, removeHandBody, Roster } from '@shared/calling/roster'
import { botCommand, botInvitation, LiveTranscript, RECORDER_BOT, type BotData } from '@shared/calling/transcript'
import { isSpeaking, meetingSpeaker } from '@shared/calling/speaking'
import { assignVideoSlots } from '@shared/calling/video-slots'
import { parseVideoControl } from '@shared/calling/video-control'
import {
  remoteStreamId,
  SELF_STREAM,
  type LocalDescription,
  type MediaCommand,
  type MediaCommandResult,
  type MediaEvent,
  type MediaHostMessage,
  type MediaSetup,
  type MidInfo,
  type StreamLabel,
  type TrackInfo
} from '@shared/calling/media-host'
import type { VideoSubscription } from '@shared/calling/media-control'

type Broadcast = (event: string, payload: unknown) => void

// Electron 45 wirft bei cb({}) "Video was requested, but no video stream was provided".
// Mit null lehnt es die Anfrage ab, und getDisplayMedia() scheitert sauber.
function denyDisplay(cb: (s: any) => void): void {
  cb(null)
}

const SHARE_FAILED: Record<string, Msg> = {
  disabled: msg('Teilen geht erst, wenn der Anruf verbunden ist.'),
  source: msg('Diese Quelle ließ sich nicht teilen. Nimm ein anderes Fenster oder den ganzen Bildschirm.'),
  unknown: msg('Das Teilen ließ sich nicht starten. Versuch es gleich noch einmal.')
}

const ADD_FAILED: Record<string, Msg> = {
  no_call: msg('Personen lassen sich erst hinzufügen, wenn der Anruf verbunden ist.'),
  no_entry: msg('In diesem Anruf lassen sich keine Personen hinzufügen.'),
  already_in_call: msg('Die Person ist schon im Anruf.'),
  unknown: msg('Die Person wurde nicht hinzugefügt.')
}

// Warum die Transkription nicht startet (transcript_start_failed)
const TRANSCRIPT_FAILED: Record<string, Msg> = {
  token: msg('Microsoft hat Plenum keinen Zugang zur Transkription gegeben.'),
  invite: msg('Teams hat die Transkription nicht in den Anruf geholt.'),
  host: msg('Der Transkriptionsdienst meldet eine unbekannte Adresse. Plenum schickt ihm deshalb keine Anmeldung.'),
  command: msg('Teams hat die Transkription abgelehnt. Vielleicht erlaubt deine Organisation sie hier nicht.'),
  timeout: msg('Die Transkription ist nicht angelaufen. Versuch es gleich noch einmal.')
}

// So lange darf Start oder Stopp der Transkription dauern, bis der Bot den neuen Zustand meldet
const TRANSCRIBE_MS = 60_000

// Freiton im Gruppenanruf höchstens so lange, wenn niemand abnimmt
const GROUP_RING_MS = 60_000

// Text im Anruffenster, wenn der Anruf ohne Verbindung endet
const END_TEXT: Partial<Record<EndReason, Msg>> = {
  declined: msg('Der Anruf wurde abgelehnt.'),
  busy: msg('Besetzt.'),
  unavailable: msg('Die Person ist gerade nicht erreichbar.'),
  'no-answer': msg('Niemand hat abgenommen.'),
  timeout: msg('Der Anruf kam nicht zustande.'),
  // Vom Dienst beendet, bevor der Anruf stand (z. B. Ziel unbekannt)
  remote: msg('Der Anruf kam nicht zustande.'),
  failed: msg('Der Anruf konnte nicht gestartet werden.')
}

// Reaktionen, wie Teams sie im Anruf schickt (das Anruffenster nennt sie so)
const REACTIONS = new Set(['like', 'heart', 'applause', 'laugh', 'surprised'])

type CallOrigin = 'meeting' | 'call' | 'incoming'

// Grund für call_start_failed (Nutzungsdaten): nur feste Werte, nie Fehlertexte
function failReason(m: string): string {
  if (m === 'trouter-down') return 'trouter'
  if (m === 'bad-link') return 'link'
  if (m === 'no-target') return 'target'
  if (/NotAllowed|NotFound|Permission/i.test(m)) return 'permission'
  if (/^media-/.test(m)) return 'media'
  if (/^(attach|accept)-|^no-offer$/.test(m)) return 'answer'
  return 'other'
}

interface CallStats {
  origin: CallOrigin
  requestedAt: number
  connectedAt?: number
  lastPhase: string
  maxParticipants: number
  sharedScreen: boolean
  cameraUsed: boolean
  lobby: boolean
  reported: boolean
}

// Ein laufender oder startender Anruf
interface Call {
  id: string
  acct: AccountService
  origin: CallOrigin
  session?: CallSession
  roster: Roster
  meeting: boolean
  title: string
  conversationId?: string
  // 1:1: Gegenseite
  remote?: { id: string; name: string }
  // Besprechung: Link und Ziel des Beitritts
  link?: MeetingLink
  phase: CallState['phase']
  startedAt?: number
  muted: boolean
  cameraOn: boolean
  sharing: boolean
  error?: string
  endText?: string
  // Medien
  mediaReady?: Promise<void>
  localSdp?: string
  midInfo: MidInfo[]
  tracks: TrackInfo[]
  dtlsRole?: 'active' | 'passive'
  levels: { remote: number; self: number }
  dominant: number[]
  // Dominante Sprecher der Verbindung, die die Mitschrift aufnimmt
  heard: number[]
  // Nach dem Umzug, bis der Medienprozess die Mitschrift auf die neue Verbindung umgehängt hat
  // (notesSpeakers). Bis dahin bleibt die bisherige Zuordnung, etwa das Gegenüber eines 1:1-Anrufs.
  recorderMoving?: boolean
  // Besprechung: Quelle (MSI) je Empfangs-m-Zeile
  subscriptions: Map<string, number>
  self: LocalParticipant
  renegotiating: Promise<void>
  mcpSourceSent?: number
  // Letzte Folgenummer der Videovorgaben (controlVideoStreaming) je eigener Quelle
  videoControlSeq: Map<number, number>
  recordingNoticed: boolean
  // Zuletzt geloggte Zahl der Personen im Wartebereich
  lobbyLogged?: number
  connectionLost?: NodeJS.Timeout
  // Freiton läuft (ausgehend, bis jemand abnimmt)
  ringing: boolean
  ringCap?: NodeJS.Timeout
  // Zweite Verbindung, solange der Dienst den Anruf umzieht
  staged?: StagedConnection
  transcript: LiveTranscript
  // Plenum startet oder beendet die Transkription, bis der Bot im Roster den neuen Zustand zeigt
  transcribe?: Transcribing
  // Mitschrift auf dem Mac: ID und ob gerade aufgenommen wird
  notes?: { id: string; on: boolean }
  // Im Anruf beendet: „Immer mitschreiben“ startet sie in diesem Anruf nicht wieder
  notesStopped?: boolean
}

// Mitschrift auf dem Mac (Experiment callNotesLab), gesetzt in index.ts
export interface NotesHost {
  enabled(): boolean
  mode(): CallNotesMode
  // Sprachen zur Auswahl im Anruf (BCP 47), neben „automatisch“
  languages(): string[]
  store: Pick<CallNotes, 'start' | 'resume' | 'pause' | 'audio' | 'speaker' | 'participants' | 'finish' | 'setLanguage' | 'languageOf'>
}

interface Transcribing {
  action: 'start' | 'stop'
  // Gleich in Einladung und Befehl
  correlationId: string
  // Befehl an den Bot unterwegs oder geschickt
  sent: boolean
  timer: NodeJS.Timeout
}

// Teams' reconnectManager: Ein ganz neues Angebot des Dienstes (Wechsel zum Gruppenanruf) bekommt eine zweite
// Verbindung, die bisherige läuft weiter. retargetCompleted entscheidet, welche bleibt, sonst übernimmt die neue,
// sobald sie steht. prev: Zustand der bisherigen Verbindung, falls sie bleibt.
interface StagedConnection {
  escalation: boolean
  camera: boolean
  connected: boolean
  prev: Pick<Call, 'localSdp' | 'dtlsRole' | 'midInfo' | 'meeting' | 'mcpSourceSent' | 'subscriptions'>
  timer: NodeJS.Timeout
  settled: Promise<void>
  settle: () => void
}

// So lange wartet die zweite Verbindung höchstens auf das Ergebnis des Umzugs
const STAGE_MS = 30_000

interface Ring {
  acct: AccountService
  session: CallSession
  invite: IncomingInvite
  attached: Promise<string | undefined>
  info: IncomingCall
  // Teilnehmerliste aus der Zeit des Klingelns: Die Antwort auf attach bringt die volle Liste, danach kommen nur
  // Änderungen. Wer im laufenden Anruf nichts ändert, fehlte sonst nach dem Annehmen.
  early: SessionEvent[]
}

function osName(): string {
  return process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux'
}

// DTLS-Rolle nach einer Aushandlung, für Folgeangebote (localToNgc ersetzt damit actpass)
function dtlsRoleAfter(offerer: 'local' | 'remote', localSdp: string | undefined, remoteSdp: string): 'active' | 'passive' | undefined {
  const setup = (sdp: string | undefined) => /a=setup:(active|passive)/.exec(sdp ?? '')?.[1] as 'active' | 'passive' | undefined
  if (offerer === 'local') {
    const r = setup(remoteSdp)
    return r === 'active' ? 'passive' : r === 'passive' ? 'active' : undefined
  }
  return setup(localSdp)
}

// ---------- Medienfenster ----------

class MediaHost {
  win: BrowserWindow | null = null
  private ready?: Promise<void>
  private readyResolve?: () => void
  private seq = 0
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()

  constructor(
    private readonly onEvent: (e: MediaEvent) => void,
    private readonly onStreams: (s: MediaStreamInfo[]) => void,
    private readonly onBridge: (m: BridgeMessage) => void,
    private readonly onReady: () => void,
    private readonly onNotes: (m: Extract<MediaHostMessage, { type: 'notes' }>) => void
  ) {}

  get wcId(): number | undefined {
    return this.win && !this.win.isDestroyed() ? this.win.webContents.id : undefined
  }

  open(): Promise<void> {
    if (this.win && !this.win.isDestroyed() && this.ready) return this.ready
    this.ready = new Promise<void>((resolve) => (this.readyResolve = resolve))
    const win = createMediaWindow()
    this.win = win
    win.on('closed', () => {
      if (this.win !== win) return
      this.win = null
      this.ready = undefined
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer)
        p.reject(new Error('media-window-closed'))
        this.pending.delete(id)
      }
    })
    return this.ready
  }

  handle(m: MediaHostMessage): void {
    switch (m.type) {
      case 'ready':
        this.readyResolve?.()
        this.onReady()
        break
      case 'result': {
        const p = this.pending.get(m.id)
        if (!p) break
        this.pending.delete(m.id)
        clearTimeout(p.timer)
        if (m.ok) p.resolve(m.value)
        else p.reject(new Error(m.error))
        break
      }
      case 'event':
        this.onEvent(m.event)
        break
      case 'streams':
        this.onStreams(m.streams)
        break
      case 'bridge':
        this.onBridge(m.msg)
        break
      case 'notes':
        this.onNotes(m)
        break
    }
  }

  async cmd<K extends MediaCommand['op']>(cmd: Extract<MediaCommand, { op: K }>, timeout = 20_000): Promise<MediaCommandResult[K]> {
    await this.open()
    const win = this.win
    if (!win || win.isDestroyed()) throw new Error('media-window-closed')
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`media-timeout:${cmd.op}`))
      }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      win.webContents.send('event', 'media-cmd', { id, cmd })
    })
  }

  send(name: string, payload: unknown): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send('event', name, payload)
  }

  close(): void {
    const win = this.win
    if (!win || win.isDestroyed()) return
    void this.cmd({ op: 'close' }, 3000)
      .catch(() => undefined)
      .finally(() => {
        if (!win.isDestroyed()) win.destroy()
      })
    this.win = null
    this.ready = undefined
  }
}

export class CallManager {
  state: CallState | null = null
  incoming: IncomingCall | null = null
  streams: MediaStreamInfo[] = []
  callWindow: BrowserWindow | null = null
  incomingWindow: BrowserWindow | null = null
  popouts = new Set<BrowserWindow>()
  private call?: Call
  private readonly rings = new Map<string, Ring>()
  // Anruf- und Pop-out-Fenster, die abonniert haben, bevor es ein Medienfenster gab
  private readonly waitingReceivers = new Set<number>()
  private readonly engines = new Map<string, { engine: CallingEngine; turn: TurnCredentials }>()
  private readonly media: MediaHost
  private compact = false
  // Ton im Anruf. Die Lautstärke bleibt für den nächsten Anruf, stumm nur bis zum Auflegen.
  private sound = { muted: false, volume: 100 }
  // Geräte, die im Anruf gewählt wurden, für den nächsten Anruf. Ändert sich der Standard in den
  // Einstellungen, gilt wieder er.
  private devices: { mic?: string; camera?: string; speaker?: string } = {}
  // Geräte aus den Einstellungen (Namen)
  private preferred: { mic?: string; camera?: string; speaker?: string } = {}
  // Ein Wechsel im Anruf: Name des Geräts, undefined für das Standardgerät des Systems
  onDevicePicked?: (kind: 'mic' | 'camera' | 'speaker', label: string | undefined) => void
  // Eingehender Anruf, für Mitteilungen auf dem iPhone (phone/push.ts). callId vergibt der Anrufdienst, sie ist
  // auf allen Geräten gleich.
  onRing?: (ring: { accountId: string; callId: string; callerName: string; callerMri?: string; video: boolean; detail?: string }) => void
  // Rauschunterdrückung, gilt auch für die zweite Verbindung beim Umzug und den nächsten Anruf
  private noiseSuppression = true
  private normalBounds?: Electron.Rectangle
  private closeTimer?: NodeJS.Timeout
  private pendingDisplay?: { cb: (s: any) => void; sources: DesktopCapturerSource[] }
  private loadingDisplay?: { cb: (s: any) => void }
  private stats?: CallStats
  private displayReady = false
  // Mitschrift auf dem Mac, fehlt ohne das Experiment
  notes?: NotesHost

  constructor(
    private readonly broadcast: Broadcast,
    private readonly isQuitting: () => boolean = () => false
  ) {
    this.media = new MediaHost(
      (e) => this.onMediaEvent(e),
      (s) => this.onStreams(s),
      (m) => this.onMediaBridge(m),
      () => this.onMediaReady(),
      (m) => this.onNotesAudio(m)
    )
    ipcMain.on('bridge:send', (e, m: BridgeMessage) => this.onReceiverMessage(e.sender.id, m))
    ipcMain.on('media:msg', (e, m: MediaHostMessage) => {
      if (e.sender.id === this.media.wcId) this.media.handle(m)
    })
  }

  // ---------- Konten ----------

  // Beim Anlegen eines Kontos: Anruf-Trouter des Kontos. Er startet, sobald es einen Skype-Token gibt.
  setupSession(acct: AccountService): void {
    this.setupDisplayMedia()
    if (this.engines.has(acct.id)) return
    const tokens = acct.engine.tokens
    const engine = new CallingEngine({
      accountId: acct.id,
      epid: stableEndpointId(`plenum-calls:${acct.id}`),
      skypeToken: () => tokens.skype(),
      clientVersion: () => TEAMS_CLIENT_VERSION,
      clientInfo: () => clientInformation(TEAMS_CLIENT_VERSION, { os: osName(), osVer: release(), browserVer: process.versions.chrome ?? '' }),
      urls: () => tokens.callingUrls(),
      fetch: async (url, init) => {
        // Kleinschreibung: request() ergänzt accept und content-type sonst ein zweites Mal
        const headers = Object.fromEntries(Object.entries(init.headers).map(([k, v]) => [k.toLowerCase(), v]))
        const res = await acct.engine.request('other', url, { method: init.method, headers, body: init.body, raw: true, bare: true, timeout: init.timeout })
        return { status: res.status, text: await res.text().catch(() => '') }
      },
      socket: openSocket,
      log: (line) => log.info(`[${acct.id}] ${line}`),
      onIncoming: (inv) => this.onIncoming(acct, inv),
      userAgent: chromeUserAgent()
    })
    const turn = new TurnCredentials(
      async () => {
        const token = tokens.skype()
        if (!token) return { status: 401 }
        const res = await acct.engine.request('other', TRAP_URL, { method: 'GET', headers: { 'X-Skypetoken': token, 'api-version': '2', accept: 'application/json' }, bare: true, timeout: 15_000 })
        return { status: res.status, json: await res.json().catch(() => undefined) }
      },
      (line) => log.info(`[${acct.id}] ${line}`)
    )
    this.engines.set(acct.id, { engine, turn })
    // Starten, sobald ein Skype-Token da ist (aus authz)
    const tryStart = () => {
      if (tokens.skype() && !engine.up) engine.start()
      else engine.tokensChanged()
    }
    const prevOwn = tokens.onOwn
    tokens.onOwn = () => {
      prevOwn?.()
      tryStart()
    }
    acct.engine.on('ready', tryStart)
    tryStart()
  }

  // Konto entfernt oder App beendet: abmelden
  // Konto, in dem gerade ein Anruf oder eine Besprechung läuft (für den Abgleich des Status)
  get inCallAccountId(): string | undefined {
    return this.call?.phase === 'in-call' ? this.call.acct.id : undefined
  }

  async removeAccount(accountId: string): Promise<void> {
    const e = this.engines.get(accountId)
    this.engines.delete(accountId)
    await e?.engine.stop().catch(() => undefined)
  }

  // Konto läuft nicht mehr (doppelter Gastmandant): abmelden, er startet mit dem nächsten Skype-Token wieder
  async stopAccount(accountId: string): Promise<void> {
    await this.engines.get(accountId)?.engine.stop().catch(() => undefined)
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.engines.keys()].map((id) => this.removeAccount(id)))
  }

  // Schlafen und Aufwachen des Rechners: Die Anruf-Trouter trennen und verbinden danach sofort neu
  suspend(): void {
    for (const { engine } of this.engines.values()) engine.suspend()
  }

  resume(): void {
    for (const { engine } of this.engines.values()) engine.resume()
  }

  private engineOf(acct: AccountService): { engine: CallingEngine; turn: TurnCredentials } {
    let e = this.engines.get(acct.id)
    if (!e) {
      this.setupSession(acct)
      e = this.engines.get(acct.id)!
    }
    return e
  }

  private selfOf(acct: AccountService, engine: CallingEngine, participantId = newId()): LocalParticipant {
    const mri = acct.record.mri ?? (acct.engine.tokens.me.oid ? `8:orgid:${acct.engine.tokens.me.oid}` : '')
    return engine.participant(mri, acct.record.displayName || acct.me?.displayName, participantId)
  }

  // ---------- Bildschirmfreigabe ----------

  // Das Medienfenster läuft in der Standardsitzung. Die Quellenauswahl zeigt das Anruffenster.
  private setupDisplayMedia(): void {
    if (this.displayReady) return
    this.displayReady = true
    session.defaultSession.setDisplayMediaRequestHandler(
      (_req, cb) => {
        void (async () => {
          this.denyPendingDisplay()
          const t0 = Date.now()
          const req = { cb }
          this.loadingDisplay = req
          const target = this.callWindow && !this.callWindow.isDestroyed() ? this.callWindow : BrowserWindow.getFocusedWindow()
          if (target) {
            if (this.compact) this.setCompact(false)
            target.show()
            target.focus()
          }
          this.broadcast('display-sources-loading', true)
          // Ohne Freigabe in den Systemeinstellungen liefert macOS keine Quellen. getSources trotzdem aufrufen:
          // Erst das fragt beim ersten Mal nach der Berechtigung und trägt die App in die Liste ein.
          const access = process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted'
          let sources: DesktopCapturerSource[] = []
          try {
            sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 }, fetchWindowIcons: false })
            log.info(`display sources: ${sources.length} after ${Date.now() - t0} ms`)
          } catch (e) {
            log.warn('desktopCapturer.getSources failed', e instanceof Error ? e.message : String(e))
          }
          if (!sources.length) analytics.track('screen_share_failed', { reason: access === 'granted' ? 'sources' : 'permission' })
          if (this.loadingDisplay !== req) return
          this.loadingDisplay = undefined
          this.pendingDisplay = { cb, sources }
          this.broadcast(
            'display-sources',
            sources.map((s) => ({ id: s.id, name: s.name, thumbnail: s.thumbnail.toDataURL(), kind: s.id.startsWith('screen') ? 'screen' : 'window' }))
          )
        })()
      },
      { useSystemPicker: false }
    )
  }

  private denyPendingDisplay(): void {
    const l = this.loadingDisplay
    this.loadingDisplay = undefined
    if (l) denyDisplay(l.cb)
    const p = this.pendingDisplay
    this.pendingDisplay = undefined
    if (p) denyDisplay(p.cb)
  }

  pickDisplaySource(id: string | null): void {
    const p = this.pendingDisplay
    this.pendingDisplay = undefined
    if (!p) {
      this.denyPendingDisplay()
      return
    }
    const src = id ? p.sources.find((s) => s.id === id) : undefined
    if (!src) {
      denyDisplay(p.cb)
      return
    }
    try {
      p.cb(displayResponse(src))
    } catch (e) {
      log.warn(`display source ${src.id.startsWith('screen') ? 'screen' : 'window'} rejected`, e instanceof Error ? e.message : String(e))
      analytics.track('screen_share_failed', { reason: 'source' })
      this.broadcast('call-notice', t(SHARE_FAILED.source))
    }
  }

  // ---------- Starten ----------

  static threadFromJoinUrl(url: string): string | undefined {
    return parseMeetingLink(url)?.threadId ?? decodeURIComponent(url).match(/(19:meeting_[^/@]+@thread\.v2)/)?.[1]
  }

  private newCall(acct: AccountService, origin: CallOrigin, title: string, engine: CallingEngine, meeting: boolean): Call {
    return {
      id: randomUUID(),
      acct,
      origin,
      roster: new Roster({ selfMri: acct.record.mri ?? '' }),
      meeting,
      title,
      phase: 'connecting',
      muted: false,
      cameraOn: false,
      sharing: false,
      midInfo: [],
      tracks: [],
      levels: { remote: 0, self: 0 },
      dominant: [],
      heard: [],
      subscriptions: new Map(),
      videoControlSeq: new Map(),
      self: this.selfOf(acct, engine),
      renegotiating: Promise.resolve(),
      recordingNoticed: false,
      ringing: false,
      transcript: new LiveTranscript()
    }
  }

  async startCall(acct: AccountService, target: { mris?: string[]; conversationId?: string }, video: boolean): Promise<void> {
    if (this.call) {
      this.openCallWindow()
      return
    }
    const { engine, turn } = this.engineOf(acct)
    const chat = target.conversationId ? acct.chats.get(target.conversationId) : undefined
    // Besprechungschat: der Besprechung beitreten
    if (chat?.kind === 'meeting' || /^19:meeting_/.test(target.conversationId ?? '')) {
      const url = chat?.meeting?.joinUrl
      if (url) return this.joinMeeting(acct, url)
    }
    let mris = target.mris ?? []
    if (chat && chat.kind !== 'oneOnOne') mris = chat.members
    else if (chat) mris = chat.members.slice(0, 1)
    const oneOnOne = mris.length === 1
    const existing = oneOnOne ? [...acct.chats.values()].find((c) => c.kind === 'oneOnOne' && c.members[0] === mris[0]) : undefined
    const names = mris.map((m) => acct.people.get(m)?.displayName ?? chat?.memberNames?.[m] ?? '')
    const title = (chat && chat.kind !== 'oneOnOne' && chat.title) || names.filter(Boolean).join(', ') || t('Anruf')
    const call = this.newCall(acct, 'call', title, engine, false)
    call.conversationId = chat?.id ?? existing?.id
    call.cameraOn = video
    if (oneOnOne) call.remote = { id: mris[0], name: names[0] || t('Unbekannt') }
    this.call = call
    this.beginStats('call')
    log.info('call start', video ? 'video' : 'audio', oneOnOne ? '1:1' : `group ${mris.length}`)
    this.publish()
    this.openCallWindow()
    try {
      if (!mris.length) throw new Error('no-target')
      await this.prepareMedia(call, turn, { video, plan: true })
      if (this.call !== call) return
      // Freiton ab dem Wählen wie in Teams (CallState.Connecting), nicht erst nach dem Angebot
      call.ringing = true
      this.media.cmd({ op: 'ringback', on: true }).catch(() => undefined)
      const surl = await engine.waitUp()
      if (!surl) throw new Error('trouter-down')
      if (this.call !== call) return
      const offer = await this.ownOffer(call)
      const session = this.createSession(call, engine, 'outgoing')
      const groupChat = chat && chat.kind !== 'oneOnOne' ? { threadId: chat.id, messageId: null } : null
      await session.start({ offer, modalities: modalities({ video }), to: mris.map((id, i) => ({ id, displayName: names[i] || undefined })), groupChat, subject: groupChat ? chat?.title : undefined })
    } catch (e) {
      this.fail(call, e as Error)
    }
  }

  // Ist man gerade in dieser Besprechung (oder tritt bei)? Dann braucht es keine Mitteilung, dass sie beginnt.
  // Kalendertermine aus Graph oder Outlook haben keine Chat-ID, nur den Teilnahmelink.
  inMeeting(threadId: string | undefined, joinUrl?: string): boolean {
    const call = this.call
    const id = threadId ?? (joinUrl ? parseMeetingLink(joinUrl)?.threadId : undefined)
    return !!id && !!call && call.conversationId === id && call.phase !== 'ended' && call.phase !== 'idle'
  }

  joinMeeting(acct: AccountService, joinUrl: string): void {
    // Zoom- oder Webex-Links aus dem Kalender gehören in den Browser
    if (!isTeamsUrl(joinUrl)) {
      if (/^https:/.test(joinUrl)) void shell.openExternal(joinUrl)
      analytics.track('meeting_opened_in_browser', {}, { active: true })
      return
    }
    if (this.call) {
      this.openCallWindow()
      return
    }
    const link = parseMeetingLink(joinUrl)
    const { engine, turn } = this.engineOf(acct)
    const call = this.newCall(acct, 'meeting', t('Besprechung'), engine, true)
    call.link = link ?? undefined
    call.conversationId = link?.threadId
    const chat = link?.threadId ? acct.chats.get(link.threadId) : undefined
    if (chat?.title) call.title = chat.title
    call.phase = 'prejoin'
    this.call = call
    this.beginStats('meeting')
    this.publish()
    this.openCallWindow()
    if (!link) {
      this.fail(call, new Error('bad-link'))
      return
    }
    void this.prepareMedia(call, turn, { video: false, plan: true }).catch((e) => this.fail(call, e as Error))
  }

  // Beitreten aus der Vorschau
  private async join(call: Call): Promise<void> {
    if (call.phase !== 'prejoin' || !call.link) return
    const { engine } = this.engineOf(call.acct)
    call.phase = 'connecting'
    this.publish()
    try {
      await call.mediaReady
      const surl = await engine.waitUp()
      if (!surl) throw new Error('trouter-down')
      if (this.call !== call) return
      const offer = await this.ownOffer(call)
      const session = this.createSession(call, engine, 'meeting')
      const l = call.link
      await session.start({
        join: true,
        offer,
        modalities: modalities({ video: call.cameraOn }),
        muted: call.muted,
        groupChat: l.threadId ? { threadId: l.threadId, messageId: l.messageId ?? '0' } : null,
        meetingInfo: l.tenantId || l.organizerId ? { tenantId: l.tenantId, organizerId: l.organizerId, replyChainMessageId: l.messageId } : null,
        meetingData: l.meetingData ?? null
      })
    } catch (e) {
      this.fail(call, e as Error)
    }
  }

  // Medienfenster und Verbindung vorbereiten. plan: eigenes Angebot (Reihenfolge der m-Zeilen von Teams)
  private prepareMedia(call: Call, turn: TurnCredentials, o: { video: boolean; plan: boolean }): Promise<void> {
    call.mediaReady = (async () => {
      const iceServers = await turn.get()
      if (!iceServers.length) log.warn('call: kein TURN-Zugang, nur direkte Verbindungen')
      await this.media.open()
      const plan = o.plan ? offerPlan({ meeting: call.meeting, video: o.video ? 'sendrecv' : call.meeting ? 'recvonly' : 'inactive' }) : undefined
      await this.media.cmd({ op: 'setup', setup: this.mediaSetup(call, iceServers, o.video, plan) })
      call.cameraOn = o.video
      this.publish()
    })()
    return call.mediaReady
  }

  private mediaSetup(call: Call, iceServers: MediaSetup['iceServers'], camera: boolean, plan?: MediaSetup['plan']): MediaSetup {
    return { iceServers, plan, camera, muted: call.muted, devices: this.devices, preferred: this.preferred, noiseSuppression: this.noiseSuppression, volume: this.sound.volume, soundMuted: this.sound.muted }
  }

  private async ownOffer(call: Call): Promise<string> {
    await call.mediaReady
    const local = await this.media.cmd({ op: 'offer', meeting: call.meeting }, 30_000)
    call.localSdp = local.sdp
    return localToNgc(local.sdp, { type: 'offer', labels: local.labels as Record<string, MediaLabel>, meeting: call.meeting, dtlsRole: call.dtlsRole })
  }

  private toNgcAnswer(call: Call, local: LocalDescription): string {
    call.localSdp = local.sdp
    return localToNgc(local.sdp, { type: 'answer', labels: local.labels as Record<string, MediaLabel>, meeting: call.meeting })
  }

  private createSession(call: Call, engine: CallingEngine, kind: 'outgoing' | 'meeting'): CallSession {
    const session = engine.createSession(kind, {
      self: call.self,
      applyAnswer: (sdp, provisional) => this.applyAnswer(call, sdp, provisional),
      answerOffer: (sdp, o) => this.answerOffer(call, sdp, o),
      onEvent: (e) => this.onSessionEvent(call, e)
    })
    call.session = session
    return session
  }

  private async applyAnswer(call: Call, sdp: string, provisional: boolean): Promise<void> {
    const local = ngcToLocal(sdp, { type: 'answer', meeting: call.meeting || !!call.session?.multiParty, localSdp: call.localSdp })
    call.midInfo = local.media
    await this.media.cmd({ op: 'applyAnswer', sdp: local.sdp, provisional })
    if (!provisional) call.dtlsRole = dtlsRoleAfter('local', call.localSdp, local.sdp)
    this.updateMediaMapping(call)
  }

  // Neues Angebot der Gegenseite (Kamera der Gegenseite, Wechsel auf den Medienserver, Einlass aus dem Wartebereich)
  private async answerOffer(call: Call, sdp: string, o: { fresh: boolean; escalation: boolean }): Promise<string | null> {
    if (o?.fresh) return this.answerStaged(call, sdp, o.escalation)
    // Während des Umzugs gelten Folgeangebote der neuen Verbindung (Teams: getCurrentSession() ist dann die
    // reconnectSession). Der Medienserver schickt kurz nach dem ersten Angebot oft noch eins.
    const staged = call.staged
    if (!staged && call.session?.multiParty) call.meeting = true
    try {
      return await this.answerOn(call, sdp, !!staged)
    } catch (e) {
      // Chromium nimmt ein Folgeangebot nur mit den m-Zeilen in der bisherigen Reihenfolge
      if (!/order of m-lines/i.test((e as Error).message)) throw e
      log.info(`call: Angebot passt nicht zur ${staged ? 'neuen ' : ''}Verbindung, neue Verbindung`)
      return this.answerStaged(call, sdp, staged?.escalation ?? false)
    }
  }

  // Ganz neues Angebot auf einer zweiten Verbindung beantworten (StagedConnection). Sie entsteht wie bei einem
  // eingehenden Anruf aus dem Angebot, mit Kamera und Stummschaltung wie bisher.
  private async answerStaged(call: Call, sdp: string, escalation: boolean): Promise<string> {
    this.discardStaged(call)
    const { localSdp, dtlsRole, midInfo, meeting, mcpSourceSent, subscriptions } = call
    let settle = (): void => undefined
    const settled = new Promise<void>((r) => (settle = r))
    const staged: StagedConnection = {
      escalation,
      camera: call.cameraOn,
      connected: false,
      prev: { localSdp, dtlsRole, midInfo, meeting, mcpSourceSent, subscriptions },
      timer: setTimeout(() => this.stagedTimeout(call), STAGE_MS),
      settled,
      settle
    }
    call.staged = staged
    call.localSdp = undefined
    call.dtlsRole = undefined
    call.mcpSourceSent = undefined
    call.subscriptions = new Map()
    // Der Medienserver der neuen Verbindung zählt seine Videovorgaben neu
    call.videoControlSeq = new Map()
    // Teams führt die neue Verbindung beim Wechsel zum Gruppenanruf als Konferenz (isReconnectConference)
    if (escalation || call.session?.multiParty) call.meeting = true
    try {
      const iceServers = await this.engineOf(call.acct).turn.get()
      await this.media.cmd({ op: 'stage', setup: this.mediaSetup(call, iceServers, staged.camera) })
      return await this.answerOn(call, sdp, true)
    } catch (e) {
      if (call.staged === staged) this.discardStaged(call)
      throw e
    }
  }

  // Die zweite Verbindung wird zur Anrufverbindung. Eine Bildschirmfreigabe der bisherigen endet dabei.
  private commitStaged(call: Call): void {
    const s = call.staged
    if (!s) return
    this.endStaged(call, s)
    log.info('call: neue Verbindung übernommen')
    call.recorderMoving = true
    call.sharing = false
    this.media.cmd({ op: 'commit' }).catch(() => undefined)
    this.sendSourceId(call)
    this.updateMediaMapping(call)
    this.publish()
    if (call.cameraOn !== s.camera) void this.setCamera(call, call.cameraOn)
  }

  // Der Anruf bleibt auf der bisherigen Verbindung
  private discardStaged(call: Call): void {
    const s = call.staged
    if (!s) return
    this.endStaged(call, s)
    Object.assign(call, s.prev)
    this.media.cmd({ op: 'discard' }).catch(() => undefined)
    this.updateMediaMapping(call)
  }

  private endStaged(call: Call, s: StagedConnection): void {
    clearTimeout(s.timer)
    call.staged = undefined
    s.settle()
  }

  // Kein Ergebnis vom Dienst: Steht die neue Verbindung, übernimmt sie, sonst bleibt die bisherige
  private stagedTimeout(call: Call): void {
    const s = call.staged
    if (!s || this.call !== call) return
    log.info(`call: Umzug ohne Ergebnis, ${s.connected ? 'neue Verbindung übernommen' : 'bisherige Verbindung bleibt'}`)
    if (s.connected) this.commitStaged(call)
    else this.discardStaged(call)
  }

  private async answerOn(call: Call, sdp: string, staged = false): Promise<string> {
    const remote = ngcToLocal(sdp, { type: 'offer', meeting: call.meeting, localSdp: call.localSdp })
    call.midInfo = remote.media
    const local = await this.media.cmd({ op: 'answer', sdp: remote.sdp, media: remote.media, meeting: call.meeting, staged }, 30_000)
    call.dtlsRole = dtlsRoleAfter('remote', local.sdp, remote.sdp)
    this.updateMediaMapping(call)
    return this.toNgcAnswer(call, local)
  }

  // Eigenes neues Angebot (Kamera, Freigabe), eins nach dem anderen
  private renegotiate(call: Call): Promise<void> {
    const run = async () => {
      // Teams hält eigene Angebote zurück, solange der Anruf umzieht
      if (call.staged) await call.staged.settled
      const s = call.session
      if (!s || !s.connected || this.call !== call) return
      try {
        const offer = await this.ownOffer(call)
        const answer = await s.renegotiate(offer, modalities({ video: call.cameraOn, sharing: call.sharing }))
        await this.applyAnswer(call, answer, false)
      } catch (e) {
        log.warn('call renegotiation failed', (e as Error).message)
        await this.media.cmd({ op: 'rollback' }).catch(() => undefined)
      }
    }
    call.renegotiating = call.renegotiating.then(run, run)
    return call.renegotiating
  }

  // ---------- Eingehend ----------

  private onIncoming(acct: AccountService, inv: IncomingInvite): void {
    const { engine } = this.engineOf(acct)
    const self = this.selfOf(acct, engine, inv.ownParticipantId)
    let ring: Ring | undefined
    const early: SessionEvent[] = []
    const session = engine.createSession('incoming', {
      self,
      applyAnswer: async () => undefined,
      answerOffer: async (sdp, o) => (this.call?.session === session ? this.answerOffer(this.call, sdp, o) : null),
      onEvent: (e) => {
        if (this.call?.session === session) this.onSessionEvent(this.call, e)
        else if (e.type === 'conversation' || e.type === 'roster') early.push(e)
        else if (e.type === 'ended' && ring) this.ringEnded(ring, e.reason)
      }
    })
    session.setInvite(inv)
    const caller = inv.callerName || acct.people.get(inv.callerId)?.displayName || t('Unbekannt')
    const chat = inv.groupChat ? acct.chats.get(inv.groupChat.threadId) : undefined
    const info: IncomingCall = {
      accountId: acct.id,
      id: session.sessionId,
      callerName: caller,
      callerMri: inv.callerId || undefined,
      isVideo: inv.video,
      detail: inv.meeting ? t('Besprechung') : inv.multiParty ? chat?.title || t('Gruppenanruf') : undefined
    }
    ring = { acct, session, invite: inv, info, attached: session.attach(), early }
    ring.attached.catch((e) => {
      log.warn('incoming attach failed', (e as Error).message)
      this.ringEnded(ring!, 'failed')
    })
    this.rings.set(session.sessionId, ring)
    if (!inv.callerName && inv.callerId && !acct.people.has(inv.callerId)) {
      void acct
        .getPeople([inv.callerId])
        .then((p) => {
          if (p[0]?.displayName && this.incoming?.id === info.id) {
            info.callerName = p[0].displayName
            this.showIncoming(info)
          }
        })
        .catch(() => undefined)
    }
    analytics.track('incoming_call_received', { video: inv.video })
    this.onRing?.({ accountId: acct.id, callId: inv.callId, callerName: caller, callerMri: info.callerMri, video: inv.video, detail: info.detail })
    this.showIncoming(info)
  }

  private showIncoming(info: IncomingCall): void {
    this.incoming = { ...info }
    if (!this.incomingWindow || this.incomingWindow.isDestroyed()) {
      const win = createIncomingWindow()
      this.incomingWindow = win
      win.on('closed', () => {
        if (this.incomingWindow === win) this.incomingWindow = null
      })
      win.webContents.once('did-finish-load', () => {
        if (!win.isDestroyed()) win.webContents.send('event', 'incoming-call', this.incoming)
      })
    } else {
      this.incomingWindow.showInactive()
    }
    this.broadcast('incoming-call', this.incoming)
  }

  private ringEnded(ring: Ring, reason: EndReason): void {
    if (!this.rings.delete(ring.session.sessionId)) return
    if (reason !== 'declined' && reason !== 'local') analytics.track('incoming_call_missed', { video: ring.invite.video, answered_elsewhere: reason === 'answered-elsewhere' })
    if (this.incoming?.id === ring.session.sessionId) {
      // Klingelt noch ein anderer Anruf, den zeigen
      const next = [...this.rings.values()].pop()
      if (next) this.showIncoming(next.info)
      else {
        this.incoming = null
        this.broadcast('incoming-call', null)
        if (this.incomingWindow && !this.incomingWindow.isDestroyed()) this.incomingWindow.close()
      }
    }
  }

  async answer(info: IncomingCall, mode: 'video' | 'audio' | 'decline'): Promise<void> {
    const ring = this.rings.get(info.id)
    if (!ring) return
    if (mode === 'decline') {
      this.ringEnded(ring, 'declined')
      await ring.session.decline()
      return
    }
    this.rings.delete(info.id)
    if (this.incoming?.id === info.id) {
      this.incoming = null
      this.broadcast('incoming-call', null)
    }
    // Läuft schon ein Anruf: auflegen, wie Teams beim Annehmen eines zweiten
    if (this.call) await this.hangup(this.call)
    const { engine, turn } = this.engineOf(ring.acct)
    const call = this.newCall(ring.acct, 'incoming', ring.info.callerName, engine, ring.invite.multiParty || ring.invite.meeting)
    call.self = ring.session.self
    call.session = ring.session
    call.cameraOn = mode === 'video'
    call.conversationId = ring.invite.groupChat?.threadId ?? [...ring.acct.chats.values()].find((c) => c.kind === 'oneOnOne' && c.members[0] === ring.invite.callerId)?.id
    if (!ring.invite.multiParty) call.remote = { id: ring.invite.callerId, name: ring.info.callerName }
    else if (ring.info.detail) call.title = ring.info.detail
    this.call = call
    for (const e of ring.early.splice(0)) this.onSessionEvent(call, e)
    this.beginStats('incoming')
    this.publish()
    this.openCallWindow()
    try {
      const offerNgc = await ring.attached
      if (!offerNgc) throw new Error('no-offer')
      // Verlangt der Anruf die Zustimmung zur Aufzeichnung (Teilnehmerliste aus attach), bleibt die Kamera aus
      const video = mode === 'video' && !call.roster.consentMissing()
      await this.prepareMedia(call, turn, { video, plan: false })
      if (this.call !== call || ring.session.ended) return
      const remote = ngcToLocal(offerNgc, { type: 'offer', meeting: call.meeting })
      call.midInfo = remote.media
      const local = await this.media.cmd({ op: 'answer', sdp: remote.sdp, media: remote.media, meeting: call.meeting }, 30_000)
      call.dtlsRole = dtlsRoleAfter('remote', local.sdp, remote.sdp)
      this.updateMediaMapping(call)
      await ring.session.accept(this.toNgcAnswer(call, local), modalities({ video }))
    } catch (e) {
      this.fail(call, e as Error)
    }
  }

  // ---------- Ereignisse der Sitzung ----------

  private onSessionEvent(call: Call, e: SessionEvent): void {
    if (this.call !== call) return
    switch (e.type) {
      case 'phase':
        if (e.phase === 'ringing') call.phase = 'connecting'
        if (e.phase === 'connected' || e.phase === 'lobby') {
          call.phase = e.phase === 'lobby' ? 'lobby' : 'in-call'
          if (e.phase === 'connected') call.startedAt ??= Date.now()
          if (!this.awaitingCallee(call)) this.stopRingback(call)
          else call.ringCap ??= setTimeout(() => this.stopRingback(call), GROUP_RING_MS)
          if (call.muted) call.session?.setMuted(true)
        }
        this.publish()
        return
      case 'conversation':
        call.roster.setSelf({ participantId: call.self.participantId, endpointId: call.self.endpointId })
        if (call.roster.applyConversationUpdate(e.json)) this.rosterChanged(call)
        // Neue Adressen (etwa admit) ändern, was das Anruffenster anbietet
        else this.publish()
        if (call.session?.multiParty && !call.meeting) call.meeting = true
        return
      case 'roster':
        if (call.roster.applyDelta(e.json)) this.rosterChanged(call)
        return
      case 'operation':
        if (e.kind === 'controlVideoStreaming') return this.onVideoControl(call, e.json)
        if (/Failure$/.test(e.kind)) {
          log.info('call operation failed', e.kind)
          if (e.kind !== 'addParticipantFailure') return
          // Eingeladen haben wir den Aufnahme-Bot, solange er fehlt und die Transkription startet
          if (call.transcribe?.action === 'start' && !call.roster.transcriptBot()) this.transcribeEnded(call, call.transcribe, 'invite')
          else this.broadcast('call-notice', t(ADD_FAILED.unknown))
        }
        return
      case 'retarget':
        // Teams: onReTargetCompletedSuccess übernimmt die neue Verbindung, sonst zurück zur bisherigen
        if (e.ok) this.commitStaged(call)
        else this.discardStaged(call)
        return
      case 'ended':
        this.ended(call, e.reason, e.end)
        return
      default:
        return
    }
  }

  // Gruppenanruf: Der Dienst nimmt sofort an, Teams lässt den Freiton aber laufen, bis die erste
  // angerufene Person beitritt, höchstens eine Minute (callRingingService, isGroupCallConnecting)
  private awaitingCallee(call: Call): boolean {
    if (call.origin !== 'call' || call.remote || call.phase !== 'in-call') return false
    if (Date.now() - (call.startedAt ?? 0) >= GROUP_RING_MS) return false
    return !call.roster.participants().some((p) => p.endpoints.some((e) => e.inCall))
  }

  private stopRingback(call: Call): void {
    clearTimeout(call.ringCap)
    if (!call.ringing) return
    call.ringing = false
    this.media.cmd({ op: 'ringback', on: false }).catch(() => undefined)
  }

  private rosterChanged(call: Call): void {
    // Nur im Anruf: Die erste Teilnehmerliste kommt schon mit der Antwort auf den Start
    if (call.ringing && call.phase === 'in-call' && !this.awaitingCallee(call)) this.stopRingback(call)
    // Die Besprechung verlangt die Zustimmung zur Aufzeichnung: Bis sie da ist, schaltet der Dienst stumm, und Plenum
    // lässt Mikrofon und Kamera aus (Teams: _stopAVOutput)
    if (call.roster.consentMissing()) {
      if (!call.muted) void this.setMuted(call, true)
      if (call.cameraOn) void this.setCamera(call, false)
    }
    const self = call.roster.self()
    if (self) {
      // Eingelassen: aus dem Wartebereich in den Anruf
      if (call.phase === 'lobby' && self.inCall && !self.inLobby) {
        call.phase = 'in-call'
        call.startedAt ??= Date.now()
      } else if (call.phase === 'in-call' && self.inLobby) call.phase = 'lobby'
      // Vom Organisator stummgeschaltet
      if (self.serverMuted && !call.muted) {
        call.muted = true
        this.media.cmd({ op: 'mute', muted: true }).catch(() => undefined)
        this.broadcast('call-notice', t('Jemand hat dich stummgeschaltet.'))
      }
    }
    const waiting = call.roster.lobby().length
    if (waiting !== (call.lobbyLogged ?? 0)) {
      call.lobbyLogged = waiting
      log.info(`call: ${waiting} im Wartebereich, einlassen ${call.session?.hasLink('admit') ? 'möglich' : 'ohne Adresse'}`)
    }
    const rec = call.roster.recording()
    if ((rec.recording || rec.transcribing || rec.compliance) && !call.recordingNoticed) {
      call.recordingNoticed = true
      this.broadcast('call-notice', rec.recording || rec.compliance ? t('Dieser Anruf wird aufgezeichnet.') : t('Dieser Anruf wird transkribiert.'))
    }
    const tr = call.transcribe
    if (tr) {
      const bot = call.roster.transcriptBot()
      const active = bot?.state === 'Active'
      if (tr.action === 'start' ? active : !active) this.transcribeEnded(call, tr)
      else if (bot) void this.sendBotCommand(call, tr)
    }
    this.sendSourceId(call)
    this.updateMediaMapping(call)
  }

  // Vorgabe des Medienservers für das eigene Video: Schlüsselbild für neue Zuschauer, Auflösung, Bildrate, Bitrate.
  // Ältere Folgenummern einer Quelle verwirft Teams; die Quelle sagt, ob Kamera oder Freigabe gemeint ist.
  private onVideoControl(call: Call, json: unknown): void {
    const c = parseVideoControl(json)
    if (!c) return log.info('call: Videovorgabe ohne Inhalt')
    const key = c.sourceId ?? -1
    const last = call.videoControlSeq.get(key)
    if (c.sequence !== undefined && last !== undefined && c.sequence < last) return
    if (c.sequence !== undefined) call.videoControlSeq.set(key, c.sequence)
    const me = call.roster.participant(call.self.id)
    const own = me?.endpoints.find((e) => e.endpointId === call.self.endpointId || e.participantId === call.self.participantId)
    const type = own?.mediaStreams.find((s) => s.sourceId === c.sourceId)?.type
    const target = type === 'applicationsharing-video' ? 'share' : 'camera'
    log.info(`call: Videovorgabe ${target} max-fs ${c.maxFs ?? '-'} fps ${c.maxFps ?? '-'} br ${c.maxBitrate ?? '-'}${c.keyFrame ? ', Schlüsselbild' : ''}`)
    const { keyFrame, maxFs, maxFps, maxBitrate } = c
    this.media.cmd({ op: 'videoControl', target, limits: { keyFrame, maxFs, maxFps, maxBitrate } }).catch(() => undefined)
  }

  // Eigene Datenstrom-Quelle (MSI) für den Datenkanal
  private sendSourceId(call: Call): void {
    const me = call.roster.participant(call.self.id)
    const own = me?.endpoints.find((e) => e.endpointId === call.self.endpointId || e.participantId === call.self.participantId)
    const data = own?.mediaStreams.find((s) => s.type === 'data')
    if (data && data.sourceId !== call.mcpSourceSent) {
      call.mcpSourceSent = data.sourceId
      this.media.cmd({ op: 'sourceId', id: data.sourceId }).catch(() => undefined)
    }
  }

  // Wer auf welcher Empfangs-m-Zeile zu sehen ist (Namen der Streams) und in Besprechungen die Quellanfragen
  private updateMediaMapping(call: Call): void {
    if (this.call !== call) return
    const labels: Record<string, StreamLabel> = {}
    const videoMids = call.midInfo.filter((m) => m.kind === 'video' && !m.disabled)
    const multi = call.meeting || !!call.session?.multiParty
    // Namen der Streams sind deutsch, das Anruffenster übersetzt sie (layout.ts tileLabel)
    if (!multi) {
      const name = call.roster.participants()[0]?.displayName || call.remote?.name || 'Teilnehmer'
      for (const m of videoMids) labels[remoteStreamId(m.mid)] = m.label === 'applicationsharing-video' ? { label: `${name} (Bildschirm)`, kind: 'screen' } : { label: name, kind: 'camera', speaking: isSpeaking(call.levels.remote) }
    } else {
      const people = call.roster.participants().filter((p) => !p.inLobby)
      const speakerRank = (msiList: number[]) => {
        const i = call.dominant.findIndex((d) => msiList.includes(d))
        return i < 0 ? 1000 : i
      }
      // Kameras nach letztem Sprechen, Freigabe auf die Freigabe-m-Zeile
      const cams = people.filter((p) => p.hasVideo && p.videoSourceIds.length).sort((a, b) => speakerRank(a.audioSourceIds) - speakerRank(b.audioSourceIds))
      const recvVideo = videoMids.filter((m) => m.label === 'main-video' && /send/.test(m.direction))
      const shareMid = videoMids.find((m) => m.label === 'applicationsharing-video' && /send/.test(m.direction))
      const sharer = people.find((p) => p.sharing && p.sharingSourceIds.length)
      const want = new Map<string, { sourceId: number; sharing: boolean; name: string; external?: boolean; speaking: boolean }>()
      const myTenant = call.acct.record.tenantId?.toLowerCase()
      const ext = (tid?: string) => !!tid && !!myTenant && tid.toLowerCase() !== myTenant
      const slots = assignVideoSlots(
        recvVideo.map((m) => m.mid),
        call.subscriptions,
        cams,
        (p) => p.videoSourceIds[0]
      )
      for (const [mid, p] of slots) want.set(mid, { sourceId: p.videoSourceIds[0], sharing: false, name: p.displayName || 'Teilnehmer', external: ext(p.tenantId), speaking: speakerRank(p.audioSourceIds) === 0 })
      if (shareMid && sharer) want.set(shareMid.mid, { sourceId: sharer.sharingSourceIds[0], sharing: true, name: `${sharer.displayName || 'Teilnehmer'} (Bildschirm)`, external: ext(sharer.tenantId), speaking: false })
      const subs: VideoSubscription[] = []
      for (const m of [...recvVideo, ...(shareMid ? [shareMid] : [])]) {
        const w = want.get(m.mid)
        const prev = call.subscriptions.get(m.mid)
        const streamMsid = m.sourceStreamId !== undefined ? Number(m.sourceStreamId) : call.midInfo.indexOf(m) + 10
        if (w && prev !== w.sourceId) {
          subs.push({ sourceId: w.sourceId, streamMsid, sharing: w.sharing })
          call.subscriptions.set(m.mid, w.sourceId)
        } else if (!w && prev !== undefined && prev !== -1) {
          subs.push({ sourceId: -1, streamMsid })
          call.subscriptions.set(m.mid, -1)
        }
        if (w) labels[remoteStreamId(m.mid)] = { label: w.name, kind: w.sharing ? 'screen' : 'camera', external: w.external, speaking: w.speaking }
      }
      if (subs.length) this.media.cmd({ op: 'requestVideo', subs }).catch(() => undefined)
    }
    this.media.cmd({ op: 'labels', labels }).catch(() => undefined)
    this.publish()
  }

  // ---------- Ereignisse des Medienfensters ----------

  private onMediaEvent(e: MediaEvent): void {
    const call = this.call
    switch (e.ev) {
      case 'log':
        log.info(`[media] ${e.text.slice(0, 300)}`)
        return
      case 'connection':
        if (!call) return
        log.info('call media', e.state)
        clearTimeout(call.connectionLost)
        if (e.state === 'failed' || e.state === 'disconnected') {
          // Kurz warten: Chromium findet oft selbst einen neuen Weg
          call.connectionLost = setTimeout(() => {
            if (this.call !== call) return
            this.broadcast('call-notice', t('Die Verbindung ist abgebrochen.'))
            void this.hangup(call)
          }, e.state === 'failed' ? 5000 : 20_000)
        }
        return
      case 'stagedConnection': {
        const s = call?.staged
        if (!call || !s) return
        log.info('call media (neue Verbindung)', e.state)
        if (e.state === 'connected') {
          s.connected = true
          if (!s.escalation) this.commitStaged(call)
        } else if (e.state === 'failed' && !s.escalation) this.discardStaged(call)
        return
      }
      case 'tracks':
        if (!call) return
        call.tracks = e.tracks
        this.publish()
        return
      case 'levels':
        if (!call) return
        call.levels = { remote: e.remote, self: e.self }
        if (!call.meeting) this.updateMediaMapping(call)
        else this.publish()
        return
      case 'dominantSpeakers':
        if (!call) return
        call.dominant = e.history
        this.updateMediaMapping(call)
        // Sprecher der zweiten Verbindung gelten für die Mitschrift erst, wenn der Medienprozess sie
        // übernimmt und aufnimmt (notesSpeakers)
        if (e.staged) return
        call.heard = e.history
        this.noteSpeaker(call)
        return
      case 'notesSpeakers':
        if (!call) return
        call.recorderMoving = false
        call.heard = e.history
        this.noteSpeaker(call)
        return
      case 'shareEnded':
        if (call?.sharing) void this.setShare(call, false)
        return
      case 'botData':
        if (call) this.onBotData(call, e.data)
        return
      default:
        return
    }
  }

  private onStreams(streams: MediaStreamInfo[]): void {
    this.streams = streams
    this.broadcast('bridge', { type: 'streams', streams })
  }

  private onMediaBridge(m: BridgeMessage): void {
    if (!('receiverId' in m)) return
    const wc = webContents.fromId(m.receiverId)
    if (wc && !wc.isDestroyed()) wc.send('event', 'bridge', m)
  }

  private onReceiverMessage(receiverId: number, m: BridgeMessage): void {
    if (m.type === 'unsubscribe') this.waitingReceivers.delete(receiverId)
    if (!this.media.wcId) {
      // Noch kein Medienfenster: merken und neu abonnieren lassen, sobald es bereit ist
      if (m.type === 'subscribe') {
        this.waitingReceivers.add(receiverId)
        webContents.fromId(receiverId)?.send('event', 'bridge', { type: 'streams', streams: [] })
      }
      return
    }
    this.media.send('bridge-in', { ...m, receiverId })
  }

  private onMediaReady(): void {
    for (const id of this.waitingReceivers) {
      const wc = webContents.fromId(id)
      if (wc && !wc.isDestroyed()) wc.send('event', 'bridge', { type: 'failed', receiverId: id })
    }
    this.waitingReceivers.clear()
  }

  // ---------- Zustand für die Oberfläche ----------

  private participants(call: Call): CallParticipant[] {
    const me: CallParticipant = {
      id: call.self.id || 'me',
      name: call.self.displayName || t('Du'),
      isMe: true,
      muted: call.muted,
      handRaised: !!call.roster.self()?.handRaised,
      hasVideo: call.cameraOn,
      streamId: call.cameraOn ? SELF_STREAM : undefined,
      speaking: isSpeaking(call.levels.self)
    }
    const streamOf = (sourceId: number | undefined) => {
      if (sourceId === undefined) return undefined
      for (const [mid, sid] of call.subscriptions) if (sid === sourceId) return remoteStreamId(mid)
      return undefined
    }
    const people = call.roster.participants().filter((p) => !p.inLobby)
    const myTenant = call.acct.record.tenantId?.toLowerCase()
    if (!call.meeting && !call.session?.multiParty) {
      const p = people[0]
      const name = p?.displayName || call.remote?.name || t('Teilnehmer')
      const videoMid = call.midInfo.find((m) => m.label === 'main-video')?.mid
      const receiving = !!videoMid && call.tracks.some((tr) => tr.mid === videoMid && tr.receiving)
      const remote: CallParticipant = {
        id: p?.id || call.remote?.id || 'remote',
        name,
        muted: p?.muted,
        speaking: isSpeaking(call.levels.remote),
        hasVideo: receiving,
        streamId: receiving && videoMid ? remoteStreamId(videoMid) : undefined,
        external: !!p?.tenantId && !!myTenant && p.tenantId.toLowerCase() !== myTenant
      }
      return call.phase === 'in-call' || p ? [me, remote] : [me]
    }
    const top = meetingSpeaker(call.dominant, call.levels.remote)
    return [
      me,
      ...people.map((p) => ({
        id: p.id,
        name: p.displayName || t('Teilnehmer'),
        muted: p.muted || p.serverMuted,
        handRaised: p.handRaised,
        hasVideo: p.hasVideo,
        sharing: p.sharing,
        speaking: top !== undefined && p.audioSourceIds.includes(top),
        streamId: streamOf(p.videoSourceIds[0]),
        external: !!p.tenantId && !!myTenant && p.tenantId.toLowerCase() !== myTenant
      }))
    ]
  }

  private publish(): void {
    const call = this.call
    if (!call) {
      this.state = null
      this.broadcast('call-state', null)
      return
    }
    this.autoNotes(call)
    const s = call.session
    const connected = call.phase === 'in-call'
    const ringing = s?.phase === 'ringing'
    const title =
      call.phase === 'connecting' && !call.error
        ? call.origin === 'meeting'
          ? t('Besprechung wird geöffnet …')
          : ringing
            ? t('Klingelt bei {name} …', { name: call.title })
            : call.origin === 'incoming'
              ? t('Verbindung wird hergestellt …')
              : t('Anruf wird gestartet …')
        : call.title
    const rec = call.roster.recording()
    const bot = call.roster.transcriptBot()
    const lobby = call.roster.lobby()
    const notes = !!this.notes?.enabled()
    const participants = this.participants(call)
    if (call.notes?.on) {
      // Aus 1:1 wird eine Gruppe: Ab jetzt zählt der dominante Sprecher, nicht mehr das Gegenüber
      this.noteSpeaker(call)
      const unnamed = t('Teilnehmer')
      this.notes?.store.participants(call.notes.id, participants.filter((p) => !p.isMe && p.name !== unnamed).map((p) => p.name))
    }
    const state: CallState = {
      accountId: call.acct.id,
      phase: call.phase,
      title,
      startedAt: call.startedAt,
      muted: call.muted,
      cameraOn: call.cameraOn,
      sharing: call.sharing,
      handRaised: !!call.roster.self()?.handRaised,
      soundMuted: this.sound.muted,
      volume: this.sound.volume,
      participants,
      available: {
        toggleMute: true,
        toggleCamera: true,
        hangup: true,
        share: connected,
        stopShare: call.sharing,
        raiseHand: connected && !!s?.hasLink('publishState'),
        react: connected && !!s?.hasLink('sendMessage'),
        join: call.phase === 'prejoin',
        admit: connected && !!s?.hasLink('admit'),
        muteParticipant: connected && !!s?.hasLink('mute'),
        startTranscript: !rec.transcribing && !call.transcribe && this.mayTranscribe(call) && call.roster.transcriptionAllowed() && (!!bot || !!s?.canAddParticipants()),
        stopTranscript: rec.transcribing && !call.transcribe && this.mayTranscribe(call) && !!bot,
        startNotes: notes && connected && !call.notes?.on,
        stopNotes: notes && !!call.notes?.on,
        notesLanguage: notes && !!call.notes
      },
      conversationId: call.conversationId,
      error: call.error,
      endText: call.endText,
      lobby: lobby.map((p) => ({ id: p.id, name: p.displayName || t('Teilnehmer') })),
      recording: rec.recording || rec.compliance,
      transcribing: rec.transcribing,
      transcriptPending: call.transcribe?.action,
      notes: notes ? !!call.notes?.on : undefined,
      ...this.notesLanguage(call, notes),
      consent: call.roster.consentMissing()
    }
    this.state = state
    this.updateStats(state)
    this.broadcast('call-state', state)
  }

  // ---------- Befehle aus dem Anruffenster ----------

  action(action: CallAction, arg?: string): void {
    const call = this.call
    if (!call) return
    switch (action) {
      case 'hangup':
      case 'cancelJoin':
        void this.hangup(call)
        return
      case 'join':
        void this.join(call)
        return
      case 'toggleMute':
        void this.setMuted(call, !call.muted)
        return
      case 'toggleCamera':
        void this.setCamera(call, !call.cameraOn)
        return
      case 'share':
        void this.setShare(call, true)
        return
      case 'stopShare':
        void this.setShare(call, false)
        return
      case 'raiseHand':
        void this.toggleHand(call)
        return
      case 'react':
        void this.react(call, arg ?? '')
        return
      case 'admit':
        void this.admit(call, arg)
        return
      case 'muteParticipant':
        void this.muteOther(call, arg)
        return
      case 'startTranscript':
        void this.transcribe(call, 'start')
        return
      case 'stopTranscript':
        void this.transcribe(call, 'stop')
        return
      case 'consent':
        void this.answerConsent(call, arg === 'yes')
        return
      case 'startNotes':
      case 'stopNotes':
        if (this.setNotes(call, action === 'startNotes', 'manual')) this.publish()
        return
      case 'notesLanguage':
        if (!call.notes || !arg) return
        this.notes?.store.setLanguage(call.notes.id, arg)
        analytics.track('call_notes_language_changed', { language: arg })
        this.publish()
        return
      default:
        return
    }
  }

  // ---------- Mitschrift auf dem Mac ----------

  private noteKind(call: Call): CallNoteInfo['kind'] {
    if (call.origin === 'meeting') return 'meeting'
    return call.meeting || call.session?.multiParty ? 'group' : 'call'
  }

  private noteMeta(call: Call): NoteMeta {
    const kind = this.noteKind(call)
    return {
      accountId: call.acct.id,
      kind,
      title: call.title,
      direction: call.origin === 'incoming' ? 'incoming' : call.origin === 'call' ? 'outgoing' : undefined,
      peerMri: kind === 'call' ? call.remote?.id : undefined,
      conversationId: call.conversationId,
      start: call.startedAt ?? Date.now(),
      me: call.self.displayName || t('Ich##Mitschrift'),
      others: t('Andere##Mitschrift')
    }
  }

  // Mitschrift starten oder anhalten. Gibt zurück, ob sich etwas geändert hat (dann publish()).
  private setNotes(call: Call, on: boolean, trigger: 'auto' | 'manual'): boolean {
    const host = this.notes
    if (!host) return false
    if (on) {
      if (call.notes?.on || call.phase !== 'in-call' || !host.enabled()) return false
      if (call.notes) host.store.resume(call.notes.id)
      else {
        const meta = this.noteMeta(call)
        call.notes = { id: host.store.start(meta), on: true }
        // 1:1: Die Gegenseite ist das Gegenüber, bis der Anruf zur Gruppe wird und die dominanten Sprecher übernehmen
        if (meta.kind === 'call' && call.remote) host.store.speaker(call.notes.id, call.remote.name, meta.start)
      }
      call.notes.on = true
      analytics.track('call_notes_started', { trigger, kind: this.noteKind(call) }, { active: trigger === 'manual' })
      this.noteSpeaker(call)
    } else {
      if (!call.notes?.on) return false
      call.notes.on = false
      call.notesStopped = true
      host.store.pause(call.notes.id)
    }
    this.media.cmd({ op: 'notes', on }).catch((e: Error) => log.warn('call notes', e.message))
    return true
  }

  // Sprache der Mitschrift und Auswahl fürs Menü im Anruf, sobald es eine Mitschrift gibt
  private notesLanguage(call: Call, enabled: boolean): Pick<CallState, 'notesLanguage' | 'notesLanguages'> {
    const language = enabled && call.notes ? this.notes?.store.languageOf(call.notes.id) : undefined
    if (!language) return {}
    const languages = this.notes?.languages() ?? []
    return { notesLanguage: language, notesLanguages: language === 'auto' || languages.includes(language) ? languages : [...languages, language] }
  }

  // „Jeden Anruf mitschreiben“: sobald man im Anruf ist (nicht im Wartebereich)
  private autoNotes(call: Call): void {
    if (call.notes || call.notesStopped || call.phase !== 'in-call' || this.notes?.mode() !== 'always') return
    this.setNotes(call, true, 'auto')
  }

  // Wer in Besprechungen und Gruppenanrufen gerade spricht, für die Namen im Transkript
  private noteSpeaker(call: Call): void {
    // Während aus 1:1 eine Gruppe wird, nimmt die Aufnahme noch die bisherige Verbindung auf, auch kurz
    // nach commitStaged(), bis der Medienprozess sie umhängt (notesSpeakers). discardStaged() stellt
    // den 1:1-Anruf wieder her.
    if (!call.notes?.on || call.staged?.escalation || call.recorderMoving || this.noteKind(call) === 'call') return
    const top = call.heard[0]
    const p = top === undefined ? undefined : call.roster.participants().find((x) => x.audioSourceIds.includes(top))
    this.notes?.store.speaker(call.notes.id, p ? p.displayName || t('Teilnehmer') : undefined, Date.now())
  }

  // Experiment an- oder ausgeschaltet: Ausgeschaltet endet eine laufende Mitschrift sofort
  notesSettingChanged(): void {
    const call = this.call
    if (!call) return
    if (call.notes?.on && !this.notes?.enabled()) this.setNotes(call, false, 'manual')
    this.publish()
  }

  private onNotesAudio(m: Extract<MediaHostMessage, { type: 'notes' }>): void {
    const n = this.call?.notes
    if (!n?.on || !this.notes?.enabled() || !ArrayBuffer.isView(m.me) || !ArrayBuffer.isView(m.others)) return
    const bytes = (v: ArrayBufferView) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
    this.notes?.store.audio(n.id, bytes(m.me), bytes(m.others), typeof m.at === 'number' ? m.at : Date.now())
  }

  // Anruf zu Ende: Aufnahme schließen, danach schreibt der Mac mit
  private endNotes(call: Call): void {
    const n = call.notes
    call.notesStopped = true
    if (!n) return
    call.notes = undefined
    void this.notes?.store.finish(n.id, Date.now()).catch((e: Error) => log.warn('call notes finish', e.message))
  }

  private async setMuted(call: Call, muted: boolean): Promise<void> {
    if (!muted && this.lacksConsent(call)) return
    // Vom Organisator stummgeschaltet: erst beim Dienst die Stummschaltung aufheben
    if (!muted && call.roster.self()?.serverMuted && call.session?.hasLink('unmute')) {
      await call.session.post('unmute', { from: call.self, mediaTypes: ['audio'] }).catch(() => undefined)
    }
    call.muted = muted
    this.publish()
    await this.media.cmd({ op: 'mute', muted }).catch(() => undefined)
    call.session?.setMuted(muted)
  }

  private async setCamera(call: Call, on: boolean): Promise<void> {
    if (on && this.lacksConsent(call)) return
    try {
      await call.mediaReady
      const r = await this.media.cmd({ op: 'camera', on })
      call.cameraOn = r.on
      if (!r.on && on) this.broadcast('call-notice', t('Die Kamera ließ sich nicht einschalten.'))
      this.publish()
      if (r.changed) await this.renegotiate(call)
    } catch (e) {
      log.warn('camera toggle failed', (e as Error).message)
    }
  }

  private async setShare(call: Call, on: boolean): Promise<void> {
    if (on && call.phase !== 'in-call') {
      analytics.track('screen_share_failed', { reason: 'disabled' })
      this.broadcast('call-notice', t(SHARE_FAILED.disabled))
      return
    }
    try {
      const r = await this.media.cmd({ op: 'share', on }, 120_000)
      call.sharing = r.on
      if (r.on) this.stats && (this.stats.sharedScreen = true)
      this.publish()
      if (r.changed) await this.renegotiate(call)
    } catch (e) {
      const m = (e as Error).message
      // Abgebrochen in der Auswahl: kein Hinweis
      if (!/NotAllowed|AbortError|Permission/i.test(m)) {
        log.warn('share failed', m)
        analytics.track('screen_share_failed', { reason: 'unknown' })
        this.broadcast('call-notice', t(SHARE_FAILED.unknown))
      }
    }
  }

  private async toggleHand(call: Call): Promise<void> {
    const s = call.session
    if (!s) return
    const self = call.roster.self()
    try {
      if (self?.handRaised && self.handStateId) await s.post('removeState', removeHandBody(call.self, s.nextPublishSeq(), self.handStateId))
      else await s.post('publishState', publishHandBody(call.self, s.nextPublishSeq()))
    } catch (e) {
      log.warn('raise hand failed', (e as Error).message)
    }
  }

  private async react(call: Call, reaction: string): Promise<void> {
    const s = call.session
    if (!s) return
    const name = REACTIONS.has(reaction) ? reaction : 'like'
    await s.post('sendMessage', reactionBody(call.self, { name, operationId: newId() })).catch((e) => log.warn('reaction failed', (e as Error).message))
  }

  private async admit(call: Call, mri?: string): Promise<void> {
    const s = call.session
    const surl = this.engineOf(call.acct).engine.surl
    if (!s || !surl) return
    const people = call.roster.lobby().filter((p) => !mri || mri === 'all' || p.id.toLowerCase() === mri.toLowerCase())
    for (const p of people) {
      const links = {
        admitSuccess: callbackUrl(surl, s.sessionId, CONVERSATION_PATHS.admitParticipantSuccess),
        admitFailure: callbackUrl(surl, s.sessionId, CONVERSATION_PATHS.admitParticipantFailure)
      }
      await s
        .post('admit', admitBody(call.self, [{ id: p.id, displayName: p.displayName }], links))
        .then((r) => log.info('call admit', r.status))
        .catch((e) => log.warn('admit failed', (e as Error).message))
    }
  }

  private async muteOther(call: Call, mri?: string): Promise<void> {
    const s = call.session
    if (!s) return
    await s.post('mute', muteOthersBody(call.self, !mri || mri === 'all' ? 'all' : [mri])).catch((e) => log.warn('mute others failed', (e as Error).message))
  }

  async addParticipant(person: Pick<Person, 'mri' | 'displayName' | 'email' | 'upn'>): Promise<{ ok: boolean; reason?: string; error?: string }> {
    const call = this.call
    if (!call || call.phase !== 'in-call' || !call.session) return { ok: false, reason: 'no_call', error: t(ADD_FAILED.no_call) }
    if (!call.session.canAddParticipants()) return { ok: false, reason: 'no_entry', error: t(ADD_FAILED.no_entry) }
    if (call.roster.participant(person.mri) && !call.roster.participant(person.mri)?.inLobby) return { ok: false, reason: 'already_in_call', error: t(ADD_FAILED.already_in_call) }
    try {
      const res = await call.session.addParticipants([{ id: person.mri, displayName: person.displayName }])
      log.info('add participant', res.status)
      if (res.status < 300) return { ok: true }
    } catch (e) {
      log.warn('add participant failed', (e as Error).message)
    }
    return { ok: false, reason: 'unknown', error: t(ADD_FAILED.unknown) }
  }

  // ---------- Live-Transkription und Zustimmung ----------

  get transcript(): TranscriptEntry[] {
    return this.call?.transcript.entries ?? []
  }

  // Starten und beenden nur im Hauptkonto, im Heimatmandanten (Teams: startTranscript, canSendTokenToBot). Gäste lesen mit.
  private mayTranscribe(call: Call): boolean {
    const tenant = call.link?.tenantId?.toLowerCase()
    return call.phase === 'in-call' && !!call.session && !call.acct.record.parentId && (!tenant || tenant === call.acct.record.homeTenantId?.toLowerCase())
  }

  private botContext(call: Call, tr: Transcribing) {
    return { callId: call.session?.callId ?? '', threadId: call.conversationId ?? '', title: call.title, organizerId: call.link?.organizerId, correlationId: tr.correlationId }
  }

  // Ohne Bot im Anruf erst einladen wie die Web-App; den Befehl schickt dann rosterChanged, sobald der Bot mit
  // Adresse im Roster steht. Fertig ist es, wenn der Bot den neuen Zustand meldet.
  private async transcribe(call: Call, action: 'start' | 'stop'): Promise<void> {
    const s = call.session
    if (!s || !this.state?.available[action === 'start' ? 'startTranscript' : 'stopTranscript']) return
    const tr: Transcribing = { action, correlationId: randomUUID(), sent: false, timer: setTimeout(() => this.transcribeEnded(call, tr, 'timeout'), TRANSCRIBE_MS) }
    call.transcribe = tr
    this.publish()
    if (call.roster.transcriptBot()) return this.sendBotCommand(call, tr)
    const token = await call.acct.recorderToken()
    if (call.transcribe !== tr) return
    if (!token) return this.transcribeEnded(call, tr, 'token')
    const res = await s.addParticipants([{ id: RECORDER_BOT }], botInvitation({ ...this.botContext(call, tr), token })).catch(() => undefined)
    log.info('call: Aufnahme-Bot eingeladen', res?.status ?? 0)
    if (!res || res.status >= 300) this.transcribeEnded(call, tr, 'invite')
  }

  private async sendBotCommand(call: Call, tr: Transcribing): Promise<void> {
    const bot = call.roster.transcriptBot()
    const s = call.session
    if (tr.sent || !bot || !s) return
    tr.sent = true
    // Den Token bekommen nur bekannte Bots (transcriptBot) auf Microsoft-Hosts
    if (!mayReceiveTokens(bot.commandUrl)) return this.transcribeEnded(call, tr, 'host')
    const token = await call.acct.recorderToken()
    if (!token) return this.transcribeEnded(call, tr, 'token')
    const body = botCommand(tr.action, { ...this.botContext(call, tr), self: call.self })
    // Wie Teams mehrmals, 10 s auseinander
    for (let i = 1; call.transcribe === tr; i++) {
      const headers = { authorization: `Bearer ${token}`, requestId: randomUUID(), 'X-Microsoft-Skype-Chain-ID': s.callId }
      const status = await call.acct.engine.request('other', bot.commandUrl, { method: 'POST', headers, body, bare: true, timeout: 20_000 }).then(
        (r) => r.status,
        () => 0
      )
      log.info(`call: Transkription ${tr.action}, Versuch ${i}: HTTP ${status}`)
      if (status >= 200 && status < 300) return
      if (i === 3) return this.transcribeEnded(call, tr, 'command')
      await new Promise((r) => setTimeout(r, 10_000))
    }
  }

  // Start oder Stopp abgeschlossen, mit reason gescheitert
  private transcribeEnded(call: Call, tr: Transcribing, reason?: string): void {
    if (call.transcribe !== tr || this.call !== call) return
    clearTimeout(tr.timer)
    call.transcribe = undefined
    if (reason) {
      log.info(`call: Transkription ${tr.action} gescheitert (${reason})`)
      if (tr.action === 'start') analytics.track('transcript_start_failed', { reason })
      this.broadcast('call-notice', tr.action === 'start' ? t(TRANSCRIPT_FAILED[reason]) : t('Die Transkription ließ sich nicht beenden.'))
    }
    this.publish()
  }

  // Zeilen nur vom Bot-Endpunkt, der gerade transkribiert (Teams: handleTranscriptTextTrackData)
  private onBotData(call: Call, data: BotData): void {
    const bot = call.roster.transcriptBot()
    if (bot?.state !== 'Active') return
    const changed = call.transcript.add(data, {
      bot: bot.participantId,
      nameOf: (mri) => call.roster.participant(mri)?.displayName ?? call.acct.people.get(mri)?.displayName,
      eventText: (started, name) =>
        name
          ? t(started ? '{name} hat die Transkription gestartet.' : '{name} hat die Transkription beendet.', { name })
          : t(started ? 'Die Transkription wurde gestartet.' : 'Die Transkription wurde beendet.')
    })
    if (changed.length) this.broadcast('call-transcript', changed)
  }

  // Ohne die verlangte Zustimmung zur Aufzeichnung bleiben Mikrofon und Kamera aus (Teams: checkExplicitRecordingConsent)
  private lacksConsent(call: Call): boolean {
    if (!call.roster.consentMissing()) return false
    this.broadcast('call-notice', t('Stimm erst der Aufzeichnung zu, dann kannst du Mikrofon und Kamera einschalten.'))
    return true
  }

  // Danach hebt der Dienst seine Stummschaltung auf, einschalten muss man selbst
  private async answerConsent(call: Call, given: boolean): Promise<void> {
    const s = call.session
    if (!s) return
    await s.post('publishState', consentBody(call.self, s.nextPublishSeq(), given)).catch((e) => log.warn('consent failed', (e as Error).message))
  }

  private async hangup(call: Call): Promise<void> {
    if (call.session && !call.session.ended) {
      await call.session.hangup()
      return
    }
    // Noch keine Sitzung (Vorschau, Start) oder schon beendet
    if (this.stats && !this.stats.reported && !this.stats.connectedAt && call.phase !== 'prejoin') {
      analytics.track('call_start_cancelled', { origin: this.stats.origin, seconds: Math.round((Date.now() - this.stats.requestedAt) / 1000) }, { active: true })
      this.stats.reported = true
    }
    this.finish(call, 0)
  }

  // Start gescheitert: Fehler kurz zeigen, dann schließen
  private fail(call: Call, e: Error): void {
    if (this.call !== call) return
    const m = e.message
    log.warn('call failed', m.slice(0, 120))
    if (this.stats && !this.stats.reported) {
      analytics.track('call_start_failed', { origin: this.stats.origin, reason: failReason(m), seconds: Math.round((Date.now() - this.stats.requestedAt) / 1000) })
      this.stats.reported = true
    }
    if (call.session && !call.session.ended) void call.session.hangup()
    call.error =
      m === 'trouter-down'
        ? t('Der Anrufdienst von Teams ist gerade nicht erreichbar.')
        : m === 'bad-link'
          ? t('Dieser Besprechungslink lässt sich nicht öffnen.')
          : /NotAllowed|NotFound/.test(m)
            ? t('Plenum hat keinen Zugriff auf das Mikrofon.')
            : t('Der Anruf konnte nicht gestartet werden.')
    call.phase = 'connecting'
    this.publish()
    this.finish(call, 5000)
  }

  private ended(call: Call, reason: EndReason, end?: { code?: number; subCode?: number }): void {
    if (this.call !== call) return
    // Nur Codes, keine Inhalte
    log.info('call ended', reason, end?.code ?? '-', end?.subCode ?? '-')
    // Vom Dienst abgewiesen oder Zeit abgelaufen, bevor der Anruf stand
    if (!call.startedAt && (reason === 'failed' || reason === 'timeout') && this.stats && !this.stats.reported) {
      analytics.track('call_start_failed', { origin: this.stats.origin, reason: reason === 'timeout' ? 'timeout' : 'service', seconds: Math.round((Date.now() - this.stats.requestedAt) / 1000) })
      this.stats.reported = true
    }
    const text = !call.startedAt ? END_TEXT[reason] : undefined
    if (text && reason !== 'local') {
      call.endText = t(text)
      call.phase = 'ended'
      this.publish()
      this.finish(call, 2500)
    } else this.finish(call, 0)
  }

  // Anruf abschließen: Medien zu, Zustand weg, Fenster nach kurzer Zeit schließen
  private finish(call: Call, delay: number): void {
    if (this.call !== call) return
    this.endNotes(call)
    clearTimeout(call.connectionLost)
    clearTimeout(call.transcribe?.timer)
    if (call.staged) this.endStaged(call, call.staged)
    const done = () => {
      if (this.call !== call) return
      this.call = undefined
      this.finishStats()
      this.denyPendingDisplay()
      this.media.close()
      this.streams = []
      this.sound.muted = false
      if (call.transcript.entries.length) this.broadcast('call-transcript', [])
      this.state = null
      this.broadcast('call-state', null)
      clearTimeout(this.closeTimer)
      this.closeTimer = setTimeout(() => this.closeCallWindows(), 400)
    }
    clearTimeout(call.ringCap)
    call.ringing = false
    this.media.cmd({ op: 'ringback', on: false }).catch(() => undefined)
    if (delay) setTimeout(done, delay)
    else done()
  }

  openCallChat(openMain: (accountId: string, conversationId: string) => void): void {
    const call = this.call
    if (call?.conversationId) openMain(call.acct.id, call.conversationId)
  }

  openCallWindow(): void {
    if (this.callWindow && !this.callWindow.isDestroyed()) {
      this.callWindow.show()
      this.callWindow.focus()
      return
    }
    clearTimeout(this.closeTimer)
    this.compact = false
    this.callWindow = createCallWindow()
    const win = this.callWindow
    win.on('close', (e) => {
      const call = this.call
      const phase = call?.phase
      if (!call || !phase || phase === 'idle' || phase === 'ended') return
      if (this.isQuitting()) return
      if (phase === 'connecting' || phase === 'prejoin') {
        void this.hangup(call)
        return
      }
      // Laufender Anruf: wie in Teams nachfragen
      e.preventDefault()
      const choice = dialog.showMessageBoxSync(win, {
        type: 'question',
        buttons: [t('Verlassen'), t('Kompaktansicht'), t('Abbrechen')],
        defaultId: 1,
        cancelId: 2,
        message: t('Besprechung verlassen?'),
        detail: t('Du kannst die Besprechung verlassen oder sie in einem kleinen Fenster weiterlaufen lassen.')
      })
      analytics.track('call_window_close_prompt', { choice: ['leave', 'compact', 'cancel'][choice] ?? 'cancel' }, { active: true })
      if (choice === 0) {
        void this.hangup(call).finally(() => {
          if (!win.isDestroyed()) win.destroy()
        })
      } else if (choice === 1) {
        this.setCompact(true)
      }
    })
    win.on('closed', () => {
      this.denyPendingDisplay()
      if (this.callWindow === win) this.callWindow = null
      this.compact = false
    })
  }

  // ---------- Nutzungsdaten ----------

  private beginStats(origin: CallOrigin): void {
    if (this.stats) this.finishStats()
    this.stats = { origin, requestedAt: Date.now(), lastPhase: 'connecting', maxParticipants: 0, sharedScreen: false, cameraUsed: false, lobby: false, reported: false }
  }

  private updateStats(state: CallState): void {
    const st = this.stats
    if (!st) return
    if (st.lastPhase !== state.phase) log.info(`call phase ${state.phase} after ${((Date.now() - st.requestedAt) / 1000).toFixed(1)} s (${st.origin})`)
    st.lastPhase = state.phase
    st.maxParticipants = Math.max(st.maxParticipants, state.participants.length)
    st.sharedScreen ||= state.sharing
    st.cameraUsed ||= state.cameraOn
    if (state.phase === 'lobby') st.lobby = true
    if (state.phase === 'in-call' && !st.connectedAt) {
      st.connectedAt = Date.now()
      analytics.track('call_connected', {
        origin: st.origin,
        seconds_to_connect: Math.round((st.connectedAt - st.requestedAt) / 1000),
        waited_in_lobby: st.lobby,
        camera_on: state.cameraOn,
        participants: state.participants.length
      })
    }
  }

  private finishStats(): void {
    const st = this.stats
    this.stats = undefined
    if (!st) return
    if (st.connectedAt) {
      analytics.track('call_ended', {
        origin: st.origin,
        duration_s: Math.round((Date.now() - st.connectedAt) / 1000),
        max_participants: st.maxParticipants,
        shared_screen: st.sharedScreen,
        camera_used: st.cameraUsed
      })
    } else if (!st.reported) {
      analytics.track('call_not_joined', { origin: st.origin, last_phase: st.lastPhase, seconds: Math.round((Date.now() - st.requestedAt) / 1000) })
    }
  }

  // ---------- Fenster, Ton, Geräte ----------

  setCompact(on: boolean): void {
    const win = this.callWindow
    if (!win || win.isDestroyed() || on === this.compact) return
    this.compact = on
    if (on) {
      this.normalBounds = win.getBounds()
      const area = screen.getDisplayMatching(this.normalBounds).workArea
      win.setAlwaysOnTop(true, 'floating')
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      win.setBounds({ width: 360, height: 230, x: area.x + area.width - 376, y: area.y + area.height - 246 }, true)
    } else {
      win.setAlwaysOnTop(false)
      win.setVisibleOnAllWorkspaces(false)
      if (this.normalBounds) win.setBounds(this.normalBounds, true)
    }
    win.webContents.send('event', 'call-compact', on)
  }

  popout(streamId: string, label: string): void {
    const win = createPopoutWindow(streamId, label)
    this.popouts.add(win)
    win.on('closed', () => this.popouts.delete(win))
  }

  private closeCallWindows(): void {
    if (this.call) return
    if (this.callWindow && !this.callWindow.isDestroyed()) this.callWindow.destroy()
    for (const p of this.popouts) if (!p.isDestroyed()) p.close()
    this.popouts.clear()
  }

  async getDevices(): Promise<CallDevices> {
    if (!this.media.wcId) return { cameras: [], mics: [], speakers: [] }
    return this.media.cmd({ op: 'devices' }, 10_000)
  }

  // Scheitert der Wechsel im Medienfenster, bleibt die bisherige Wahl
  async setDevice(kind: 'camera' | 'mic' | 'speaker' | 'noise', id: string): Promise<void> {
    if (kind === 'noise') {
      const on = id === 'toggle' ? !this.noiseSuppression : id === 'on'
      if (this.media.wcId) await this.media.cmd({ op: 'device', kind, id: on ? 'on' : 'off' })
      this.noiseSuppression = on
      return
    }
    if (this.media.wcId) await this.media.cmd({ op: 'device', kind, id })
    this.devices[kind] = id
    if (id === 'default') return this.onDevicePicked?.(kind, undefined)
    const all = await this.getDevices().catch(() => null)
    const list = all && (kind === 'mic' ? all.mics : kind === 'camera' ? all.cameras : all.speakers)
    const label = list?.find((d) => d.id === id)?.label
    // Ohne Freigabe hat das Gerät keinen Namen, die Liste zeigt dann „audioinput 2“ o. ä.
    if (label && !/^(audioinput|videoinput|audiooutput) \d+$/.test(label)) this.onDevicePicked?.(kind, label)
  }

  setPreferredDevices(p: { mic?: string; camera?: string; speaker?: string }): void {
    for (const kind of ['mic', 'camera', 'speaker'] as const) if (p[kind] !== this.preferred[kind]) delete this.devices[kind]
    this.preferred = { ...p }
  }

  setSound(sound: { muted?: boolean; volume?: number }): void {
    if (typeof sound.muted === 'boolean') this.sound.muted = sound.muted
    if (typeof sound.volume === 'number' && Number.isFinite(sound.volume)) this.sound.volume = Math.round(Math.min(100, Math.max(0, sound.volume)))
    if (this.media.wcId) this.media.cmd({ op: 'sound', volume: this.sound.volume, muted: this.sound.muted }).catch(() => undefined)
    if (this.call) this.publish()
  }

  isUiWindow(win: BrowserWindow): boolean {
    return uiWindows.has(win)
  }

  logState(): void {
    log.info('call state', this.state?.phase, this.streams.length, `trouter ${[...this.engines.values()].filter((e) => e.engine.up).length}/${this.engines.size}`)
  }
}
