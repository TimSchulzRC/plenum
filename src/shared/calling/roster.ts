// Teilnehmerliste eines Teams-Anrufs. Gespeist aus dem JSON, das der Anrufdienst schickt: volle Liste als "roster"
// in der Antwort auf Start oder Beitritt, Deltas an /conversation/rosterUpdate/, dazu
// /conversation/conversationUpdate/ (auch meetingDetails).
// Das Verhalten folgt dem Browser-Anrufcode von Teams (Roster-Verwaltung und Umwandlung der Roster-Teilnehmer),
// ohne Netzwerk und ohne Electron, damit Hauptprozess und Tests dieselben Regeln nutzen.
//
// Aufbau eines Rosters, wie ihn der Dienst schickt:
//   { type: 'Delta' | 'MultiPartyEndpoint', sequenceNumber, participantCounts?, participants: {
//       [mri]: { state: 'active' | 'inactive', version, role?, meetingRole?, publishedStates?: [...],
//         details: { id, displayName, tenantId, participantType? },
//         endpoints: { [endpointId]: { participantId, endpointCapabilities?, endpointState?: { state: { isMuted } },
//           endpointMetadata?: { commandUrl?, joinTime?, processingModes?, __platform? }, publishedStates?, mappedTo?,
//           mappedParticipant?, stream?, streamLobby?,
//           call?: { mediaStreams: [{ type, sourceId, direction, label?, serverMuted? }] },
//           lobby?: { mediaStreams } } } } } }

import { TRANSCRIPT_BOTS } from './transcript'

// Medienstrom eines Endpunkts. direction aus Sicht des Teilnehmers: sendrecv und sendonly heißen "sendet gerade".
export interface RosterMediaStream {
  type: string // audio, audio-teleconferencing, video, applicationsharing-video, data …
  sourceId: number // MSI, für Videoanfragen über den Datenkanal und für Sprecherhinweise
  direction: string
  serverMuted: boolean
}

export interface RosterEndpoint {
  endpointId: string
  participantId?: string // Call-Leg-ID des Endpunkts
  inCall: boolean
  inLobby: boolean
  stream?: { lobby: boolean; serverMuted: boolean } // Zuschauer per Stream (Town Hall), nicht in Echtzeit
  mappedTo?: string // virtueller Endpunkt, Teams lässt ihn bei Strömen und Stummschaltung weg
  selfMuted: boolean // endpointState.state.isMuted, vom Teilnehmer selbst gesetzt
  mediaStreams: RosterMediaStream[]
  hidden: boolean // Bots wie der Aufnahme-Bot, Teams zeigt sie nicht (endpointMetadata.__platform.ui.hidden)
  processing: RecordingState // was der Endpunkt laut endpointMetadata aufnimmt oder transkribiert
  // Bots: Adresse für Befehle, Beitritt (bei mehreren Endpunkten gilt der neueste), Zustand der Transkription
  commandUrl?: string
  joinTime?: string
  transcript?: string // realTimeTranscript.state: Active, Inactive, WaitingForMeetingLive, Paused
}

export interface RosterParticipant {
  id: string // MRI
  displayName?: string
  tenantId?: string
  endpoints: RosterEndpoint[]
  inLobby: boolean // wartet im Wartebereich, kein Endpunkt im Anruf
  hidden: boolean
  handRaised: boolean
  handStateId?: string // nötig, um die Hand wieder zu senken
  consent?: 'given' | 'denied' // Zustimmung zur Aufzeichnung, veröffentlicht wie die Hand
  serverMuted: boolean // von anderen stummgeschaltet
  muted: boolean // jeder Endpunkt stumm, selbst oder vom Server
  hasVideo: boolean
  sharing: boolean
  audioSourceIds: number[]
  videoSourceIds: number[] // nur Quellen, die gerade senden, in Teams' Reihenfolge
  sharingSourceIds: number[]
}

export interface RosterSelf {
  inLobby: boolean
  inCall: boolean
  serverMuted: boolean
  handRaised: boolean
  handStateId?: string
  consent?: 'given' | 'denied'
}

export interface RecordingState {
  recording: boolean
  transcribing: boolean
  compliance: boolean // Compliance-Aufnahme durch einen Richtlinien-Bot
}

// JSON des Dienstes, so weit es hier gelesen wird. Blätter bleiben unknown und werden beim Lesen geprüft. Felder,
// die als unknown stehen und über obj() gelesen werden, dürfen auch JSON-Text sein.
interface RawRoster {
  type?: unknown
  sequenceNumber?: unknown
  participants?: unknown
}

interface RawParticipant {
  state?: unknown
  version?: unknown
  details?: unknown
  endpoints?: unknown
  publishedStates?: unknown
}

interface RawDetails {
  id?: unknown
  displayName?: unknown
  tenantId?: unknown
}

interface RawEndpoint {
  participantId?: unknown
  call?: { mediaStreams?: unknown }
  lobby?: { mediaStreams?: unknown }
  mappedParticipant?: { mediaStreams?: unknown }
  stream?: unknown
  streamLobby?: unknown
  mappedTo?: unknown
  endpointState?: unknown
  endpointMetadata?: unknown
}

interface RawStream {
  type?: unknown
  sourceId?: unknown
  direction?: unknown
  serverMuted?: unknown
}

interface EndpointMetadata {
  __platform?: { ui?: { hidden?: unknown }; recording?: { compliance?: { state?: unknown } } }
  processingModes?: unknown
  commandUrl?: unknown
  joinTime?: unknown
}

// Bot für die Live-Transkription im Anruf
export interface TranscriptBot {
  mri: string
  participantId: string // Präfix der IDs seiner Zeilen auf dem Datenkanal
  commandUrl: string
  state: string // realTimeTranscript.state, ohne Angabe Inactive
}

// Aus meetingDetails der Unterhaltung
interface MeetingDetails {
  // Ausdrückliche Zustimmung zur Aufzeichnung verlangt (recordingConsentDetails)
  consentRequired: boolean
  // meetingCapability.allowTranscription, ohne Angabe erlaubt
  transcriptionAllowed: boolean
}

interface ProcessingModes {
  recording?: unknown
  realTimeTranscript?: unknown
}

const STATE_RAISE_HANDS = 'raiseHands'
const STATE_CONSENT = 'consentToRecording'
const STATE_DENY_CONSENT = 'denyConsentToRecording'
const SENDING = new Set(['sendrecv', 'sendonly'])

// JSON-Objekt, auch als JSON-Text; Arrays und andere Werte ergeben undefined
function obj<T extends object = Record<string, unknown>>(v: unknown): T | undefined {
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v)
    } catch {
      return undefined
    }
  }
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as T) : undefined
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function isActive(v: unknown): boolean {
  return obj<{ state?: unknown }>(v)?.state === 'Active'
}

// Teams sortiert Ströme so: sendende zuerst, dann absteigend nach sourceId
function compareStreams(a: RosterMediaStream, b: RosterMediaStream): number {
  const sa = SENDING.has(a.direction)
  const sb = SENDING.has(b.direction)
  if (sa !== sb) return sa ? -1 : 1
  return b.sourceId - a.sourceId
}

function toStreams(list: unknown): RosterMediaStream[] {
  if (!Array.isArray(list)) return []
  return list.flatMap((raw): RosterMediaStream[] => {
    const m = obj<RawStream>(raw)
    const type = str(m?.type)
    const sourceId = num(m?.sourceId) ?? (typeof m?.sourceId === 'string' ? Number(m.sourceId) : NaN)
    if (!type || !Number.isFinite(sourceId)) return []
    return [{ type, sourceId, direction: str(m?.direction) ?? 'recvonly', serverMuted: m?.serverMuted === true }]
  })
}

// Erhobene Hand: veröffentlichter Zustand raiseHands auf Teilnehmer-Ebene (level "user") mit stateId
function handStateIdOf(list: unknown): string | undefined {
  if (!Array.isArray(list)) return undefined
  for (const raw of list) {
    const s = obj<{ stateType?: unknown; stateId?: unknown }>(raw)
    const stateId = str(s?.stateId)
    if (str(s?.stateType) === STATE_RAISE_HANDS && stateId) return stateId
  }
  return undefined
}

// Zustimmung zur Aufzeichnung: veröffentlichter Zustand consentToRecording oder denyConsentToRecording
function consentOf(list: unknown): 'given' | 'denied' | undefined {
  if (!Array.isArray(list)) return undefined
  const types = list.map((raw) => str(obj<{ stateType?: unknown }>(raw)?.stateType))
  return types.includes(STATE_CONSENT) ? 'given' : types.includes(STATE_DENY_CONSENT) ? 'denied' : undefined
}

function toEndpoint(endpointId: string, raw: unknown): RosterEndpoint | undefined {
  const e = obj<RawEndpoint>(raw)
  if (!e) return undefined
  // Wie Teams: Ströme aus call, ein lobby-Eintrag überschreibt sie, ein mappedParticipant ebenso
  const streams = (e.mappedParticipant || e.lobby || e.call)?.mediaStreams
  const stream = obj<{ serverMuted?: unknown }>(e.stream) ?? obj<{ serverMuted?: unknown }>(e.streamLobby)
  const meta = obj<EndpointMetadata>(e.endpointMetadata)
  const modes = obj<ProcessingModes>(meta?.processingModes)
  return {
    endpointId,
    participantId: str(e.participantId),
    inCall: !!e.call,
    inLobby: !!e.lobby,
    ...(stream ? { stream: { lobby: !e.stream, serverMuted: stream.serverMuted === true } } : {}),
    mappedTo: str(e.mappedTo),
    selfMuted: obj<{ state?: { isMuted?: unknown } }>(e.endpointState)?.state?.isMuted === true,
    mediaStreams: toStreams(streams),
    hidden: meta?.__platform?.ui?.hidden === true,
    processing: {
      recording: isActive(modes?.recording),
      transcribing: isActive(modes?.realTimeTranscript),
      compliance: meta?.__platform?.recording?.compliance?.state === 'Active'
    },
    commandUrl: str(meta?.commandUrl),
    joinTime: str(meta?.joinTime),
    transcript: str(obj<{ state?: unknown }>(modes?.realTimeTranscript)?.state)
  }
}

// Port von Participant.fromRoster: ohne Endpunkt im Anruf, im Wartebereich, abgebildet oder als Stream
// ist der Teilnehmer nicht da. Teams überspringt ihn dann; hier fällt er aus der Liste.
function toParticipant(key: string, raw: RawParticipant, force: boolean): RosterParticipant | undefined {
  const details = obj<RawDetails>(raw.details) ?? {}
  const endpointsRaw = obj(raw.endpoints) ?? {}
  const endpoints = Object.entries(endpointsRaw).flatMap(([endpointId, e]) => toEndpoint(endpointId, e) ?? [])
  const hasCall = endpoints.some((e) => e.inCall)
  const hasLobby = endpoints.some((e) => e.inLobby)
  const hasMapped = Object.values(endpointsRaw).some((e) => !!obj<RawEndpoint>(e)?.mappedParticipant)
  const hasStream = endpoints.some((e) => e.stream)
  if (!hasCall && !hasLobby && !hasMapped && !hasStream && !force) return undefined

  const real = endpoints.filter((e) => !e.mappedTo)
  const streams = real.flatMap((e) => e.mediaStreams)
  const ofType = (type: string) => streams.filter((s) => s.type === type).sort(compareStreams)
  let audio = ofType('audio')
  if (!audio.length) audio = ofType('audio-teleconferencing')
  const video = ofType('video').filter((s) => SENDING.has(s.direction))
  const sharing = ofType('applicationsharing-video').filter((s) => SENDING.has(s.direction))

  // Teams zeigt einen Teilnehmer als stumm, wenn auf jedem echten Endpunkt der oberste Audiostrom
  // serverMuted ist oder der Endpunkt sich selbst stumm gemeldet hat
  const muted =
    real.length > 0 &&
    real.every((e) => {
      const list = e.mediaStreams.filter((s) => s.type === 'audio').sort(compareStreams)
      const top = list[0] ?? e.mediaStreams.filter((s) => s.type === 'audio-teleconferencing').sort(compareStreams)[0]
      return !!top?.serverMuted || e.selfMuted
    })
  const handStateId = handStateIdOf(raw.publishedStates)

  return {
    id: str(details.id) ?? key,
    displayName: str(details.displayName),
    tenantId: str(details.tenantId),
    endpoints,
    inLobby: hasLobby && !hasCall,
    hidden: endpoints.some((e) => e.hidden),
    handRaised: handStateId !== undefined,
    handStateId,
    consent: consentOf(raw.publishedStates),
    serverMuted: real.some((e) => e.mediaStreams.some((s) => s.type === 'audio' && s.serverMuted)),
    muted,
    hasVideo: video.length > 0,
    sharing: sharing.length > 0,
    audioSourceIds: audio.map((s) => s.sourceId),
    videoSourceIds: video.map((s) => s.sourceId),
    sharingSourceIds: sharing.map((s) => s.sourceId)
  }
}

export class Roster {
  private selfMri: string
  private selfParticipantId?: string // Call-Leg-ID des eigenen Endpunkts
  private selfEndpointId?: string
  private people = new Map<string, RosterParticipant>() // Schlüssel: MRI in Kleinbuchstaben
  private lastSeq = -1
  private lastFullSeq = -1
  private tombstones = new Map<string, number>() // Version beim Entfernen
  private versions = new Map<string, number>() // letzte Version aktiver Teilnehmer
  private details: MeetingDetails = { consentRequired: false, transcriptionAllowed: true }

  constructor(opts: { selfMri: string }) {
    this.selfMri = opts.selfMri
  }

  // Eigene IDs nachtragen, sobald die Signalisierung sie kennt
  setSelf(ids: { participantId?: string; endpointId?: string }): void {
    if (ids.participantId) this.selfParticipantId = ids.participantId
    if (ids.endpointId) this.selfEndpointId = ids.endpointId
  }

  // Body von /conversation/rosterUpdate/
  applyDelta(json: unknown): boolean {
    return this.applyRoster(json, false)
  }

  // Body von /conversation/conversationUpdate/ oder die Antwort auf Start/Beitritt. Ein enthaltenes roster gilt als volle Liste.
  applyConversationUpdate(json: unknown): boolean {
    const b = obj<{ subscriptionDetails?: unknown; roster?: unknown; meetingDetails?: unknown }>(json)
    if (!b) return false
    let changed = false
    // Fehlen meetingDetails, gilt der letzte Stand
    const md = obj<{ recordingConsentDetails?: unknown; meetingCapability?: unknown }>(b.meetingDetails)
    if (md) {
      const erc = obj<{ explicitRecordingConsentEnabled?: unknown; consentActivelyRequired?: unknown }>(md.recordingConsentDetails)
      const details = {
        consentRequired: erc?.explicitRecordingConsentEnabled === true && erc.consentActivelyRequired === true,
        transcriptionAllowed: obj<{ allowTranscription?: unknown }>(md.meetingCapability)?.allowTranscription !== false
      }
      changed = !same(details, this.details)
      this.details = details
    }
    // Beim Abonnieren kommt der eigene Teilnehmer getrennt, solange er nicht im Roster stand
    const subSelf = obj<RawParticipant>(obj<{ selfParticipant?: unknown }>(b.subscriptionDetails)?.selfParticipant)
    if (subSelf && !this.findSelf()) changed = this.upsert(str(obj<RawDetails>(subSelf.details)?.id) ?? this.selfMri, subSelf) || changed
    if (b.roster !== undefined) changed = this.applyRoster(b.roster, true) || changed
    return changed
  }

  // Alle anderen Teilnehmer: ohne einen selbst, ohne versteckte Bots, mit dem Wartebereich
  participants(): RosterParticipant[] {
    const self = this.selfKey()
    return [...this.people].filter(([k, p]) => k !== self && !p.hidden).map(([, p]) => p)
  }

  participant(mri: string): RosterParticipant | undefined {
    return this.people.get(mri.toLowerCase())
  }

  // Wer im Wartebereich auf Einlass wartet
  lobby(): RosterParticipant[] {
    return this.participants().filter((p) => p.inLobby)
  }

  self(): RosterSelf | undefined {
    const p = this.findSelf()
    if (!p) return undefined
    const own = p.endpoints.find(
      (e) => (this.selfEndpointId && e.endpointId === this.selfEndpointId) || (this.selfParticipantId && e.participantId === this.selfParticipantId)
    )
    // Teams nimmt den Teilnehmer als Ganzes. Der eigene Endpunkt ist genauer, wenn man auf einem
    // anderen Gerät schon im Anruf ist und hier im Wartebereich landet.
    const inLobby = own ? (own.inLobby && !own.inCall) || !!own.stream?.lobby : p.inLobby
    const inCall = own ? own.inCall : p.endpoints.some((e) => e.inCall)
    let serverMuted = false
    if (own && !own.mappedTo) {
      serverMuted = own.stream
        ? own.stream.serverMuted
        : own.mediaStreams.some((s) => (s.type === 'audio' || s.type === 'audio-teleconferencing') && s.serverMuted)
    }
    return { inLobby, inCall, serverMuted, handRaised: p.handRaised, handStateId: p.handStateId, consent: p.consent }
  }

  // Fehlt die verlangte Zustimmung zur Aufzeichnung? needed: noch nicht beantwortet, denied: abgelehnt
  consentMissing(): 'needed' | 'denied' | undefined {
    if (!this.details.consentRequired) return undefined
    const consent = this.findSelf()?.consent
    return consent === 'given' ? undefined : consent ?? 'needed'
  }

  transcriptionAllowed(): boolean {
    return this.details.transcriptionAllowed
  }

  // Microsofts Transkriptions-Bot (nur bekannte MRIs) mit Adresse für Befehle: der Endpunkt, der gerade transkribiert,
  // sonst der zuletzt beigetretene
  transcriptBot(): TranscriptBot | undefined {
    const eps = [...this.people.values()]
      .filter((p) => TRANSCRIPT_BOTS.has(p.id.toLowerCase()))
      .flatMap((p) => p.endpoints.filter((e) => e.commandUrl && e.participantId).map((e) => ({ mri: p.id, e })))
      .sort((a, b) => Number(b.e.transcript === 'Active') - Number(a.e.transcript === 'Active') || (b.e.joinTime ?? '').localeCompare(a.e.joinTime ?? ''))
    const top = eps[0]
    return top && { mri: top.mri, participantId: top.e.participantId!, commandUrl: top.e.commandUrl!, state: top.e.transcript ?? 'Inactive' }
  }

  // Läuft eine Aufnahme oder Transkription? Aus den Endpunkt-Metadaten der Aufnahme-Bots.
  recording(): RecordingState {
    const all = [...this.people.values()].flatMap((p) => p.endpoints.map((e) => e.processing))
    return { recording: all.some((r) => r.recording), transcribing: all.some((r) => r.transcribing), compliance: all.some((r) => r.compliance) }
  }

  private selfKey(): string {
    return this.selfMri.toLowerCase()
  }

  private findSelf(): RosterParticipant | undefined {
    return this.people.get(this.selfKey())
  }

  // Version gleich oder älter als bekannt: Teams verwirft den Eintrag
  private isStale(key: string, version: number | undefined): boolean {
    if (!version) return false
    const known = this.tombstones.get(key) ?? this.versions.get(key)
    return known !== undefined && version <= known
  }

  private remove(key: string, version: number | undefined): boolean {
    const had = this.people.delete(key)
    this.tombstones.set(key, version ?? 0)
    this.versions.delete(key)
    return had
  }

  private upsert(rawKey: string, raw: RawParticipant): boolean {
    const key = rawKey.toLowerCase()
    const next = toParticipant(rawKey, raw, key === this.selfKey())
    if (!next) return this.people.delete(key)
    const prev = this.people.get(key)
    this.people.set(key, next)
    // Eine neue Version ohne sonstige Änderung zählt nicht als Änderung
    return !prev || !same(prev, next)
  }

  private applyRoster(json: unknown, full: boolean): boolean {
    const r = obj<RawRoster>(json)
    if (!r) return false
    // Ohne type wie ein Delta behandeln; Teams verwirft so einen Roster
    const type = r.type ?? 'Delta'
    if (type !== 'Delta' && type !== 'MultiPartyEndpoint') return false
    const seq = num(r.sequenceNumber) ?? this.lastSeq
    const parts = obj(r.participants)
    let changed = false

    if (type === 'Delta') {
      // Älter als die letzte volle Liste: verwerfen
      if (seq < this.lastFullSeq) return false
      if (full) {
        // Wer in der vollen Liste fehlt, ist weg, außer ein neueres Delta kennt ihn schon
        const listed = new Set(Object.keys(parts ?? {}).map((k) => k.toLowerCase()))
        for (const key of [...this.people.keys()]) {
          if (key !== this.selfKey() && !listed.has(key) && !this.isStale(key, seq)) changed = this.remove(key, seq) || changed
        }
        this.lastFullSeq = seq
      } else if (!parts) return false
      for (const [rawKey, value] of Object.entries(parts ?? {})) {
        const p = obj<RawParticipant>(value)
        if (!p) continue
        const key = rawKey.toLowerCase()
        const version = num(p.version)
        if (this.isStale(key, version)) continue
        if (p.state === 'inactive') {
          changed = this.remove(key, version) || changed
        } else {
          changed = this.upsert(rawKey, p) || changed
          this.tombstones.delete(key)
          this.versions.set(key, version ?? 0)
        }
      }
    } else {
      // Ältere Form ohne state und version: immer die ganze Liste
      if (seq < this.lastSeq) return false
      const keys = new Set<string>()
      for (const [rawKey, value] of Object.entries(parts ?? {})) {
        const p = obj<RawParticipant>(value)
        if (!p) continue
        keys.add(rawKey.toLowerCase())
        changed = this.upsert(rawKey, p) || changed
      }
      for (const key of [...this.people.keys()]) {
        if (key !== this.selfKey() && !keys.has(key)) changed = this.remove(key, seq) || changed
      }
    }

    this.lastSeq = Math.max(this.lastSeq, seq)
    return changed
  }
}

// ---- Bodies für die Aktions-URLs der Unterhaltung ----

// Absender, wie Teams ihn in jede Anfrage schreibt
export interface CallFrom {
  id: string // eigene MRI
  displayName?: string
  endpointId: string
  participantId: string // Call-Leg-ID
  languageId?: string
}

function from(f: CallFrom) {
  return { id: f.id, displayName: f.displayName, endpointId: f.endpointId, participantId: f.participantId, languageId: f.languageId }
}

// Hand heben: POST links.publishState. sequenceNumber: eigener Zähler je Anruf, beginnt bei 1, gemeinsam mit
// removeState. Die Antwort enthält publishStateResponse.stateId, die auch im Roster als handStateId auftaucht.
export function publishHandBody(f: CallFrom, sequenceNumber: number) {
  return { from: from(f), publishedState: { content: {}, level: 'user', stateType: STATE_RAISE_HANDS, sequenceNumber } }
}

// Zustimmung zur Aufzeichnung geben oder ablehnen: POST links.publishState, Zähler wie beim Hand heben
export function consentBody(f: CallFrom, sequenceNumber: number, given: boolean) {
  return { from: from(f), publishedState: { content: {}, level: 'user', stateType: given ? STATE_CONSENT : STATE_DENY_CONSENT, sequenceNumber } }
}

// Hand senken, eigene oder (als Organisator) die eines anderen: POST links.removeState
export function removeHandBody(f: CallFrom, sequenceNumber: number, stateId: string) {
  return { from: from(f), sequenceNumber, scope: 'specified', stateIds: [stateId] }
}

// POST links.sendMessage mit einer Reaktion an alle. name: like, heart, laugh, surprised, applause …
// Den Rückruf /conversation/sendMessageStatus/ lässt Teams bei Reaktionen je nach Konfiguration weg, hier immer.
export function reactionBody(f: CallFrom, opts: { name: string; operationId: string }) {
  const message = {
    operationId: opts.operationId,
    payload: { values: [{ id: opts.name, name: opts.name, count: 1, attributes: {} }] },
    scope: 'all',
    to: [],
    type: 'Reaction'
  }
  return { from: { ...from(f), languageId: f.languageId ?? '' }, messageContent: [message] }
}

// POST links.admit: Personen aus dem Wartebereich einlassen. Teams schickt je Person eine Anfrage.
// Rückrufe /conversation/admitParticipantSuccess/ und …Failure/; eingelassen ist, wer danach im Roster im Anruf steht.
export function admitBody(f: CallFrom, people: { id: string; displayName?: string }[], links: { admitSuccess: string; admitFailure: string }) {
  return {
    participants: { from: from(f), to: people.map((p) => ({ id: p.id, displayName: p.displayName })) },
    links: { admitFailure: links.admitFailure, admitSuccess: links.admitSuccess }
  }
}

// POST links.mute: andere stummschalten, bestimmte MRIs oder 'all' (alle außer einem selbst)
export function muteOthersBody(f: CallFrom, who: string[] | 'all') {
  return {
    from: from(f),
    scope: who === 'all' ? 'all' : 'specified',
    muteParticipants: who === 'all' ? [] : who.map((id) => ({ id })),
    mediaTypes: ['audio']
  }
}
