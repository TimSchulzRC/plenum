/* eslint-disable @typescript-eslint/no-explicit-any */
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
  json?: any
}

export type SessionEvent =
  | { type: 'phase'; phase: SessionPhase }
  | { type: 'conversation'; json: any; full: boolean }
  | { type: 'roster'; json: any }
  | { type: 'localParticipant'; json: any }
  | { type: 'message'; json: any }
  | { type: 'videoControl'; json: any }
  | { type: 'dominantSpeaker'; json: any }
  | { type: 'operation'; kind: string; json: any }
  | { type: 'remoteHold'; on: boolean }
  // Der Dienst hat den Anruf auf den Medienserver umgezogen (ok) oder ist damit gescheitert
  | { type: 'retarget'; ok: boolean }
  | { type: 'ended'; reason: EndReason; end: CallEndInfo }

export interface SessionDeps {
  self: LocalParticipant
  sessionId?: string
  callId?: string
  surl(): string | undefined
  conversationServiceUrl(): string
  // Ein Aufruf mit Kopfzeilen, Token und Wiederholungen. name nur fürs Log.
  http(method: 'POST' | 'DELETE', url: string, body: unknown, opts: { callId: string; name: string }): Promise<HttpReply>
  // Medien: Antwort der Gegenseite anwenden, neues Angebot der Gegenseite beantworten (null = ablehnen).
  // fresh: Der Dienst schickt ein ganz neues Angebot (mediaContent.newOffer). Teams beantwortet es auf einer
  // neuen Verbindung. escalation: Wechsel vom 1:1- zum Gruppenanruf, ob er klappt, sagt erst retarget.
  applyAnswer(sdp: string, provisional: boolean): Promise<void>
  answerOffer(sdp: string, o?: { fresh: boolean; escalation: boolean }): Promise<string | null>
  onEvent(e: SessionEvent): void
  log(line: string): void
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
  readonly sessionId: string
  callId: string
  readonly kind: SessionKind
  phase: SessionPhase = 'new'
  // Unterhaltung (leave, mute, publishState …) und Anruf (callLeg, mediaRenegotiation …)
  readonly convLinks: Record<string, string> = {}
  readonly callLinks: Record<string, string> = {}
  conversationController?: string
  inLobby = false
  multiParty = false
  // Chat des Anrufs (Meeting oder Gruppenchat), für Einladungen
  private groupChat: GroupChat | null = null
  private readonly deps: SessionDeps
  private readonly setTimer: (fn: () => void, ms: number) => () => void
  private readonly seen = new Set<string>()
  private queue: Promise<void> = Promise.resolve()
  private cancelSetup?: () => void
  private keepAlive?: () => void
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
  private sawAnswer = false
  // Eingehend
  private invite?: IncomingInvite
  private offerFromAttach?: string

  constructor(kind: SessionKind, deps: SessionDeps) {
    this.kind = kind
    this.deps = deps
    this.sessionId = deps.sessionId ?? newId()
    this.callId = deps.callId ?? newId()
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

  // ---------- ausgehend und Beitritt ----------

  async start(o: StartOptions): Promise<void> {
    if (this.phase !== 'new') throw new Error('already-started')
    this.setPhase('starting')
    this.armSetupTimer(CALL_TIMEOUTS.outgoingSetup)
    this.groupChat = o.groupChat ?? null
    if (o.muted) this.pendingMute = true
    let res: HttpReply
    try {
      const base = { surl: this.surl(), session: this.sessionId, from: this.deps.self, sdp: o.offer, modalities: o.modalities, muted: o.muted, subject: o.subject, groupChat: o.groupChat, meetingInfo: o.meetingInfo, meetingData: o.meetingData }
      const body = o.join ? joinBody(base) : startCallBody({ ...base, to: o.to ?? [] })
      res = await this.http('POST', this.deps.conversationServiceUrl(), body, o.join ? 'join' : 'startCall')
    } catch (e) {
      this.end('failed', { code: 0, phrase: (e as Error).message, acceptedElsewhere: false })
      throw e
    }
    if (this.cancelAfterStart) {
      // Während der Startanfrage aufgelegt: jetzt mit den Adressen aus der Antwort abbrechen
      this.cancelAfterStart = false
      const leave = str(res.json?.links?.leave)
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
    if (res.json) this.processConversation(res.json, true)
    this.sendPendingMute()
  }

  // ---------- eingehend ----------

  setInvite(inv: IncomingInvite): void {
    this.invite = inv
    this.callId = inv.callId
    this.multiParty = inv.multiParty
    this.conversationController = inv.conversationController
    this.groupChat = inv.groupChat ?? null
    this.setPhase('incoming')
  }

  // Klingelnder Endpunkt werden. Gibt das Angebot zurück (aus dem Push oder aus der Antwort auf attach).
  async attach(): Promise<string | undefined> {
    const inv = this.invite
    if (!inv) throw new Error('no-invite')
    this.armSetupTimer(inv.ringFor ? Math.min(inv.ringFor + 5000, 120_000) : CALL_TIMEOUTS.incomingSetup, 'missed')
    let res: HttpReply
    try {
      res = await this.http('POST', inv.attachUrl, attachBody({ surl: this.surl(), session: this.sessionId, from: this.deps.self, conversationController: inv.conversationController, requireMediaContent: !inv.offer }), 'attach')
    } catch (e) {
      this.end('failed', { code: 0, phrase: (e as Error).message, acceptedElsewhere: false })
      throw e
    }
    if (this.ended) return undefined
    if (httpFailed(res.status)) {
      this.end('failed', { code: res.status, acceptedElsewhere: false })
      throw new Error(`attach-${res.status}`)
    }
    const ci = res.json?.callInvitation ?? {}
    const links = ci.links ?? {}
    for (const k of ['mediaAnswer', 'acceptance', 'callLeg', 'redirection', 'newOffer', 'progress']) if (str(links[k])) this.callLinks[k] = links[k]
    this.offerFromAttach = str(ci.mediaContent?.blob)
    const out = res.json?.additionalActionResponses?.[0]?.output
    if (out) this.processConversation(out, true)
    if (this.callLinks.progress) {
      this.http('POST', this.callLinks.progress, progressBody(this.deps.self), 'progress').catch((e) => this.deps.log(`Anruf: progress gescheitert (${(e as Error).message})`))
    }
    return inv.offer ?? this.offerFromAttach
  }

  get offer(): string | undefined {
    return this.invite?.offer ?? this.offerFromAttach
  }

  async accept(answer: string, modalities: Modality[]): Promise<void> {
    if (this.phase !== 'incoming') throw new Error('not-incoming')
    this.setPhase('accepting')
    this.armSetupTimer(CALL_TIMEOUTS.incomingSetup)
    let res: HttpReply
    try {
      res = await this.http('POST', this.callLinks.acceptance, acceptanceBody({ surl: this.surl(), session: this.sessionId, from: this.deps.self, sdp: answer, modalities }), 'accept')
    } catch (e) {
      this.end('failed', { code: 0, phrase: (e as Error).message, acceptedElsewhere: false })
      throw e
    }
    if (this.ended) return
    if (httpFailed(res.status)) {
      // Der Anruf ist schon vorbei oder woanders angenommen
      this.end('failed', { code: res.status, acceptedElsewhere: false })
      throw new Error(`accept-${res.status}`)
    }
    if (res.json?.callAcceptanceAcknowledgement) this.onAcceptanceAck(res.json)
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

  // Für alle beenden (nur Organisator, Gruppenanruf)
  async endForAll(): Promise<void> {
    const url = this.conversationController
    this.end('local', { code: 0, acceptedElsewhere: false })
    if (url) await this.http('DELETE', url, leaveBody(this.deps.self, END_LOCAL_HANGUP), 'deleteConversation').catch(() => undefined)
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

  private failRenegotiation(reason: string): void {
    const d = this.renegotiation
    this.renegotiation = undefined
    this.cancelRenegotiation?.()
    d?.reject(new Error(`renegotiation-${reason}`))
  }

  get renegotiating(): boolean {
    return !!this.renegotiation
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

  // Weitere Personen einladen. In Meetings und Gruppenchats nimmt die Web-App addParticipantAndModality mit dem
  // Chat, sonst addParticipant (aus 1:1 wird dabei ein Gruppenanruf).
  addParticipants(to: { id: string; displayName?: string }[]): Promise<HttpReply> {
    const viaChat = !!this.groupChat && this.hasLink('addParticipantAndModality')
    const link = viaChat || !this.hasLink('addParticipant') ? 'addParticipantAndModality' : 'addParticipant'
    return this.post(link, addParticipantBody({ surl: this.surl(), session: this.sessionId, from: this.deps.self, to, groupChat: viaChat ? this.groupChat : null }))
  }

  // ---------- Rückrufe ----------

  // Eine Trouter-Anfrage an diese Sitzung. Antwortet sofort; was Zeit braucht, läuft danach in Reihe.
  handle(url: string, body: any, messageId?: string): { status: number; body?: string } {
    if (messageId) {
      if (this.seen.has(messageId)) return { status: 200 }
      this.seen.add(messageId)
      if (this.seen.size > 500) this.seen.delete(this.seen.values().next().value as string)
    }
    const kind = callbackKind(url, body)
    if (this.ended && kind !== 'callEnd' && kind !== 'conversationEnd') return { status: kind === 'callAcceptance' ? 410 : 200 }
    // Annahme bestätigen, im Körper der Antwort wie die Web-App (supportsSynchronousTrouterResponse)
    let reply: { status: number; body?: string } = { status: 200 }
    if (kind === 'callAcceptance') {
      try {
        reply = { status: 200, body: JSON.stringify(acceptanceAckBody(this.surl(), this.sessionId)) }
      } catch {
        reply = { status: 200 }
      }
    }
    this.enqueue(() => this.process(kind, body))
    return reply
  }

  private enqueue(fn: () => Promise<void> | void): void {
    this.queue = this.queue.then(fn).catch((e) => this.deps.log(`Anruf: Rückruf gescheitert (${(e as Error).message})`))
  }

  // Für Tests: alle eingereihten Rückrufe abgearbeitet
  idle(): Promise<void> {
    return this.queue
  }

  private async process(kind: string, body: any): Promise<void> {
    switch (kind) {
      case 'callProgress':
        if (this.phase === 'starting') this.setPhase('ringing')
        return
      case 'mediaAnswer':
        return this.onMediaAnswer(body.mediaAnswer)
      case 'callAcceptance':
        return this.onAcceptance(body.callAcceptance)
      case 'callAcceptanceAcknowledgement':
        return this.onAcceptanceAck(body)
      case 'mediaNegotiation':
        return this.onRemoteOffer(body.mediaNegotiation)
      case 'mediaNegotiationFailure':
        if (this.renegotiation) this.failRenegotiation(`rejected-${body.mediaNegotiationFailure?.code ?? ''}`)
        return
      case 'mediaAcknowledgement':
        return
      case 'callEnd':
      case 'conversationEnd':
        return this.onRemoteEnd(body)
      case 'conversationUpdate':
        this.processConversation(body, false)
        return
      case 'rosterUpdate':
        this.deps.onEvent({ type: 'roster', json: body })
        return
      case 'localParticipantUpdate':
        this.deps.onEvent({ type: 'localParticipant', json: body })
        return
      case 'receiveMessage':
        this.deps.onEvent({ type: 'message', json: body })
        return
      case 'controlVideoStreaming':
        this.deps.onEvent({ type: 'videoControl', json: body })
        return
      case 'dominantSpeakerInfo':
        this.deps.onEvent({ type: 'dominantSpeaker', json: body })
        return
      case 'retargetCompleted': {
        // Wie Teams (handleRetargetCompleted): Code 0 heißt geklappt, sonst bleibt der Anruf, wo er war
        const code = body?.retargetCompleted?.code
        const ok = code === 0
        this.deps.log(`Anruf: Umleitung auf den Medienserver ${ok ? 'abgeschlossen' : `gescheitert (Code ${typeof code === 'number' ? code : '?'})`}`)
        this.deps.onEvent({ type: 'retarget', ok })
        return
      }
      default:
        if (kind !== 'unknown') this.deps.onEvent({ type: 'operation', kind, json: body })
        else this.deps.log(`Anruf: unbekannter Rückruf (${body && typeof body === 'object' ? Object.keys(body).slice(0, 6).join(',') : typeof body})`)
    }
  }

  private async onMediaAnswer(a: any): Promise<void> {
    const blob = str(a?.mediaContent?.blob)
    if (this.renegotiation) {
      const d = this.renegotiation
      this.renegotiation = undefined
      this.cancelRenegotiation?.()
      const ack = str(a?.links?.mediaAcknowledgement)
      if (ack) this.http('POST', ack, null, 'mediaAcknowledgement').catch(() => undefined)
      if (blob) d.resolve(blob)
      else d.reject(new Error('renegotiation-no-sdp'))
      return
    }
    if (this.kind === 'incoming' || this.connected) return
    // Vorläufige Antwort beim Klingeln (frühe Medien)
    if (a?.noRingBack !== true && this.phase === 'starting') this.setPhase('ringing')
    if (blob && !this.sawAnswer) await this.deps.applyAnswer(blob, true).catch((e) => this.deps.log(`Anruf: vorläufige Antwort nicht angewendet (${(e as Error).message})`))
  }

  private async onAcceptance(a: any): Promise<void> {
    if (!a || this.connected) return
    this.cancelSetup?.()
    this.storeCallLinks(a.links)
    this.inLobby = a.controllerName === 'lobby'
    this.scheduleKeepAlive(a.callKeepAliveInterval)
    const blob = str(a.mediaContent?.blob)
    this.sawAnswer = true
    this.setPhase(this.inLobby ? 'lobby' : 'connected')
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

  private onAcceptanceAck(body: any): void {
    const a = body?.callAcceptanceAcknowledgement
    if (!a || this.connected) return
    this.cancelSetup?.()
    this.storeCallLinks(a.links)
    this.scheduleKeepAlive(a.callKeepAliveInterval)
    this.setPhase('connected')
    this.sendPendingMute()
  }

  private storeCallLinks(links: any): void {
    if (!links || typeof links !== 'object') return
    for (const [k, v] of Object.entries(links)) if (str(v)) this.callLinks[k] = v as string
  }

  private async onRemoteOffer(n: any): Promise<void> {
    const blob = str(n?.mediaContent?.blob)
    const answerUrl = str(n?.links?.mediaAnswer)
    const rejectUrl = str(n?.links?.rejection)
    if (Array.isArray(n?.callModalities)) this.deps.onEvent({ type: 'remoteHold', on: n.callModalities.length === 0 })
    // Gleichzeitige Angebote: unseres läuft schon, ihres ablehnen wie bei SIP (491)
    if (this.renegotiation || !blob || !answerUrl) {
      if (rejectUrl) await this.http('POST', rejectUrl, renegotiationRejectBody(this.deps.self, { code: this.renegotiation ? 491 : 488, subCode: 0, phrase: 'RenegotiationRejected' }), 'rejectRenegotiation').catch(() => undefined)
      return
    }
    const escalation = n?.mediaContent?.isTwoPartyToMultiPartyEscalation === true
    const fresh = n?.mediaContent?.newOffer === true || escalation
    if (fresh) this.deps.log(`Anruf: neues Angebot${escalation ? ' (Wechsel zum Gruppenanruf)' : ''}, neue Verbindung`)
    let answer: string | null = null
    try {
      answer = await this.deps.answerOffer(blob, { fresh, escalation })
    } catch (e) {
      this.deps.log(`Anruf: neues Angebot nicht beantwortet (${(e as Error).message})`)
    }
    if (!answer) {
      if (rejectUrl) await this.http('POST', rejectUrl, renegotiationRejectBody(this.deps.self, { code: 488, subCode: 0, phrase: 'RenegotiationRejected' }), 'rejectRenegotiation').catch(() => undefined)
      return
    }
    await this.http('POST', answerUrl, renegotiationAnswerBody(this.surl(), this.sessionId, this.deps.self, answer, this.callId), 'renegotiationAnswer')
  }

  private onRemoteEnd(body: any): void {
    const end = parseCallEnd(body)
    let reason: EndReason = 'remote'
    if (end.acceptedElsewhere) reason = 'answered-elsewhere'
    else if (this.phase === 'incoming' || this.phase === 'accepting') reason = 'missed'
    else if (this.phase === 'starting' || this.phase === 'ringing') reason = outgoingEndReason(end.code)
    this.end(reason, end)
  }

  // Antwort auf start/join/attach (full) oder conversationUpdate
  private processConversation(json: any, full: boolean): void {
    if (!json || typeof json !== 'object' || this.ended) return
    const seq = typeof json.sequenceNumber === 'number' ? json.sequenceNumber : -1
    if (!full && seq >= 0 && seq < this.conversationSeq) return
    if (seq >= 0) this.conversationSeq = seq
    if (str(json.conversationController)) this.conversationController = json.conversationController
    if (json.links && typeof json.links === 'object') for (const [k, v] of Object.entries(json.links)) if (str(v)) this.convLinks[k] = v as string
    if (json.state && typeof json.state.isMultiParty === 'boolean') this.multiParty = json.state.isMultiParty
    this.deps.onEvent({ type: 'conversation', json, full })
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
    this.keepAlive?.()
    const every = Math.max(5_000, 0.9 * s * 1000)
    const tick = () => {
      if (this.ended) return
      this.keepAlive = this.setTimer(tick, every)
      const url = this.callLinks.callLeg
      if (!url) return
      this.http('POST', url, keepAliveBody(), 'keepAlive')
        .then((r) => {
          if (r.status === 404 || r.status === 410) this.end('failed', { code: r.status, phrase: 'keepalive', acceptedElsewhere: false })
        })
        .catch((e) => this.deps.log(`Anruf: Keepalive gescheitert (${(e as Error).message})`))
    }
    this.keepAlive = this.setTimer(tick, every)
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
        this.end('failed', { code: res.status, phrase: 'conversation-gone', acceptedElsewhere: false })
        return
      }
      if (res.json && typeof res.json === 'object' && res.json.links) this.processConversation(res.json, false)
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
