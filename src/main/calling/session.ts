// Ein Anruf auf Ebene der Signalisierung: Anfragen an den Anrufdienst, Rückrufe über den Trouter, Zeitgeber.
// Medien (SDP im Dialekt sdp-ngc) kommen und gehen über die Rückrufe in deps, Netz und Uhr ebenso. So lässt
// sich der Ablauf ohne Electron testen.
//
// Abläufe (Einzelheiten in docs/research/teams-calls.md):
// - ausgehend: POST Unterhaltungsdienst mit Angebot → progress, mediaAnswer (vorläufig), callAcceptance (Antwort)
// - Besprechung: wie ausgehend, ohne Empfänger, mit meetingInfo; der Dienst nimmt an (oder Wartebereich)
// - eingehend: Push → attach → progress → acceptance mit Antwort → callAcceptanceAcknowledgement
import {
  acceptanceAckBody,
  addParticipantBody,
  acceptanceBody,
  attachBody,
  CALL_TIMEOUTS,
  callbackKind,
  callEndBody,
  conversationKeepAliveBody,
  END_CANCEL,
  END_DECLINE,
  END_LOCAL_HANGUP,
  endpointStateBody,
  joinBody,
  keepAliveBody,
  leaveBody,
  newId,
  parseCallEnd,
  progressBody,
  renegotiationAnswerBody,
  renegotiationBody,
  renegotiationRejectBody,
  startCallBody,
  type CallbackKind,
  type CallEndInfo,
  type GroupChat,
  type IncomingInvite,
  type LocalParticipant,
  type MeetingData,
  type MeetingInfo,
  type Modality,
  type TransactionEnd
} from './ngc'

export type SessionKind = 'outgoing' | 'incoming' | 'meeting'
export type SessionPhase = 'new' | 'starting' | 'ringing' | 'incoming' | 'accepting' | 'connected' | 'lobby' | 'ended'
export type EndReason = 'local' | 'remote' | 'declined' | 'busy' | 'unavailable' | 'no-answer' | 'missed' | 'answered-elsewhere' | 'failed' | 'timeout'

export interface HttpReply {
  status: number
  json?: unknown
}

export type SessionEvent =
  | { type: 'phase'; phase: SessionPhase }
  | { type: 'conversation'; json: unknown }
  | { type: 'roster'; json: unknown }
  | { type: 'operation'; kind: CallbackKind; json: unknown }
  // Der Dienst hat den Anruf auf den Medienserver umgezogen (ok) oder ist damit gescheitert
  | { type: 'retarget'; ok: boolean }
  | { type: 'ended'; reason: EndReason; end: CallEndInfo }

export interface SessionDeps {
  self: LocalParticipant
  surl(): string | undefined
  conversationServiceUrl(): string
  // Ein Aufruf mit Kopfzeilen, Token und Wiederholungen. name nur fürs Log.
  http(method: 'POST' | 'DELETE', url: string, body: unknown, opts: { callId: string; name: string }): Promise<HttpReply>
  // Medien: Antwort der Gegenseite anwenden, neues Angebot der Gegenseite beantworten (null = ablehnen).
  // fresh: Der Dienst schickt ein ganz neues Angebot (mediaContent.newOffer). Teams beantwortet es auf einer
  // neuen Verbindung. escalation: Wechsel vom 1:1- zum Gruppenanruf, ob er klappt, sagt erst retarget.
  applyAnswer(sdp: string, provisional: boolean): Promise<void>
  answerOffer(sdp: string, o: { fresh: boolean; escalation: boolean }): Promise<string | null>
  onEvent(e: SessionEvent): void
  log(line: string): void
  // Für Tests: Zeitgeber und Zufall ersetzen
  setTimer?: (fn: () => void, ms: number) => () => void
  random?: () => number
}

export interface StartOptions {
  offer: string
  modalities: Modality[]
  muted?: boolean
  subject?: string
  to?: { id: string; displayName?: string }[]
  groupChat?: GroupChat | null
  meetingInfo?: MeetingInfo | null
  meetingData?: MeetingData | null
  // Beitreten statt anrufen (Besprechung, laufender Gruppenanruf)
  join?: boolean
}

// Felder aus Antworten und Rückrufen des Dienstes, die die Sitzung liest. Ungeprüft: Zugriffe über ?., Werte
// vor Gebrauch geprüft.
interface MediaContent {
  blob?: unknown
  newOffer?: unknown
  isTwoPartyToMultiPartyEscalation?: unknown
}

type Links = Record<string, unknown>

interface Conversation {
  sequenceNumber?: unknown
  links?: Links
  state?: { isMultiParty?: unknown }
}

interface Acceptance {
  links?: Links
  controllerName?: unknown
  callKeepAliveInterval?: unknown
  mediaContent?: MediaContent
}

interface MediaAnswer {
  mediaContent?: MediaContent
  links?: { mediaAcknowledgement?: unknown }
  noRingBack?: unknown
}

interface MediaNegotiation {
  mediaContent?: MediaContent
  links?: { mediaAnswer?: unknown; rejection?: unknown }
}

interface AttachReply {
  callInvitation?: { links?: Links; mediaContent?: MediaContent }
  additionalActionResponses?: { output?: unknown }[]
}

interface Callback {
  callAcceptance?: Acceptance
  mediaAcknowledgement?: { links?: Links }
  links?: Links
  callAcceptanceAcknowledgement?: Acceptance
  mediaAnswer?: MediaAnswer
  mediaNegotiation?: MediaNegotiation
  mediaNegotiationFailure?: { code?: unknown }
  retargetCompleted?: { code?: unknown }
}

// Adressen zum Anruf aus der Antwort auf attach
const ATTACH_CALL_LINKS = ['mediaAnswer', 'acceptance', 'callLeg', 'redirection', 'newOffer', 'progress']

interface Deferred<T> {
  promise: Promise<T>
  resolve(v: T): void
  reject(e: Error): void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  let reject!: (e: Error) => void
  const promise = new Promise<T>((a, b) => {
    resolve = a
    reject = b
  })
  promise.catch(() => undefined)
  return { promise, resolve, reject }
}

function defaultTimer(fn: () => void, ms: number): () => void {
  const t = setTimeout(fn, ms)
  t.unref?.()
  return () => clearTimeout(t)
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined
}

// Adressen (links.*) aus einer Antwort übernehmen, nur nicht leere Texte; only begrenzt auf diese Namen
function adoptLinks(target: Record<string, string>, links: unknown, only?: readonly string[]): void {
  if (!links || typeof links !== 'object') return
  for (const [k, v] of Object.entries(links)) {
    const url = str(v)
    if (url && (!only || only.includes(k))) target[k] = url
  }
}

// Ende eines klingelnden ausgehenden Anrufs nach Code des Dienstes
function outgoingEndReason(code: number): EndReason {
  if (code === 603) return 'declined'
  if (code === 486) return 'busy'
  if (code === 480 || code === 404 || code === 410) return 'unavailable'
  if (code === 408 || code === 487) return 'no-answer'
  return 'remote'
}

// Status 0: Anfrage nie angekommen (fremder Host, Netz weg nach allen Versuchen)
function httpFailed(status: number): boolean {
  return status === 0 || status >= 300
}

export class CallSession {
  readonly sessionId = newId()
  callId = newId()
  readonly kind: SessionKind
  phase: SessionPhase = 'new'
  // Unterhaltung (leave, mute, publishState …) und Anruf (callLeg, mediaRenegotiation …)
  readonly convLinks: Record<string, string> = {}
  readonly callLinks: Record<string, string> = {}
  multiParty = false
  // Chat des Anrufs (Meeting oder Gruppenchat), für Einladungen
  private groupChat: GroupChat | null = null
  private readonly deps: SessionDeps
  private readonly setTimer: (fn: () => void, ms: number) => () => void
  private readonly seen = new Set<string>()
  private queue: Promise<void> = Promise.resolve()
  private cancelSetup?: () => void
  private keepAlive?: () => void
  private keepAliveMs?: number
  private convKeepAlive?: () => void
  private convKeepAliveMs?: number
  private conversationSeq = -1
  private endpointSeq = 0
  private publishSeq = 0
  private pendingMute?: boolean
  private renegotiation?: Deferred<string>
  private cancelRenegotiation?: () => void
  private startDone = false
  private cancelAfterStart = false
  private invite?: IncomingInvite

  constructor(kind: SessionKind, deps: SessionDeps) {
    this.kind = kind
    this.deps = deps
    this.setTimer = deps.setTimer ?? defaultTimer
  }

  get ended(): boolean {
    return this.phase === 'ended'
  }

  get connected(): boolean {
    return this.phase === 'connected' || this.phase === 'lobby'
  }

  get self(): LocalParticipant {
    return this.deps.self
  }

  // Nächste Nummer für publishState/removeState (eine Folge je Anruf)
  nextPublishSeq(): number {
    return ++this.publishSeq
  }

  private setPhase(p: SessionPhase): void {
    if (this.phase === p || this.phase === 'ended') return
    this.phase = p
    this.deps.onEvent({ type: 'phase', phase: p })
  }

  private surl(): string {
    const s = this.deps.surl()
    if (!s) throw new Error('trouter-down')
    return s
  }

  private async http(method: 'POST' | 'DELETE', url: string | undefined, body: unknown, name: string): Promise<HttpReply> {
    if (!url) throw new Error(`no-link:${name}`)
    return this.deps.http(method, url, body, { callId: this.callId, name })
  }

  // Anfrage beim Aufbau (start, attach, accept). Scheitert sie ganz (kein Trouter, keine Adresse, Netz), ist der
  // Anruf vorbei. body erst hier bauen, weil schon das am fehlenden Trouter scheitern kann.
  private async setupRequest(url: string | undefined, body: () => unknown, name: string): Promise<HttpReply> {
    try {
      return await this.http('POST', url, body(), name)
    } catch (e) {
      this.end('failed', { code: 0, phrase: (e as Error).message, acceptedElsewhere: false })
      throw e
    }
  }

  // ---------- ausgehend und Beitritt ----------

  async start(o: StartOptions): Promise<void> {
    if (this.phase !== 'new') throw new Error('already-started')
    this.setPhase('starting')
    this.armSetupTimer(CALL_TIMEOUTS.outgoingSetup)
    this.groupChat = o.groupChat ?? null
    if (o.muted) this.pendingMute = true
    const res = await this.setupRequest(
      this.deps.conversationServiceUrl(),
      () => {
        const base = { surl: this.surl(), session: this.sessionId, from: this.deps.self, sdp: o.offer, modalities: o.modalities, muted: o.muted, subject: o.subject, groupChat: o.groupChat, meetingInfo: o.meetingInfo, meetingData: o.meetingData }
        return o.join ? joinBody(base) : startCallBody({ ...base, to: o.to ?? [] })
      },
      o.join ? 'join' : 'startCall'
    )
    if (this.cancelAfterStart) {
      // Während der Startanfrage aufgelegt: jetzt mit den Adressen aus der Antwort abbrechen
      this.cancelAfterStart = false
      const leave = str((res.json as Conversation | undefined)?.links?.leave)
      if (!httpFailed(res.status) && leave) await this.http('POST', leave, leaveBody(this.deps.self, END_CANCEL), 'cancel').catch(() => undefined)
      return
    }
    if (this.ended) return
    if (httpFailed(res.status)) {
      const end = parseCallEnd(res.json)
      this.end('failed', { ...end, code: end.code || res.status })
      throw new Error(`start-${res.status}`)
    }
    this.startDone = true
    this.processConversation(res.json, true)
    this.sendPendingMute()
  }

  // ---------- eingehend ----------

  setInvite(inv: IncomingInvite): void {
    this.invite = inv
    this.callId = inv.callId
    this.multiParty = inv.multiParty
    this.groupChat = inv.groupChat ?? null
    this.setPhase('incoming')
  }

  // Klingelnder Endpunkt werden. Gibt das Angebot zurück (aus dem Push oder aus der Antwort auf attach).
  async attach(): Promise<string | undefined> {
    const inv = this.invite
    if (!inv) throw new Error('no-invite')
    this.armSetupTimer(inv.ringFor ? Math.min(inv.ringFor + 5000, 120_000) : CALL_TIMEOUTS.incomingSetup, 'missed')
    const res = await this.setupRequest(
      inv.attachUrl,
      () => attachBody({ surl: this.surl(), session: this.sessionId, from: this.deps.self, conversationController: inv.conversationController, requireMediaContent: !inv.offer }),
      'attach'
    )
    if (this.ended) return undefined
    if (httpFailed(res.status)) {
      this.end('failed', { code: res.status, acceptedElsewhere: false })
      throw new Error(`attach-${res.status}`)
    }
    const reply = res.json as AttachReply | undefined
    adoptLinks(this.callLinks, reply?.callInvitation?.links, ATTACH_CALL_LINKS)
    this.processConversation(reply?.additionalActionResponses?.[0]?.output, true)
    if (this.callLinks.progress) {
      this.http('POST', this.callLinks.progress, progressBody(this.deps.self), 'progress').catch((e) => this.deps.log(`Anruf: progress gescheitert (${(e as Error).message})`))
    }
    return inv.offer ?? str(reply?.callInvitation?.mediaContent?.blob)
  }

  async accept(answer: string, modalities: Modality[]): Promise<void> {
    if (this.phase !== 'incoming') throw new Error('not-incoming')
    this.setPhase('accepting')
    this.armSetupTimer(CALL_TIMEOUTS.incomingSetup)
    const res = await this.setupRequest(this.callLinks.acceptance, () => acceptanceBody({ surl: this.surl(), session: this.sessionId, from: this.deps.self, sdp: answer, modalities }), 'accept')
    if (this.ended) return
    if (httpFailed(res.status)) {
      // Der Anruf ist schon vorbei oder woanders angenommen
      this.end('failed', { code: res.status, acceptedElsewhere: false })
      throw new Error(`accept-${res.status}`)
    }
    this.onAcceptanceAck((res.json as Callback | undefined)?.callAcceptanceAcknowledgement)
  }

  async decline(): Promise<void> {
    if (this.ended) return
    this.end('declined', { code: END_DECLINE.code, acceptedElsewhere: false })
    if (!this.callLinks.callLeg) return
    await this.http('DELETE', this.callLinks.callLeg, callEndBody(END_DECLINE), 'reject').catch((e) => this.deps.log(`Anruf: Ablehnen gescheitert (${(e as Error).message})`))
  }

  // ---------- im Anruf ----------

  // reason: lokal aufgelegt, oder timeout, wenn der Aufbau-Zeitgeber auflegt
  async hangup(reason: EndReason = 'local'): Promise<void> {
    if (this.ended) return
    if (this.phase === 'incoming') return this.decline()
    const connected = this.connected
    if (!connected && !this.startDone && this.kind !== 'incoming') {
      // Die Startanfrage läuft noch: abbrechen, sobald ihre Antwort die Adressen liefert
      this.cancelAfterStart = true
      this.end(reason, { code: END_CANCEL.code, acceptedElsewhere: false })
      return
    }
    const end: TransactionEnd = connected || this.kind === 'incoming' ? END_LOCAL_HANGUP : END_CANCEL
    this.end(reason, { code: end.code, acceptedElsewhere: false })
    try {
      if (this.convLinks.leave) await this.http('POST', this.convLinks.leave, leaveBody(this.deps.self, end), 'leave')
      else if (this.callLinks.callLeg) await this.http('DELETE', this.callLinks.callLeg, callEndBody(end), 'hangup')
    } catch (e) {
      this.deps.log(`Anruf: Auflegen gescheitert (${(e as Error).message})`)
    }
  }

  setMuted(muted: boolean): void {
    this.pendingMute = muted
    if (this.startDone || this.connected) this.sendPendingMute()
  }

  private sendPendingMute(): void {
    const m = this.pendingMute
    if (m === undefined || !this.convLinks.updateEndpointState) return
    this.pendingMute = undefined
    this.endpointSeq++
    this.http('POST', this.convLinks.updateEndpointState, endpointStateBody(this.deps.self, m, this.endpointSeq), 'updateEndpointState').catch((e) =>
      this.deps.log(`Anruf: Stummschalten melden gescheitert (${(e as Error).message})`)
    )
  }

  // Eigenes neues Angebot (Kamera, Freigabe). Liefert die Antwort im Dialekt sdp-ngc.
  async renegotiate(offer: string, modalities: Modality[]): Promise<string> {
    if (!this.callLinks.mediaRenegotiation) throw new Error('no-link:mediaRenegotiation')
    if (this.renegotiation) throw new Error('renegotiation-busy')
    const d = deferred<string>()
    this.renegotiation = d
    this.cancelRenegotiation = this.setTimer(() => this.failRenegotiation('timeout'), CALL_TIMEOUTS.mediaAnswer)
    try {
      const res = await this.http('POST', this.callLinks.mediaRenegotiation, renegotiationBody(this.surl(), this.sessionId, this.deps.self, offer, modalities), 'renegotiate')
      if (httpFailed(res.status)) this.failRenegotiation(`http-${res.status}`)
    } catch (e) {
      this.failRenegotiation((e as Error).message)
    }
    return d.promise
  }

  // Laufende eigene Neuverhandlung abschließen: Zeitgeber aus, Promise zum Auflösen zurück
  private takeRenegotiation(): Deferred<string> | undefined {
    const d = this.renegotiation
    if (!d) return undefined
    this.renegotiation = undefined
    this.cancelRenegotiation?.()
    return d
  }

  private failRenegotiation(reason: string): void {
    this.takeRenegotiation()?.reject(new Error(`renegotiation-${reason}`))
  }

  // POST an eine Adresse der Unterhaltung (publishState, sendMessage, admit, mute, addParticipant …)
  async post(link: string, body: unknown): Promise<HttpReply> {
    const url = this.convLinks[link]
    if (!url) throw new Error(`no-link:${link}`)
    return this.http('POST', url, body, link)
  }

  hasLink(link: string): boolean {
    return !!this.convLinks[link]
  }

  canAddParticipants(): boolean {
    return this.hasLink('addParticipant') || this.hasLink('addParticipantAndModality')
  }

  // Weitere Personen oder einen Bot (invitation mit botData) einladen. In Meetings und Gruppenchats nimmt die
  // Web-App addParticipantAndModality mit dem Chat, sonst addParticipant (aus 1:1 wird dabei ein Gruppenanruf).
  addParticipants(to: { id: string; displayName?: string }[], invitation?: object): Promise<HttpReply> {
    const viaChat = !!this.groupChat && this.hasLink('addParticipantAndModality')
    const link = viaChat || !this.hasLink('addParticipant') ? 'addParticipantAndModality' : 'addParticipant'
    return this.post(link, addParticipantBody({ surl: this.surl(), session: this.sessionId, from: this.deps.self, to, groupChat: viaChat ? this.groupChat : null, invitation }))
  }

  // ---------- Rückrufe ----------

  // Eine Trouter-Anfrage an diese Sitzung. Antwortet sofort; was Zeit braucht, läuft danach in Reihe.
  handle(url: string, body: unknown, messageId?: string): { status: number; body?: string } {
    if (messageId) {
      if (this.seen.has(messageId)) return { status: 200 }
      this.seen.add(messageId)
      if (this.seen.size > 500) this.seen.delete(this.seen.values().next().value as string)
    }
    const kind = callbackKind(url, body)
    if (this.ended && kind !== 'callEnd' && kind !== 'conversationEnd') return { status: kind === 'callAcceptance' ? 410 : 200 }
    this.enqueue(() => this.process(kind, body))
    // Annahme bestätigen, im Körper der Antwort wie die Web-App (supportsSynchronousTrouterResponse)
    const surl = kind === 'callAcceptance' ? this.deps.surl() : undefined
    return surl ? { status: 200, body: JSON.stringify(acceptanceAckBody(surl, this.sessionId)) } : { status: 200 }
  }

  private enqueue(fn: () => Promise<void> | void): void {
    this.queue = this.queue.then(fn).catch((e) => this.deps.log(`Anruf: Rückruf gescheitert (${(e as Error).message})`))
  }

  private async process(kind: CallbackKind, body: unknown): Promise<void> {
    // Bei Schlüsseln im Körper ist body ein Objekt (callbackKind)
    const b = body as Callback
    switch (kind) {
      case 'callProgress':
        if (this.phase === 'starting') this.setPhase('ringing')
        return
      case 'mediaAnswer':
        return this.onMediaAnswer(b.mediaAnswer)
      case 'callAcceptance':
        return this.onAcceptance(b.callAcceptance)
      case 'callAcceptanceAcknowledgement':
        return this.onAcceptanceAck(b.callAcceptanceAcknowledgement)
      case 'mediaNegotiation':
        return this.onRemoteOffer(b.mediaNegotiation)
      case 'mediaNegotiationFailure':
        if (this.renegotiation) this.failRenegotiation(`rejected-${b.mediaNegotiationFailure?.code ?? ''}`)
        return
      case 'mediaAcknowledgement':
        return this.onMediaAcknowledgement(b)
      case 'callEnd':
      case 'conversationEnd':
        return this.onRemoteEnd(body)
      case 'conversationUpdate':
        this.processConversation(body, false)
        return
      case 'rosterUpdate':
        this.deps.onEvent({ type: 'roster', json: body })
        return
      case 'retargetCompleted': {
        // Wie Teams (handleRetargetCompleted): Code 0 heißt geklappt, sonst bleibt der Anruf, wo er war
        const code = b.retargetCompleted?.code
        const ok = code === 0
        this.deps.log(`Anruf: Umleitung auf den Medienserver ${ok ? 'abgeschlossen' : `gescheitert (Code ${typeof code === 'number' ? code : '?'})`}`)
        this.deps.onEvent({ type: 'retarget', ok })
        return
      }
      case 'unknown':
        this.deps.log(`Anruf: unbekannter Rückruf (${body && typeof body === 'object' ? Object.keys(body).slice(0, 6).join(',') : typeof body})`)
        return
      default:
        this.deps.onEvent({ type: 'operation', kind, json: body })
    }
  }

  private async onMediaAnswer(a: MediaAnswer | undefined): Promise<void> {
    const blob = str(a?.mediaContent?.blob)
    const d = this.takeRenegotiation()
    if (d) {
      const ack = str(a?.links?.mediaAcknowledgement)
      if (ack) this.http('POST', ack, null, 'mediaAcknowledgement').catch(() => undefined)
      if (blob) d.resolve(blob)
      else d.reject(new Error('renegotiation-no-sdp'))
      return
    }
    // Vorläufige Antwort beim Klingeln (frühe Medien), nicht mehr nach der Annahme oder dem Ende
    if (this.kind === 'incoming' || this.connected || this.ended) return
    if (a?.noRingBack !== true && this.phase === 'starting') this.setPhase('ringing')
    if (blob) await this.deps.applyAnswer(blob, true).catch((e) => this.deps.log(`Anruf: vorläufige Antwort nicht angewendet (${(e as Error).message})`))
  }

  private async onAcceptance(a: Acceptance | undefined): Promise<void> {
    if (!a || this.connected) return
    this.cancelSetup?.()
    adoptLinks(this.callLinks, a.links)
    this.scheduleKeepAlive(a.callKeepAliveInterval)
    this.setPhase(a.controllerName === 'lobby' ? 'lobby' : 'connected')
    const blob = str(a.mediaContent?.blob)
    if (blob) {
      try {
        await this.deps.applyAnswer(blob, false)
      } catch (e) {
        this.deps.log(`Anruf: Antwort nicht angewendet (${(e as Error).message})`)
        await this.hangup()
        return
      }
    }
    this.sendPendingMute()
  }

  private onAcceptanceAck(a: Acceptance | undefined): void {
    if (!a || this.connected) return
    this.cancelSetup?.()
    adoptLinks(this.callLinks, a.links)
    this.scheduleKeepAlive(a.callKeepAliveInterval)
    this.setPhase('connected')
    this.sendPendingMute()
  }

  // Bestätigung unserer Antwort auf ein Angebot des Dienstes. Sie kann neue Adressen des Anrufs bringen, Teams
  // übernimmt sie (saveUpdatedCallLinksIfAny). Nach dem Wartebereich kennt der Dienst die callLeg-Adresse aus
  // der ersten Annahme nach gut 40 Minuten nicht mehr (Keepalive → 404).
  private onMediaAcknowledgement(b: Callback | undefined): void {
    const links = b?.mediaAcknowledgement?.links ?? b?.links
    if (!links || typeof links !== 'object') return
    const before = this.callLinks.callLeg
    adoptLinks(this.callLinks, links)
    if (this.callLinks.callLeg === before) return
    this.deps.log('Anruf: neue Adresse für den Keepalive des Anrufs')
    // Hatte die alte Adresse schon 404 geliefert, mit der neuen wieder anfangen
    if (this.keepAliveMs && !this.keepAlive && !this.ended) this.armKeepAlive()
  }

  private async onRemoteOffer(n: MediaNegotiation | undefined): Promise<void> {
    const blob = str(n?.mediaContent?.blob)
    const answerUrl = str(n?.links?.mediaAnswer)
    const rejectUrl = str(n?.links?.rejection)
    // Gleichzeitige Angebote: unseres läuft schon, ihres ablehnen wie bei SIP (491)
    if (this.renegotiation || !blob || !answerUrl) return this.rejectOffer(rejectUrl, this.renegotiation ? 491 : 488)
    const escalation = n?.mediaContent?.isTwoPartyToMultiPartyEscalation === true
    const fresh = n?.mediaContent?.newOffer === true || escalation
    if (fresh) this.deps.log(`Anruf: neues Angebot${escalation ? ' (Wechsel zum Gruppenanruf)' : ''}, neue Verbindung`)
    const answer = await this.deps.answerOffer(blob, { fresh, escalation }).catch((e) => {
      this.deps.log(`Anruf: neues Angebot nicht beantwortet (${(e as Error).message})`)
      return null
    })
    if (!answer) return this.rejectOffer(rejectUrl, 488)
    await this.http('POST', answerUrl, renegotiationAnswerBody(this.surl(), this.sessionId, this.deps.self, answer, this.callId), 'renegotiationAnswer')
  }

  private async rejectOffer(url: string | undefined, code: number): Promise<void> {
    if (url) await this.http('POST', url, renegotiationRejectBody(this.deps.self, { code, subCode: 0, phrase: 'RenegotiationRejected' }), 'rejectRenegotiation').catch(() => undefined)
  }

  private onRemoteEnd(body: unknown): void {
    const end = parseCallEnd(body)
    let reason: EndReason = 'remote'
    if (end.acceptedElsewhere) reason = 'answered-elsewhere'
    else if (this.phase === 'incoming' || this.phase === 'accepting') reason = 'missed'
    else if (this.phase === 'starting' || this.phase === 'ringing') reason = outgoingEndReason(end.code)
    this.end(reason, end)
  }

  // Antwort auf start/join/attach (full) oder conversationUpdate
  private processConversation(json: unknown, full: boolean): void {
    if (!json || typeof json !== 'object' || this.ended) return
    const c = json as Conversation
    const seq = typeof c.sequenceNumber === 'number' ? c.sequenceNumber : -1
    if (!full && seq >= 0 && seq < this.conversationSeq) return
    if (seq >= 0) this.conversationSeq = seq
    const before = Object.keys(this.convLinks).sort().join(', ')
    adoptLinks(this.convLinks, c.links)
    const after = Object.keys(this.convLinks).sort().join(', ')
    // Welche Aktionen der Dienst erlaubt (admit, mute …), nur die Namen
    if (after !== before) this.deps.log(`Anruf: Adressen der Unterhaltung: ${after || '-'}`)
    if (typeof c.state?.isMultiParty === 'boolean') this.multiParty = c.state.isMultiParty
    this.deps.onEvent({ type: 'conversation', json })
    this.scheduleConversationKeepAlive()
  }

  // ---------- Zeitgeber ----------

  private armSetupTimer(ms: number, reason: EndReason = 'timeout'): void {
    this.cancelSetup?.()
    this.cancelSetup = this.setTimer(() => {
      if (this.connected || this.ended) return
      this.deps.log(`Anruf: Aufbau nach ${Math.round(ms / 1000)} s abgebrochen (${this.phase})`)
      if (this.phase === 'incoming') this.end(reason, { code: 408, acceptedElsewhere: false })
      else void this.hangup(reason)
    }, ms)
  }

  private scheduleKeepAlive(intervalS: unknown): void {
    const s = Number(intervalS)
    if (!Number.isFinite(s) || s <= 0) return
    this.keepAliveMs = Math.max(5_000, 0.9 * s * 1000)
    this.armKeepAlive()
  }

  private armKeepAlive(): void {
    this.keepAlive?.()
    this.keepAlive = this.setTimer(() => {
      this.keepAlive = undefined
      void this.sendKeepAlive()
    }, this.keepAliveMs ?? 0)
  }

  // Wie Teams (restartKeepAliveInterval): Kennt der Dienst die Adresse nicht (404, 410), hört nur der Keepalive
  // auf, der Anruf läuft weiter. Ist der Anruf wirklich vorbei, kommt callEnd oder die Medien brechen ab.
  private async sendKeepAlive(): Promise<void> {
    if (this.ended) return
    const url = this.callLinks.callLeg
    if (url) {
      try {
        const r = await this.http('POST', url, keepAliveBody(), 'keepAlive')
        if (r.status === 404 || r.status === 410) {
          this.deps.log(`Anruf: Keepalive-Adresse unbekannt (HTTP ${r.status}), Keepalive aus, Anruf läuft weiter`)
          return
        }
      } catch (e) {
        this.deps.log(`Anruf: Keepalive gescheitert (${(e as Error).message})`)
      }
    }
    if (!this.ended && !this.keepAlive) this.armKeepAlive()
  }

  private scheduleConversationKeepAlive(): void {
    if (this.convKeepAlive || this.ended || !this.convLinks.notificationLinks) return
    const random = this.deps.random ?? Math.random
    this.convKeepAliveMs ??= Math.floor(CALL_TIMEOUTS.conversationKeepAlive * (1 - (Math.floor(11 * random()) + 10) / 100))
    this.convKeepAlive = this.setTimer(() => {
      this.convKeepAlive = undefined
      void this.refreshConversationLinks()
    }, this.convKeepAliveMs)
  }

  // Rückruf-Adressen erneut nennen (Keepalive der Unterhaltung, neue Trouter-Verbindung)
  async refreshConversationLinks(): Promise<void> {
    if (this.ended || !this.convLinks.notificationLinks) return
    this.convKeepAlive?.()
    this.convKeepAlive = undefined
    try {
      const res = await this.http('POST', this.convLinks.notificationLinks, conversationKeepAliveBody(this.surl(), this.sessionId, this.deps.self), 'updateConversationLinks')
      if (res.status === 404 || res.status === 410) {
        // Wie Teams: Adresse vergessen, Keepalive der Unterhaltung aus, Anruf läuft weiter
        this.deps.log(`Anruf: Keepalive der Unterhaltung unbekannt (HTTP ${res.status}), aus`)
        delete this.convLinks.notificationLinks
        return
      }
      if ((res.json as Conversation | undefined)?.links) this.processConversation(res.json, false)
    } catch (e) {
      this.deps.log(`Anruf: Unterhaltung erneuern gescheitert (${(e as Error).message})`)
    }
    this.scheduleConversationKeepAlive()
  }

  // ---------- Ende ----------

  end(reason: EndReason, end: CallEndInfo): void {
    if (this.ended) return
    this.cancelSetup?.()
    this.keepAlive?.()
    this.convKeepAlive?.()
    this.failRenegotiation('ended')
    this.phase = 'ended'
    this.deps.onEvent({ type: 'phase', phase: 'ended' })
    this.deps.onEvent({ type: 'ended', reason, end })
  }
}
