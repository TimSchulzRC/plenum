// Bausteine des Anrufprotokolls der Teams-Web-App („NGC“): Rückruf-Adressen, Kopfzeilen und die Körper der
// Anfragen an den Anrufdienst. Rein und ohne Electron, damit die Tests sie direkt laden.
//
// Jede Antwort des Dienstes nennt die Adressen für die nächsten Schritte (links.*), Plenum baut keine selbst.
// Umgekehrt nennt Plenum dem Dienst Rückruf-Adressen auf seiner Trouter-Verbindung:
// <surl>callAgent/<Sitzung>/<8 Hex>/<Pfad>. Was dort ankommt, ordnet der Körper zu (callAcceptance, callEnd …)
// oder, wo der fehlt, der Pfad (rosterUpdate, conversationUpdate …).
//
// JSON des Dienstes ist ungeprüft: In den Typen dafür steht unknown, wo der Code den Wert prüft, und der
// erwartete Typ, wo er ihn unverändert weiterreicht.
import { inflateRawSync, inflateSync } from 'node:zlib'
import { randomBytes, randomUUID } from 'node:crypto'

const NGC_CONTENT_TYPE = 'application/sdp-ngc-1.0'
export const DEFAULT_CONVERSATION_SERVICE = 'https://api.flightproxy.teams.microsoft.com/api/v2/epconv/'
// Version des Anruf-Stacks der Web-App (Kennung im X-Microsoft-Skype-Client)
const TS_CALLING_VERSION = '2026.42.01.12'

// Rückrufe zum Anruf (callInvitation, callAcceptance, mediaNegotiation)
const CALL_PATHS = {
  mediaAcknowledgement: '/call/mediaAcknowledgement/',
  rejection: '/call/rejection/',
  mediaRenegotiation: '/call/mediaRenegotiation/',
  replacement: '/call/replacement/',
  progress: '/call/progress/',
  mediaAnswer: '/call/mediaAnswer/',
  redirection: '/call/redirection/',
  balanceUpdate: '/call/balanceUpdate/',
  acceptance: '/call/acceptance/',
  controlVideoStreaming: '/call/controlVideoStreaming/',
  csrcInfo: '/call/csrcInfo/',
  end: '/call/end/',
  retargetCompletion: '/call/retargetCompletion/',
  transfer: '/call/transfer/',
  updateMediaDescriptions: '/call/updateMediaDescriptions'
} as const

// Rückrufe zur Unterhaltung (Roster, Zustand, Nachrichten). Der Keepalive der Unterhaltung nennt sie alle.
export const CONVERSATION_PATHS = {
  conversationEnd: '/conversation/conversationEnd/',
  conversationUpdate: '/conversation/conversationUpdate/',
  localParticipantUpdate: '/conversation/localParticipantUpdate/',
  rosterUpdate: '/conversation/rosterUpdate/',
  addParticipantSuccess: '/conversation/addParticipantSuccess/',
  addParticipantFailure: '/conversation/addParticipantFailure/',
  admitParticipantSuccess: '/conversation/admitParticipantSuccess/',
  admitParticipantFailure: '/conversation/admitParticipantFailure/',
  admitAllStatus: '/conversation/admitAllStatus/',
  removeParticipantSuccess: '/conversation/removeParticipantSuccess/',
  removeParticipantFailure: '/conversation/removeParticipantFailure/',
  addModalitySuccess: '/conversation/addModalitySuccess/',
  addModalityFailure: '/conversation/addModalityFailure/',
  confirmUnmute: '/conversation/confirmUnmute/',
  unmuteSuccess: '/conversation/unmuteSuccess/',
  unmuteFailure: '/conversation/unmuteFailure/',
  receiveMessage: '/conversation/receiveMessage/',
  sendMessageStatus: '/conversation/sendMessageStatus/',
  updateMeetingStatesStatus: '/conversation/updateMeetingStatesStatus/',
  muteUnmuteAsync: '/conversation/muteUnmuteAsync/'
} as const
type ConversationPath = keyof typeof CONVERSATION_PATHS

// Welche Rückrufe welche Anfrage nennt, wie in der Web-App
const START_CONVERSATION_LINKS = ['conversationEnd', 'conversationUpdate', 'localParticipantUpdate', 'addParticipantSuccess', 'addParticipantFailure', 'addModalitySuccess', 'addModalityFailure', 'confirmUnmute', 'receiveMessage'] as const
const JOIN_CONVERSATION_LINKS = ['conversationEnd', 'conversationUpdate', 'localParticipantUpdate', 'addParticipantSuccess', 'addParticipantFailure', 'receiveMessage'] as const
const INVITATION_LINKS = ['progress', 'mediaAnswer', 'acceptance', 'redirection', 'end'] as const
const ACCEPTED_CALL_LINKS = ['mediaRenegotiation', 'transfer', 'replacement', 'balanceUpdate', 'retargetCompletion', 'controlVideoStreaming', 'updateMediaDescriptions'] as const
const MEDIA_CONTROLLER_LINKS = ['controlVideoStreaming', 'csrcInfo'] as const

// Fähigkeiten dieses Endpunkts, wie die Web-App sie meldet: 1 Gruppenvideo, 2 Bildschirmfreigabe über den
// Dienst, 4 Gruppenanrufe ohne Gastgeber, 32 bei Konflikt automatisch beitreten, 64 Stummschalten durch den
// Dienst, 128 komprimierte Rückrufe, 1024 immer gesetzt
const ENDPOINT_CAPABILITIES = 1 | 2 | 4 | 32 | 64 | 128 | 1024

export const CALL_TIMEOUTS = {
  outgoingSetup: 90_000,
  incomingSetup: 75_000,
  mediaAnswer: 35_000,
  conversationKeepAlive: 2_700_000
}

export interface LocalParticipant {
  id: string
  displayName?: string
  endpointId: string
  participantId: string
  languageId: string
}

export type Modality = 'Audio' | 'Video' | 'ScreenSharer' | 'ScreenViewer'

interface Recipient {
  id: string
  displayName?: string
}

export function newId(): string {
  return randomUUID()
}

function randomHex8(): string {
  return randomBytes(4).toString('hex')
}

// Rückruf-Adresse. Jede bekommt eigene 8 Hex-Zeichen wie in der Web-App.
export function callbackUrl(surl: string, sessionId: string, path: string, rand = randomHex8()): string {
  const base = surl.endsWith('/') ? surl : `${surl}/`
  return `${base}callAgent/${sessionId}/${rand}${path}`
}

const PATHS = { ...CALL_PATHS, ...CONVERSATION_PATHS }

function linkSet<K extends keyof typeof PATHS>(surl: string, sessionId: string, keys: readonly K[]): Record<K, string> {
  return Object.fromEntries(keys.map((k) => [k, callbackUrl(surl, sessionId, PATHS[k])])) as Record<K, string>
}

function roster(surl: string, sessionId: string) {
  return { type: 'Delta', rosterUpdate: callbackUrl(surl, sessionId, CONVERSATION_PATHS.rosterUpdate) }
}

// Sitzung einer Rückruf-Adresse: …/callAgent/<Sitzung>/<8 Hex>/…
export function sessionOfUrl(url: string | undefined): string | undefined {
  const m = url ? /\/callAgent\/([^/?#]+)\//i.exec(url) : null
  if (!m) return undefined
  try {
    return decodeURIComponent(m[1])
  } catch {
    return undefined
  }
}

// Welcher Rückruf? Zuerst der Schlüssel im Körper, sonst der Pfad.
const BODY_KEYS = [
  'callNotification',
  'mediaAnswer',
  'mediaAcknowledgement',
  'callAcceptance',
  'callEnd',
  'callProgress',
  'callAcceptanceAcknowledgement',
  'mediaNegotiation',
  'mediaNegotiationFailure',
  'retargetCompleted',
  'conversationEnd',
  'mediaOfferReady'
] as const
export type CallbackKind = (typeof BODY_KEYS)[number] | ConversationPath | (typeof MEDIA_CONTROLLER_LINKS)[number] | 'unknown'

export function callbackKind(url: string | undefined, body: unknown): CallbackKind {
  const key = body && typeof body === 'object' ? BODY_KEYS.find((k) => k in body) : undefined
  if (key) return key
  const path = (url ?? '').split('?')[0]
  // Bestätigung einer Antwort, auch ohne Schlüssel im Körper (Teams liest dann body.links)
  if (path.endsWith(CALL_PATHS.mediaAcknowledgement)) return 'mediaAcknowledgement'
  const conversation = (Object.keys(CONVERSATION_PATHS) as ConversationPath[]).find((k) => path.endsWith(CONVERSATION_PATHS[k]))
  return conversation ?? MEDIA_CONTROLLER_LINKS.find((k) => path.endsWith(CALL_PATHS[k])) ?? 'unknown'
}

// Kennung im X-Microsoft-Skype-Client: SkypeSpaces/<Version>/os=…; osVer=…; deviceType=…; browser=…; browserVer=…/TsCallingVersion=…
export function clientInformation(clientVersion: string, opts: { os: string; osVer: string; browserVer: string }): string {
  return `SkypeSpaces/${clientVersion}/os=${opts.os}; osVer=${opts.osVer}; deviceType=Computer; browser=chrome; browserVer=${opts.browserVer}/TsCallingVersion=${TS_CALLING_VERSION}`
}

// Kopfzeilen einer Anfrage an den Anrufdienst. callId geht als Chain-ID mit, jede Anfrage hat eine eigene Message-ID.
export function requestHeaders(opts: { skypeToken: string; callId: string; client: string; json?: boolean }): Record<string, string> {
  const h: Record<string, string> = {
    'X-Skypetoken': opts.skypeToken,
    'X-Microsoft-Skype-Chain-ID': opts.callId,
    'X-Microsoft-Skype-Message-ID': randomUUID(),
    'X-Microsoft-Skype-Client': opts.client,
    Accept: 'application/json'
  }
  if (opts.json !== false) h['Content-Type'] = 'application/json'
  return h
}

function mediaContent(blob: string) {
  return { contentType: NGC_CONTENT_TYPE, blob }
}

function participant(p: LocalParticipant) {
  return { id: p.id, displayName: p.displayName, endpointId: p.endpointId, participantId: p.participantId, languageId: p.languageId }
}

function recipients(to: Recipient[]): Recipient[] {
  return to.map((t) => (t.displayName ? { id: t.id, displayName: t.displayName } : { id: t.id }))
}

export function modalities(opts: { video?: boolean; sharing?: boolean }): Modality[] {
  const out: Modality[] = ['Audio']
  if (opts.video) out.push('Video')
  if (opts.sharing) out.push('ScreenSharer')
  return out
}

export interface GroupChat {
  threadId: string
  messageId: string | null
}

export interface MeetingInfo {
  tenantId?: string
  organizerId?: string
  replyChainMessageId?: string
}

export interface MeetingData {
  meetingUrl?: string
  meetingCode?: string
  passcode?: string
}

interface StartOptions {
  surl: string
  session: string
  from: LocalParticipant
  sdp: string
  modalities: Modality[]
  muted?: boolean
  subject?: string
  groupChat?: GroupChat | null
  meetingInfo?: MeetingInfo | null
  meetingData?: MeetingData | null
}

function conversationRequest(o: StartOptions, suppressDialout: boolean, links: readonly ConversationPath[]) {
  return {
    conversationType: null,
    subject: o.subject,
    suppressDialout,
    roster: roster(o.surl, o.session),
    properties: { allowConversationWithoutHost: true, enableGroupCallEventMessages: true, enableGroupCallUpgradeMessage: false },
    links: linkSet(o.surl, o.session, links)
  }
}

function initialEndpointState(muted: boolean | undefined) {
  return muted ? { endpointStateSequenceNumber: 0, state: { isMuted: true } } : { endpointStateSequenceNumber: 0 }
}

// Neuer Anruf an Personen (1:1 oder Gruppe, mit groupChat für Gruppenchats)
export function startCallBody(o: StartOptions & { to: Recipient[] }) {
  return {
    conversationRequest: conversationRequest(o, false, START_CONVERSATION_LINKS),
    contentSharing: null,
    participants: { from: participant(o.from), to: recipients(o.to) },
    capabilities: null,
    endpointCapabilities: ENDPOINT_CAPABILITIES,
    clientEndpointCapabilities: null,
    endpointMetadata: {},
    groupContext: null,
    groupChat: o.groupChat ?? null,
    meetingInfo: o.meetingInfo ?? null,
    endpointState: initialEndpointState(o.muted),
    callInvitation: {
      callModalities: o.modalities,
      replaces: null,
      transferor: null,
      customContext: null,
      links: linkSet(o.surl, o.session, INVITATION_LINKS),
      clientContentForMediaController: linkSet(o.surl, o.session, MEDIA_CONTROLLER_LINKS),
      mediaContent: mediaContent(o.sdp),
      voicemailSettings: {}
    }
  }
}

// Beitritt zu einer bestehenden oder durch threadId bestimmten Unterhaltung (Besprechung, Gruppenanruf)
export function joinBody(o: StartOptions) {
  return {
    conversationRequest: conversationRequest(o, true, JOIN_CONVERSATION_LINKS),
    groupContext: null,
    groupChat: o.groupChat ?? null,
    participants: { from: participant(o.from) },
    capabilities: null,
    endpointCapabilities: ENDPOINT_CAPABILITIES,
    clientEndpointCapabilities: null,
    endpointMetadata: {},
    meetingInfo: o.meetingInfo ?? null,
    endpointState: initialEndpointState(o.muted),
    callInvitation: {
      replaces: null,
      transferor: null,
      links: linkSet(o.surl, o.session, INVITATION_LINKS),
      clientContentForMediaController: linkSet(o.surl, o.session, MEDIA_CONTROLLER_LINKS),
      mediaContent: mediaContent(o.sdp),
      callModalities: o.modalities
    },
    ...(o.meetingData ? { meetingData: o.meetingData } : {})
  }
}

// Eingehender Anruf: klingelnder Endpunkt werden und gleich der Unterhaltung beitreten (Roster, Ende)
export function attachBody(o: { surl: string; session: string; from: LocalParticipant; conversationController: string; requireMediaContent: boolean }) {
  return {
    attach: { requireMediaContent: o.requireMediaContent, links: { end: callbackUrl(o.surl, o.session, CALL_PATHS.end) } },
    capabilities: null,
    endpointCapabilities: ENDPOINT_CAPABILITIES,
    additionalActions: [
      {
        input: {
          capabilities: null,
          endpointCapabilities: ENDPOINT_CAPABILITIES,
          conversationRequest: { roster: roster(o.surl, o.session), links: linkSet(o.surl, o.session, JOIN_CONVERSATION_LINKS) },
          endpointMetadata: {},
          participants: { from: participant(o.from) }
        },
        name: 'join',
        url: o.conversationController,
        waitForResponse: true
      }
    ]
  }
}

export function progressBody(from: LocalParticipant) {
  return { callProgress: { sender: participant(from), status: 'ringing', phrase: 'ringing' } }
}

export function acceptanceBody(o: { surl: string; session: string; from: LocalParticipant; sdp: string; modalities: Modality[] }) {
  return {
    callAcceptance: {
      acceptedBy: participant(o.from),
      acceptedCallModalities: o.modalities,
      capabilities: null,
      endpointCapabilities: ENDPOINT_CAPABILITIES,
      clientEndpointCapabilities: null,
      links: linkSet(o.surl, o.session, ACCEPTED_CALL_LINKS),
      clientContentForMediaController: linkSet(o.surl, o.session, MEDIA_CONTROLLER_LINKS),
      mediaContent: mediaContent(o.sdp),
      callKeepAliveInterval: null
    }
  }
}

// Antwort auf callAcceptance, im Körper der Trouter-Antwort
export function acceptanceAckBody(surl: string, session: string) {
  return { callAcceptanceAcknowledgement: { links: linkSet(surl, session, ACCEPTED_CALL_LINKS) } }
}

export interface TransactionEnd {
  code: number
  subCode: number
  phrase: string
  resultCategories?: string[]
}

export const END_LOCAL_HANGUP: TransactionEnd = { code: 0, subCode: 0, phrase: 'CallEndReasonLocalUserInitiated' }
export const END_CANCEL: TransactionEnd = { code: 487, subCode: 0, phrase: 'CallEndReasonLocalUserInitiated' }
export const END_DECLINE: TransactionEnd = { code: 603, subCode: 0, phrase: 'CallEndReasonLocalUserInitiated', resultCategories: ['Success'] }

// Auflegen nach dem Verbinden (Code 0) oder Abbrechen beim Klingeln (487)
export function leaveBody(from: LocalParticipant, end: TransactionEnd) {
  return {
    participants: { from: participant(from) },
    conversationTransactionEnd: { reason: 'noError', code: 0, phrase: 'CallEndReasonConversationNoModality' },
    callTransactionEnd: end
  }
}

export function callEndBody(end: TransactionEnd) {
  return { callEnd: end }
}

export function keepAliveBody() {
  return { callParticipantUpdate: {} }
}

// Unterhaltung am Leben halten und dabei alle Rückruf-Adressen erneut nennen
export function conversationKeepAliveBody(surl: string, session: string, from: LocalParticipant) {
  return {
    participants: { from: participant(from) },
    roster: roster(surl, session),
    links: linkSet(surl, session, Object.keys(CONVERSATION_PATHS) as ConversationPath[])
  }
}

export function endpointStateBody(from: LocalParticipant, muted: boolean, seq: number) {
  return { from: participant(from), endpointState: { state: { isMuted: muted }, endpointStateSequenceNumber: seq } }
}

// Eigenes neues Angebot im laufenden Anruf (Kamera, Freigabe). Antwort kommt als mediaAnswer an links.mediaAnswer.
// mediaAnswer und rejection teilen sich die Zufallszeichen.
export function renegotiationBody(surl: string, session: string, from: LocalParticipant, sdp: string, callModalities: Modality[]) {
  const rand = randomHex8()
  return {
    mediaNegotiation: {
      callModalities,
      sender: participant(from),
      links: { mediaAnswer: callbackUrl(surl, session, CALL_PATHS.mediaAnswer, rand), rejection: callbackUrl(surl, session, CALL_PATHS.rejection, rand) },
      mediaContent: mediaContent(sdp)
    }
  }
}

// Antwort auf ein neues Angebot der Gegenseite
export function renegotiationAnswerBody(surl: string, session: string, from: LocalParticipant, sdp: string, callId: string) {
  return {
    mediaAnswer: {
      callModalities: [],
      sender: participant(from),
      links: { mediaAcknowledgement: callbackUrl(surl, session, CALL_PATHS.mediaAcknowledgement) },
      clientContentForMediaController: linkSet(surl, session, MEDIA_CONTROLLER_LINKS),
      mediaContent: mediaContent(sdp)
    },
    debugContent: { callId, endpointId: from.endpointId }
  }
}

export function renegotiationRejectBody(from: LocalParticipant, end: TransactionEnd) {
  return { mediaNegotiationFailure: { sender: participant(from), ...end } }
}

// Weitere Personen einladen wie die Web-App, in Meetings und Gruppenchats (links.addParticipantAndModality)
// mit dem Chat. Ohne die Rückruf-Links antwortet der Dienst mit 400. invitation: participantInvitationData,
// etwa botData für den Aufnahme-Bot.
export function addParticipantBody(o: { surl: string; session: string; from: LocalParticipant; to: Recipient[]; groupChat?: GroupChat | null; invitation?: object }) {
  return {
    participants: { from: participant(o.from), to: recipients(o.to) },
    ...(o.invitation ? { participantInvitationData: o.invitation } : {}),
    ...(o.groupChat ? { groupContext: null, groupChat: o.groupChat } : {}),
    links: linkSet(o.surl, o.session, ['addParticipantSuccess', 'addParticipantFailure'])
  }
}

// ---------- Eingehender Anruf ----------

// Trouter-Ereignisse, die einen eingehenden Anruf melden
export const INCOMING_CALL_EVENTS = new Set([107, 109, 111, 119, 125, 126])
// Anruf auf einem anderen Gerät begonnen (115) bzw. keiner mehr aktiv (116): Banner der Web-App, für Plenum ohne Bedeutung
export const ACTIVE_CALL_EVENTS = new Set([115, 116])

// Inhalt eines eingehenden Anrufs aus dem Push: gp ist Base64-JSON (selten JSON-Text oder ein Objekt), cp
// Base64-zlib (mit oder ohne Kopf). null, wenn nichts lesbar ist.
export function decodePush(body: unknown): unknown {
  if (!body || typeof body !== 'object') return null
  const { gp, cp } = body as { gp?: unknown; cp?: unknown }
  try {
    if (typeof gp === 'string') return parseGp(gp)
    if (gp && typeof gp === 'object') return gp
    if (typeof cp === 'string') return JSON.parse(inflate(Buffer.from(cp, 'base64')).toString('utf8'))
  } catch {
    return null
  }
  return null
}

function parseGp(gp: string): unknown {
  try {
    return JSON.parse(Buffer.from(gp, 'base64').toString('utf8'))
  } catch {
    return JSON.parse(gp)
  }
}

function inflate(raw: Buffer): Buffer {
  try {
    return inflateSync(raw)
  } catch {
    return inflateRawSync(raw)
  }
}

export interface IncomingInvite {
  callId: string
  callerId: string
  callerName?: string
  ownParticipantId: string
  attachUrl: string
  conversationController: string
  multiParty: boolean
  offer?: string
  video: boolean
  groupChat?: GroupChat
  meeting: boolean
  // Klingeldauer laut Dienst in ms
  ringFor?: number
}

interface Push {
  callNotification?: {
    callId?: unknown
    from?: { id?: unknown; displayName?: unknown }
    to?: { participantId?: unknown }
    links?: { attach?: unknown }
    mediaContent?: { blob?: unknown }
    callModalities?: unknown
    routingTimeout?: unknown
  }
  conversationInvitation?: { conversationController?: unknown; isMultiParty?: unknown }
  debugContent?: { callId?: unknown }
  groupChat?: { threadId?: string; messageId?: string | null }
  meetingInfo?: unknown
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

function hms(v: unknown): number | undefined {
  if (typeof v !== 'string') return undefined
  const m = /^(\d+):(\d{2}):(\d{2})(?:\.\d+)?$/.exec(v)
  return m ? (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000 : undefined
}

// Sendet die Gegenseite im Angebot Video? m-Abschnitt mit a=label:main-video, Port ungleich 0 und sendrecv/sendonly
// (im Dialekt steht die Richtung vor dem Label)
function offerSendsVideo(offer: string): boolean {
  return offer
    .split(/\r?\n(?=m=)/)
    .some((sec) => /^m=video [1-9]/.test(sec) && /\na=label:main-video\b/.test(sec) && /\na=(sendrecv|sendonly)\b/.test(sec))
}

export function parseIncoming(payload: unknown): IncomingInvite | null {
  const p = payload as Push | null | undefined
  const n = p?.callNotification
  const inv = p?.conversationInvitation
  const attachUrl = n?.links?.attach
  const conversationController = inv?.conversationController
  if (typeof attachUrl !== 'string' || typeof conversationController !== 'string') return null
  const offer = asString(n?.mediaContent?.blob)
  const video = Array.isArray(n?.callModalities) ? n.callModalities.includes('Video') : !!offer && offerSendsVideo(offer)
  return {
    callId: String(p?.debugContent?.callId ?? n?.callId ?? newId()),
    callerId: String(n?.from?.id ?? ''),
    callerName: asString(n?.from?.displayName),
    ownParticipantId: String(n?.to?.participantId ?? newId()),
    attachUrl,
    conversationController,
    multiParty: !!inv?.isMultiParty,
    offer,
    video,
    groupChat: p?.groupChat?.threadId ? { threadId: p.groupChat.threadId, messageId: p.groupChat.messageId ?? null } : undefined,
    meeting: !!p?.meetingInfo,
    ringFor: hms(n?.routingTimeout)
  }
}

// ---------- Ende ----------

export interface CallEndInfo {
  code: number
  subCode?: number
  phrase?: string
  acceptedElsewhere: boolean
}

interface EndJson {
  code?: unknown
  subCode?: unknown
  phrase?: unknown
  acceptedElsewhereBy?: unknown
}

// Aus callEnd, conversationEnd oder der Antwort selbst
export function parseCallEnd(body: unknown): CallEndInfo {
  const b = (body ?? {}) as EndJson & { callEnd?: EndJson; conversationEnd?: EndJson }
  const e = b.callEnd ?? b.conversationEnd ?? b
  return {
    code: typeof e.code === 'number' ? e.code : Number(e.code) || 0,
    subCode: typeof e.subCode === 'number' ? e.subCode : undefined,
    phrase: asString(e.phrase),
    acceptedElsewhere: !!e.acceptedElsewhereBy
  }
}

// ---------- Besprechungslinks ----------

export interface MeetingLink {
  threadId?: string
  messageId?: string
  tenantId?: string
  organizerId?: string
  meetingData?: MeetingData
}

// /l/meetup-join/<thread>/<message>?context={"Tid":…,"Oid":…} oder /meet/<code>?p=<passcode>
export function parseMeetingLink(raw: string): MeetingLink | null {
  let u: URL
  let path: string
  try {
    u = new URL(raw)
    path = decodeURIComponent(u.pathname)
  } catch {
    return null
  }
  const join = /\/l\/meetup-join\/(19:[^/]+@thread\.(?:v2|skype|tacv2))\/([^/?#]+)/.exec(path)
  if (join) {
    const ctx = meetingContext(u.searchParams.get('context'))
    return { threadId: join[1], messageId: join[2], tenantId: asString(ctx?.Tid), organizerId: asString(ctx?.Oid) }
  }
  const meet = /\/meet\/(\d+)/.exec(path)
  if (meet) return { meetingData: { meetingUrl: raw, meetingCode: meet[1], passcode: u.searchParams.get('p') ?? undefined } }
  return null
}

// context eines Besprechungslinks; kaputt heißt ohne Mandant und Organisator
function meetingContext(raw: string | null): { Tid?: unknown; Oid?: unknown } | undefined {
  try {
    return JSON.parse(raw ?? '{}')
  } catch {
    return undefined
  }
}
