// Teilnehmerliste und Gesprächszustand eines Teams-Anrufs. Gespeist aus dem JSON, das der Anrufdienst
// schickt: volle Liste als "roster" in der Antwort auf Start oder Beitritt, Deltas an
// /conversation/rosterUpdate/, dazu /conversation/conversationUpdate/ und /conversation/localParticipantUpdate/.
// Das Verhalten folgt dem Browser-Anrufcode von Teams (Roster-Verwaltung und Umwandlung der Roster-Teilnehmer),
// ohne Netzwerk und ohne Electron, damit Hauptprozess und Tests dieselben Regeln nutzen.
//
// Aufbau eines Rosters, wie ihn der Dienst schickt:
//   { type: 'Delta' | 'MultiPartyEndpoint', sequenceNumber, participantCounts?, participants: {
//       [mri]: { state: 'active' | 'inactive', version, role?, meetingRole?, publishedStates?: [...],
//         details: { id, displayName, tenantId, participantType? },
//         endpoints: { [endpointId]: { participantId, endpointCapabilities?, endpointState?: { state: { isMuted } },
//           endpointMetadata?, publishedStates?, mappedTo?, mappedParticipant?, stream?, streamLobby?,
//           call?: { mediaStreams: [{ type, sourceId, direction, label?, serverMuted? }] },
//           lobby?: { mediaStreams } } } } } }

// Medienstrom eines Endpunkts. direction aus Sicht des Teilnehmers: sendrecv und sendonly heißen "sendet gerade".
export interface RosterMediaStream {
  type: string // audio, audio-teleconferencing, video, applicationsharing-video, data …
  sourceId: number // MSI, für Videoanfragen über den Datenkanal und für Sprecherhinweise
  direction: string
  label?: string
  serverMuted: boolean
}

export interface RosterEndpoint {
  endpointId: string
  participantId?: string // Call-Leg-ID des Endpunkts
  inCall: boolean
  inLobby: boolean
  stream?: { lobby: boolean; serverMuted: boolean } // Zuschauer per Stream (Town Hall), nicht in Echtzeit
  mappedTo?: string // virtueller Endpunkt, Teams lässt ihn bei Strömen und Stummschaltung weg
  endpointType?: string
  capabilities: number // endpointCapabilities-Bitmaske, 0 wenn unbekannt
  selfMuted: boolean // endpointState.state.isMuted, vom Teilnehmer selbst gesetzt
  mediaStreams: RosterMediaStream[]
  metadata?: Record<string, any>
}

// Veröffentlichter Zustand (Handzeichen, Spotlight, Einwilligung zur Aufnahme …). endpointId nur bei Zuständen auf Endpunkt-Ebene.
export interface PublishedState {
  stateType: string
  stateId?: string
  content?: unknown
  typeRank?: number
  endpointId?: string
}

export interface RosterParticipant {
  id: string // MRI
  displayName?: string
  tenantId?: string
  role?: string
  meetingRole?: string // organizer, coorganizer, presenter, attendee
  participantType?: string
  version: number
  endpoints: RosterEndpoint[]
  inLobby: boolean // wartet im Wartebereich, kein Endpunkt im Anruf
  hidden: boolean // Bots wie der Aufnahme-Bot, Teams zeigt sie nicht
  handRaised: boolean
  handRank?: number // Reihenfolge der Handzeichen (typeRank)
  handStateId?: string // nötig, um die Hand wieder zu senken
  spotlighted: boolean
  serverMuted: boolean // von anderen stummgeschaltet
  muted: boolean // jeder Endpunkt stumm, selbst oder vom Server
  hasVideo: boolean
  sharing: boolean
  audioSourceIds: number[]
  videoSourceIds: number[] // nur Quellen, die gerade senden, in Teams' Reihenfolge
  sharingSourceIds: number[]
  publishedStates: PublishedState[]
}

export interface RosterSelf {
  inLobby: boolean
  inCall: boolean
  serverMuted: boolean
  role?: string
  meetingRole?: string
  handRaised: boolean
  handStateId?: string
  publishedStates: PublishedState[]
}

export interface ParticipantCounts {
  totalParticipants?: number
  lobbyParticipants?: number
  [key: string]: number | undefined
}

export interface ConversationState {
  isMultiParty?: boolean
  isHostless?: boolean
  conversationType?: string
  subject?: string
  threadId?: string
  messageId?: string
  // Aktions-URLs (admit, admitAll, mute, publishState, removeState, sendMessage, leave …) und conversationController
  links: Record<string, string>
  meetingStates?: Record<string, unknown>
  complianceBannerText?: string
  breakoutDetails?: Record<string, unknown>
}

export interface RecordingState {
  recording: boolean
  transcribing: boolean
  compliance: boolean // Compliance-Aufnahme durch einen Richtlinien-Bot
  complianceBannerText?: string
}

const STATE_RAISE_HANDS = 'raiseHands'
const STATE_SPOTLIGHT = 'spotlight'
const SENDING = new Set(['sendrecv', 'sendonly'])

function obj(v: unknown): Record<string, any> | undefined {
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v)
    } catch {
      return undefined
    }
  }
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : undefined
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

// Teams sortiert Ströme so: sendende zuerst, dann absteigend nach sourceId
function compareStreams(a: RosterMediaStream, b: RosterMediaStream): number {
  const sa = SENDING.has(a.direction)
  const sb = SENDING.has(b.direction)
  if (sa !== sb) return sa ? -1 : 1
  return b.sourceId - a.sourceId
}

function toStreams(list: unknown): RosterMediaStream[] {
  if (!Array.isArray(list)) return []
  const out: RosterMediaStream[] = []
  for (const s of list) {
    const m = obj(s)
    const sourceId = num(m?.sourceId) ?? (typeof m?.sourceId === 'string' ? Number(m.sourceId) : NaN)
    if (!m || !str(m.type) || !Number.isFinite(sourceId)) continue
    out.push({ type: m.type, sourceId, direction: str(m.direction) ?? 'recvonly', label: str(m.label), serverMuted: m.serverMuted === true })
  }
  return out
}

function toStates(list: unknown, endpointId?: string): PublishedState[] {
  if (!Array.isArray(list)) return []
  const out: PublishedState[] = []
  for (const s of list) {
    const m = obj(s)
    if (!m || !str(m.stateType)) continue
    const content = typeof m.content === 'string' ? (obj(m.content) ?? m.content) : m.content
    out.push({ stateType: m.stateType, stateId: str(m.stateId), content, typeRank: num(m.typeRank), ...(endpointId ? { endpointId } : {}) })
  }
  return out
}

function toEndpoint(endpointId: string, raw: unknown): RosterEndpoint | undefined {
  const e = obj(raw)
  if (!e) return undefined
  // Wie Teams: Ströme aus call, ein lobby-Eintrag überschreibt sie, ein mappedParticipant ebenso
  let streams: unknown = e.call ? e.call.mediaStreams : undefined
  if (e.lobby) streams = e.lobby.mediaStreams
  if (e.mappedParticipant) streams = e.mappedParticipant.mediaStreams
  const stream = obj(e.stream) ?? obj(e.streamLobby)
  return {
    endpointId,
    participantId: str(e.participantId),
    inCall: !!e.call,
    inLobby: !!e.lobby,
    ...(stream ? { stream: { lobby: !e.stream, serverMuted: stream.serverMuted === true } } : {}),
    mappedTo: str(e.mappedTo),
    endpointType: str(e.endpointType),
    capabilities: num(e.endpointCapabilities) ?? 0,
    selfMuted: obj(e.endpointState)?.state?.isMuted === true,
    mediaStreams: toStreams(streams),
    metadata: obj(e.endpointMetadata)
  }
}

// Port von Participant.fromRoster: ohne Endpunkt im Anruf, im Wartebereich, abgebildet oder als Stream
// ist der Teilnehmer nicht da. Teams überspringt ihn dann; hier fällt er aus der Liste.
function toParticipant(key: string, raw: Record<string, any>, force: boolean): RosterParticipant | undefined {
  const details = obj(raw.details) ?? {}
  const endpointsRaw = obj(raw.endpoints) ?? {}
  const endpoints: RosterEndpoint[] = []
  for (const [endpointId, e] of Object.entries(endpointsRaw)) {
    const ep = toEndpoint(endpointId, e)
    if (ep) endpoints.push(ep)
  }
  const hasCall = endpoints.some((e) => e.inCall)
  const hasLobby = endpoints.some((e) => e.inLobby)
  const hasMapped = Object.values(endpointsRaw).some((e) => !!obj(e)?.mappedParticipant)
  const hasStream = endpoints.some((e) => e.stream)
  if (!hasCall && !hasLobby && !hasMapped && !hasStream && !force) return undefined

  const publishedStates = toStates(raw.publishedStates)
  for (const ep of endpoints) publishedStates.push(...toStates(obj(endpointsRaw[ep.endpointId])?.publishedStates, ep.endpointId))
  // Handzeichen und Spotlight liegen auf Teilnehmer-Ebene (level "user")
  const hand = publishedStates.find((s) => !s.endpointId && s.stateType === STATE_RAISE_HANDS && s.stateId)
  const spotlighted = publishedStates.some((s) => !s.endpointId && s.stateType === STATE_SPOTLIGHT && !obj(s.content)?.isScreenShareSpotlighted)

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

  return {
    id: str(details.id) ?? key,
    displayName: str(details.displayName),
    tenantId: str(details.tenantId),
    role: str(raw.role),
    meetingRole: str(raw.meetingRole),
    participantType: str(details.participantType),
    version: num(raw.version) ?? 0,
    endpoints,
    inLobby: hasLobby && !hasCall,
    hidden: endpoints.some((e) => e.metadata?.__platform?.ui?.hidden === true),
    handRaised: !!hand,
    handRank: hand?.typeRank,
    handStateId: hand?.stateId,
    spotlighted,
    serverMuted: real.some((e) => e.mediaStreams.some((s) => s.type === 'audio' && s.serverMuted)),
    muted,
    hasVideo: video.length > 0,
    sharing: sharing.length > 0,
    audioSourceIds: audio.map((s) => s.sourceId),
    videoSourceIds: video.map((s) => s.sourceId),
    sharingSourceIds: sharing.map((s) => s.sourceId),
    publishedStates
  }
}

export interface RosterOptions {
  selfMri: string
  selfParticipantId?: string // Call-Leg-ID des eigenen Endpunkts
  selfEndpointId?: string
}

export class Roster {
  private selfMri: string
  private selfParticipantId?: string
  private selfEndpointId?: string
  private people = new Map<string, RosterParticipant>() // Schlüssel: MRI in Kleinbuchstaben
  private lastSeq = -1
  private lastFullSeq = -1
  private tombstones = new Map<string, number>() // Version beim Entfernen
  private versions = new Map<string, number>() // letzte Version aktiver Teilnehmer
  private counts?: ParticipantCounts
  private convSeq = -1
  private localSeq = 0
  private conv: ConversationState = { links: {} }

  constructor(opts: RosterOptions) {
    this.selfMri = opts.selfMri
    this.selfParticipantId = opts.selfParticipantId
    this.selfEndpointId = opts.selfEndpointId
  }

  // Eigene IDs nachtragen, sobald die Signalisierung sie kennt
  setSelf(ids: { participantId?: string; endpointId?: string }): void {
    if (ids.participantId) this.selfParticipantId = ids.participantId
    if (ids.endpointId) this.selfEndpointId = ids.endpointId
  }

  // Volle Liste aus einer Antwort (Start, Beitritt, Keepalive). Nimmt das roster-Objekt oder die ganze Antwort.
  applyFull(json: unknown): boolean {
    const b = obj(json)
    if (!b) return false
    return this.applyRoster(b.participants === undefined && b.roster !== undefined ? b.roster : b, true)
  }

  // Body von /conversation/rosterUpdate/
  applyDelta(json: unknown): boolean {
    return this.applyRoster(json, false)
  }

  // Body von /conversation/conversationUpdate/ oder die Antwort auf Start/Beitritt. Ein enthaltenes roster gilt als volle Liste.
  applyConversationUpdate(json: unknown): boolean {
    const b = obj(json)
    if (!b) return false
    let changed = false
    const seq = (num(b.sequenceNumber) ?? -1) >= 0 ? (b.sequenceNumber as number) : -1
    if (seq >= this.convSeq) {
      this.convSeq = seq
      const before = JSON.stringify(this.conv)
      const next: ConversationState = { ...this.conv }
      const links = obj(b.links)
      if (links) {
        next.links = {}
        for (const [k, v] of Object.entries(links)) if (typeof v === 'string') next.links[k] = v
        if (typeof b.conversationController === 'string') next.links.conversationController = b.conversationController
      }
      next.subject = str(b.subject)
      const state = obj(b.state)
      if (state) {
        next.isMultiParty = !!state.isMultiParty
        next.isHostless = !!state.isHostless
        next.conversationType = str(state.conversationType)
      }
      const chat = obj(obj(b.activeModalities)?.groupChat)
      if (chat) {
        next.threadId = str(chat.threadId)
        next.messageId = str(chat.messageId)
      }
      // Teams übernimmt meetingStates bei jedem Update, auch wenn sie fehlen
      next.meetingStates = obj(b.meetingStates)
      const compliance = obj(b.complianceRecordingContent)
      if (compliance) next.complianceBannerText = str(obj(compliance.customBannerContent)?.customBannerText)
      this.conv = next
      changed = JSON.stringify(next) !== before
    }
    // Beim Abonnieren kommt der eigene Teilnehmer getrennt, solange er nicht im Roster stand
    const subSelf = obj(obj(b.subscriptionDetails)?.selfParticipant)
    if (subSelf && !this.findSelf()) changed = this.upsert(str(obj(subSelf.details)?.id) ?? this.selfMri, subSelf) || changed
    if (b.roster !== undefined) changed = this.applyRoster(b.roster, true) || changed
    return changed
  }

  // Body von /conversation/localParticipantUpdate/. Teams liest daraus nur breakoutDetails (und einen Hinweis für Stream-Zuschauer).
  applyLocalParticipantUpdate(json: unknown): boolean {
    const b = obj(json)
    if (!b) return false
    const seq = num(b.sequenceNumber)
    // Teams vergleicht mit einem Zähler, den es nie erhöht; hier zählt die zuletzt gesehene Nummer
    if (seq && seq < this.localSeq) return false
    if (seq) this.localSeq = seq
    const next = obj(b.breakoutDetails) ?? {}
    if (same(next, this.conv.breakoutDetails)) return false
    this.conv = { ...this.conv, breakoutDetails: next }
    return true
  }

  // Alle anderen Teilnehmer: ohne einen selbst, ohne versteckte Bots, mit dem Wartebereich
  participants(opts: { includeHidden?: boolean } = {}): RosterParticipant[] {
    const self = this.selfKey()
    return [...this.people.entries()].filter(([k, p]) => k !== self && (opts.includeHidden || !p.hidden)).map(([, p]) => p)
  }

  participant(mri: string): RosterParticipant | undefined {
    return this.people.get(mri.toLowerCase())
  }

  // Wer im Wartebereich auf Einlass wartet
  lobby(): RosterParticipant[] {
    return this.participants().filter((p) => p.inLobby)
  }

  // Teilnehmer, zu dem eine Quelle (MSI) gehört, etwa für Sprecherhinweise
  bySourceId(sourceId: number): RosterParticipant | undefined {
    for (const p of this.people.values()) {
      if (p.endpoints.some((e) => e.mediaStreams.some((s) => s.sourceId === sourceId))) return p
    }
    return undefined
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
    return {
      inLobby,
      inCall,
      serverMuted,
      role: p.role,
      meetingRole: p.meetingRole,
      handRaised: p.handRaised,
      handStateId: p.handStateId,
      publishedStates: p.publishedStates
    }
  }

  // Läuft eine Aufnahme oder Transkription? Aus den Endpunkt-Metadaten der Aufnahme-Bots.
  recording(): RecordingState {
    let recording = false
    let transcribing = false
    let compliance = false
    for (const p of this.people.values()) {
      for (const e of p.endpoints) {
        const modes = obj(e.metadata?.processingModes)
        if (obj(modes?.recording)?.state === 'Active') recording = true
        if (obj(modes?.realTimeTranscript)?.state === 'Active') transcribing = true
        if (e.metadata?.__platform?.recording?.compliance?.state === 'Active') compliance = true
      }
    }
    return { recording, transcribing, compliance, complianceBannerText: this.conv.complianceBannerText }
  }

  conversation(): ConversationState {
    return { ...this.conv, links: { ...this.conv.links } }
  }

  participantCounts(): ParticipantCounts | undefined {
    return this.counts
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
    const tomb = this.tombstones.get(key)
    if (tomb !== undefined) return version <= tomb
    const known = this.versions.get(key)
    if (known !== undefined) return version <= known
    return false
  }

  private remove(key: string, version: number | undefined): boolean {
    const had = this.people.delete(key)
    this.tombstones.set(key, version ?? 0)
    this.versions.delete(key)
    return had
  }

  private upsert(rawKey: string, raw: Record<string, any>): boolean {
    const key = rawKey.toLowerCase()
    const isSelf = key === this.selfKey()
    const next = toParticipant(rawKey, raw, isSelf)
    if (!next) return this.people.delete(key)
    const prev = this.people.get(key)
    this.people.set(key, next)
    // Eine neue Version ohne sonstige Änderung zählt nicht als Änderung
    return !prev || !same({ ...prev, version: 0 }, { ...next, version: 0 })
  }

  private applyRoster(json: unknown, full: boolean): boolean {
    const r = obj(json)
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
        for (const key of [...this.people.keys()]) {
          if (key === this.selfKey()) continue
          const inList = parts && Object.keys(parts).some((k) => k.toLowerCase() === key)
          if (!inList && !this.isStale(key, seq)) changed = this.remove(key, seq) || changed
        }
        this.lastFullSeq = seq
      } else if (!parts) return false
      for (const [rawKey, value] of Object.entries(parts ?? {})) {
        const p = obj(value)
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
        const p = obj(value)
        if (!p) continue
        keys.add(rawKey.toLowerCase())
        changed = this.upsert(rawKey, p) || changed
      }
      for (const key of [...this.people.keys()]) {
        if (key !== this.selfKey() && !keys.has(key)) changed = this.remove(key, seq) || changed
      }
      changed = this.setCounts(r.participantCounts) || changed
    }

    if (seq > this.lastSeq) {
      changed = this.setCounts(r.participantCounts) || changed
      this.lastSeq = seq
    }
    return changed
  }

  private setCounts(raw: unknown): boolean {
    const c = obj(raw)
    if (!c) return false
    const next: ParticipantCounts = {}
    for (const [k, v] of Object.entries(c)) if (typeof v === 'number') next[k] = v
    if (same(next, this.counts)) return false
    this.counts = next
    return true
  }
}

// ---- Bodies für die Aktions-URLs aus conversation().links ----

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

// POST links.publishState. sequenceNumber: eigener Zähler je Anruf, beginnt bei 1, gemeinsam mit removeState.
// to: Ziel-MRIs (etwa Spotlight auf andere), forEveryone: für alle (scope "all").
export function publishStateBody(
  f: CallFrom,
  opts: { stateType: string; sequenceNumber: number; content?: unknown; level?: 'user' | 'endpoint'; to?: string[]; forEveryone?: boolean }
) {
  const body: Record<string, unknown> = {
    from: from(f),
    publishedState: { content: opts.content ?? {}, level: opts.level ?? 'user', stateType: opts.stateType, sequenceNumber: opts.sequenceNumber }
  }
  if (opts.to?.length) {
    body.scope = 'specified'
    body.to = opts.to.map((id) => ({ id }))
  } else if (opts.forEveryone) body.scope = 'all'
  return body
}

// POST links.removeState für bestimmte Zustände (stateId aus der publishState-Antwort oder aus dem Roster)
export function removeStateBody(f: CallFrom, sequenceNumber: number, stateIds: string[]) {
  return { from: from(f), sequenceNumber, scope: 'specified', stateIds }
}

// Hand heben. Die Antwort enthält publishStateResponse.stateId, die auch im Roster als handStateId auftaucht.
export function publishHandBody(f: CallFrom, sequenceNumber: number, skinTone?: string) {
  return publishStateBody(f, { stateType: STATE_RAISE_HANDS, sequenceNumber, content: skinTone ? { skinTone } : {} })
}

// Hand senken, eigene oder (als Organisator) die eines anderen
export function removeHandBody(f: CallFrom, sequenceNumber: number, stateId: string) {
  return removeStateBody(f, sequenceNumber, [stateId])
}

// Alle Hände senken (Organisator)
export function lowerAllHandsBody(f: CallFrom, sequenceNumber: number) {
  return { from: from(f), sequenceNumber, scope: 'all', stateType: STATE_RAISE_HANDS }
}

// POST links.sendMessage mit einer Reaktion an alle. name: like, heart, laugh, surprised, applause …
// statusUrl: Rückruf /conversation/sendMessageStatus/; Teams lässt ihn bei Reaktionen je nach Konfiguration weg.
export function reactionBody(f: CallFrom, opts: { name: string; operationId: string; id?: string; skinTone?: string; statusUrl?: string }) {
  const message: Record<string, unknown> = {
    operationId: opts.operationId,
    payload: { values: [{ id: opts.id ?? opts.name, name: opts.name, count: 1, attributes: opts.skinTone ? { skinTone: opts.skinTone } : {} }] },
    scope: 'all',
    to: [],
    type: 'Reaction'
  }
  if (opts.statusUrl) message.links = { sendMessageStatus: opts.statusUrl }
  return { from: { ...from(f), languageId: f.languageId ?? '' }, messageContent: [message] }
}

// POST links.admit: Personen aus dem Wartebereich einlassen. Teams schickt je Person eine Anfrage.
// Rückrufe /conversation/admitParticipantSuccess/ und …Failure/; eingelassen ist, wer danach im Roster im Anruf steht.
export function admitBody(
  f: CallFrom,
  people: { id: string; displayName?: string }[],
  links: { admitSuccess: string; admitFailure: string },
  causeId?: string
) {
  return {
    participants: { from: from(f), to: people.map((p) => ({ id: p.id, displayName: p.displayName })) },
    links: { admitFailure: links.admitFailure, admitSuccess: links.admitSuccess },
    ...(causeId ? { debugContent: { causeId } } : {})
  }
}

// POST links.admitAll: alle einlassen, Ergebnis an /conversation/admitAllStatus/
export function admitAllBody(f: CallFrom, operationId: string, statusUrl: string) {
  return { participants: { from: from(f) }, links: { admitAllStatus: statusUrl }, operationId, debugContent: { causeId: operationId } }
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
