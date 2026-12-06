/* eslint-disable @typescript-eslint/no-explicit-any */
// Bausteine des Anrufprotokolls der Teams-Web-App („NGC“): Rückruf-Adressen, Kopfzeilen und die Körper der
// Anfragen an den Anrufdienst. Rein und ohne Electron, damit die Tests sie direkt laden.
//
// Jede Antwort des Dienstes nennt die Adressen für die nächsten Schritte (links.*), Plenum baut keine selbst.
// Umgekehrt nennt Plenum dem Dienst Rückruf-Adressen auf seiner Trouter-Verbindung:
// <surl>callAgent/<Sitzung>/<8 Hex>/<Pfad>. Was dort ankommt, ordnet der Körper zu (callAcceptance, callEnd …)
// oder, wo der fehlt, der Pfad (rosterUpdate, conversationUpdate …).
import { inflateRawSync, inflateSync } from 'node:zlib'
import { randomBytes, randomUUID } from 'node:crypto'

export const NGC_CONTENT_TYPE = 'application/sdp-ngc-1.0'
export const DEFAULT_CONVERSATION_SERVICE = 'https://api.flightproxy.teams.microsoft.com/api/v2/epconv/'
// Version des Anruf-Stacks der Web-App (Kennung im X-Microsoft-Skype-Client)
const TS_CALLING_VERSION = '2026.42.01.12'

// Rückrufe zum Anruf (callInvitation, callAcceptance, mediaNegotiation)
export const CALL_PATHS = {
  mediaAcknowledgement: '/call/mediaAcknowledgement/',
  rejection: '/call/rejection/',
  acknowledgement: '/call/acknowledgement/',
  mediaRenegotiation: '/call/mediaRenegotiation/',
  replacement: '/call/replacement/',
  progress: '/call/progress/',
  mediaAnswer: '/call/mediaAnswer/',
  newMediaOffer: '/call/newMediaOffer/',
  redirection: '/call/redirection/',
  balanceUpdate: '/call/balanceUpdate/',
  acceptance: '/call/acceptance/',
  controlVideoStreaming: '/call/controlVideoStreaming/',
  dominantSpeakerInfo: '/call/dominantSpeakerInfo/',
  csrcInfo: '/call/csrcInfo/',
  end: '/call/end/',
  retargetCompletion: '/call/retargetCompletion/',
  transfer: '/call/transfer/',
  updateMediaDescriptions: '/call/updateMediaDescriptions'
} as const

// Rückrufe zur Unterhaltung (Roster, Zustand, Nachrichten)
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

// Fähigkeiten dieses Endpunkts, wie die Web-App sie meldet: 1 Gruppenvideo, 2 Bildschirmfreigabe über den
// Dienst, 4 Gruppenanrufe ohne Gastgeber, 32 bei Konflikt automatisch beitreten, 64 Stummschalten durch den
// Dienst, 128 komprimierte Rückrufe, 1024 immer gesetzt
export const ENDPOINT_CAPABILITIES = 1 | 2 | 4 | 32 | 64 | 128 | 1024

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

export function randomHex8(): string {
  return randomBytes(4).toString('hex')
}

export function newId(): string {
  return randomUUID()
}

// Rückruf-Adresse. Jede bekommt eigene 8 Hex-Zeichen wie in der Web-App.
export function callbackUrl(surl: string, sessionId: string, path: string, rand = randomHex8()): string {
  const base = surl.endsWith('/') ? surl : `${surl}/`
  return `${base}callAgent/${sessionId}/${rand}${path}`
}

export function linkSet<K extends string>(surl: string, sessionId: string, paths: Record<K, string>, keys: readonly K[]): Record<K, string> {
  const out = {} as Record<K, string>
  for (const k of keys) out[k] = callbackUrl(surl, sessionId, paths[k])
  return out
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
export type CallbackKind = (typeof BODY_KEYS)[number] | keyof typeof CONVERSATION_PATHS | 'controlVideoStreaming' | 'dominantSpeakerInfo' | 'csrcInfo' | 'unknown'

export function callbackKind(url: string | undefined, body: any): CallbackKind {
  if (body && typeof body === 'object') for (const k of BODY_KEYS) if (k in body) return k
  const path = (url ?? '').split('?')[0]
  for (const [k, p] of Object.entries(CONVERSATION_PATHS)) if (path.endsWith(p)) return k as CallbackKind
  for (const k of ['controlVideoStreaming', 'dominantSpeakerInfo', 'csrcInfo'] as const) if (path.endsWith(CALL_PATHS[k])) return k
  return 'unknown'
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

export function mediaContent(blob: string): { contentType: string; blob: string } {
  return { contentType: NGC_CONTENT_TYPE, blob }
}

export function participant(p: LocalParticipant): Record<string, unknown> {
  return { id: p.id, displayName: p.displayName, endpointId: p.endpointId, participantId: p.participantId, languageId: p.languageId }
}

export function modalities(opts: { video?: boolean; sharing?: boolean }): Modality[] {
  const out: Modality[] = ['Audio']
  if (opts.video) out.push('Video')
  if (opts.sharing) out.push('ScreenSharer')
  return out
}

function conversationRequestLinks(surl: string, session: string): Record<string, string> {
  return linkSet(surl, session, CONVERSATION_PATHS, [
    'conversationEnd',
    'conversationUpdate',
    'localParticipantUpdate',
    'addParticipantSuccess',
    'addParticipantFailure',
    'addModalitySuccess',
    'addModalityFailure',
    'confirmUnmute',
    'receiveMessage'
  ])
}

function invitationLinks(surl: string, session: string): Record<string, string> {
  return linkSet(surl, session, CALL_PATHS, ['progress', 'mediaAnswer', 'acceptance', 'redirection', 'end'])
}

export function mediaControllerLinks(surl: string, session: string): Record<string, string> {
  return linkSet(surl, session, CALL_PATHS, ['controlVideoStreaming', 'csrcInfo'])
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

export interface StartOptions {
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

function endpointState(muted: boolean | undefined, seq: number): Record<string, unknown> {
  return muted ? { endpointStateSequenceNumber: seq, state: { isMuted: true } } : { endpointStateSequenceNumber: seq }
}

// Neuer Anruf an Personen (1:1 oder Gruppe, mit groupChat für Gruppenchats)
export function startCallBody(o: StartOptions & { to: { id: string; displayName?: string }[] }): Record<string, unknown> {
  return {
    conversationRequest: {
      conversationType: null,
      subject: o.subject,
      suppressDialout: false,
      roster: { type: 'Delta', rosterUpdate: callbackUrl(o.surl, o.session, CONVERSATION_PATHS.rosterUpdate) },
      properties: { allowConversationWithoutHost: true, enableGroupCallEventMessages: true, enableGroupCallUpgradeMessage: false },
      links: conversationRequestLinks(o.surl, o.session)
    },
    contentSharing: null,
    participants: { from: participant(o.from), to: o.to.map((t) => (t.displayName ? { id: t.id, displayName: t.displayName } : { id: t.id })) },
    capabilities: null,
    endpointCapabilities: ENDPOINT_CAPABILITIES,
    clientEndpointCapabilities: null,
    endpointMetadata: {},
    groupContext: null,
    groupChat: o.groupChat ?? null,
    meetingInfo: o.meetingInfo ?? null,
    endpointState: endpointState(o.muted, 0),
    callInvitation: {
      callModalities: o.modalities,
      replaces: null,
      transferor: null,
      customContext: null,
      links: invitationLinks(o.surl, o.session),
      clientContentForMediaController: mediaControllerLinks(o.surl, o.session),
      mediaContent: mediaContent(o.sdp),
      voicemailSettings: {}
    }
  }
}

// Beitritt zu einer bestehenden oder durch threadId bestimmten Unterhaltung (Besprechung, Gruppenanruf)
export function joinBody(o: StartOptions): Record<string, unknown> {
  const body: Record<string, unknown> = {
    conversationRequest: {
      conversationType: null,
      subject: o.subject,
      suppressDialout: true,
      roster: { type: 'Delta', rosterUpdate: callbackUrl(o.surl, o.session, CONVERSATION_PATHS.rosterUpdate) },
      properties: { allowConversationWithoutHost: true, enableGroupCallEventMessages: true, enableGroupCallUpgradeMessage: false },
      links: linkSet(o.surl, o.session, CONVERSATION_PATHS, [
        'conversationEnd',
        'conversationUpdate',
        'localParticipantUpdate',
        'addParticipantSuccess',
        'addParticipantFailure',
        'receiveMessage'
      ])
    },
    groupContext: null,
    groupChat: o.groupChat ?? null,
    participants: { from: participant(o.from) },
    capabilities: null,
    endpointCapabilities: ENDPOINT_CAPABILITIES,
    clientEndpointCapabilities: null,
    endpointMetadata: {},
    meetingInfo: o.meetingInfo ?? null,
    endpointState: endpointState(o.muted, 0),
    callInvitation: {
      replaces: null,
      transferor: null,
      links: invitationLinks(o.surl, o.session),
      clientContentForMediaController: mediaControllerLinks(o.surl, o.session),
      mediaContent: mediaContent(o.sdp),
      callModalities: o.modalities
    }
  }
  if (o.meetingData) body.meetingData = o.meetingData
  return body
}

// Eingehender Anruf: klingelnder Endpunkt werden und gleich der Unterhaltung beitreten (Roster, Ende)
export function attachBody(o: { surl: string; session: string; from: LocalParticipant; conversationController: string; requireMediaContent: boolean }): Record<string, unknown> {
  return {
    attach: { requireMediaContent: o.requireMediaContent, links: { end: callbackUrl(o.surl, o.session, CALL_PATHS.end) } },
    capabilities: null,
    endpointCapabilities: ENDPOINT_CAPABILITIES,
    additionalActions: [
      {
        input: {
          capabilities: null,
          endpointCapabilities: ENDPOINT_CAPABILITIES,
          conversationRequest: {
            roster: { type: 'Delta', rosterUpdate: callbackUrl(o.surl, o.session, CONVERSATION_PATHS.rosterUpdate) },
            links: linkSet(o.surl, o.session, CONVERSATION_PATHS, [
              'conversationEnd',
              'conversationUpdate',
              'localParticipantUpdate',
              'addParticipantSuccess',
              'addParticipantFailure',
              'receiveMessage'
            ])
          },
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

export function progressBody(from: LocalParticipant): Record<string, unknown> {
  return { callProgress: { sender: participant(from), status: 'ringing', phrase: 'ringing' } }
}

export function acceptanceBody(o: { surl: string; session: string; from: LocalParticipant; sdp: string; modalities: Modality[] }): Record<string, unknown> {
  return {
    callAcceptance: {
      acceptedBy: participant(o.from),
      acceptedCallModalities: o.modalities,
      capabilities: null,
      endpointCapabilities: ENDPOINT_CAPABILITIES,
      clientEndpointCapabilities: null,
      links: linkSet(o.surl, o.session, CALL_PATHS, ['mediaRenegotiation', 'transfer', 'replacement', 'balanceUpdate', 'retargetCompletion', 'controlVideoStreaming', 'updateMediaDescriptions']),
      clientContentForMediaController: mediaControllerLinks(o.surl, o.session),
      mediaContent: mediaContent(o.sdp),
      callKeepAliveInterval: null
    }
  }
}

// Antwort auf callAcceptance (im Körper der Trouter-Antwort oder an links.acknowledgement)
export function acceptanceAckBody(surl: string, session: string): Record<string, unknown> {
  return {
    callAcceptanceAcknowledgement: {
      links: linkSet(surl, session, CALL_PATHS, ['mediaRenegotiation', 'transfer', 'replacement', 'balanceUpdate', 'retargetCompletion', 'controlVideoStreaming', 'updateMediaDescriptions'])
    }
  }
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
export function leaveBody(from: LocalParticipant, end: TransactionEnd): Record<string, unknown> {
  return {
    participants: { from: participant(from) },
    conversationTransactionEnd: { reason: 'noError', code: 0, phrase: 'CallEndReasonConversationNoModality' },
    callTransactionEnd: end
  }
}

export function callEndBody(end: TransactionEnd): Record<string, unknown> {
  return { callEnd: end }
}

export function keepAliveBody(): Record<string, unknown> {
  return { callParticipantUpdate: {} }
}

// Unterhaltung am Leben halten und dabei alle Rückruf-Adressen erneut nennen
export function conversationKeepAliveBody(surl: string, session: string, from: LocalParticipant): Record<string, unknown> {
  return {
    participants: { from: participant(from) },
    roster: { type: 'Delta', rosterUpdate: callbackUrl(surl, session, CONVERSATION_PATHS.rosterUpdate) },
    links: linkSet(surl, session, CONVERSATION_PATHS, Object.keys(CONVERSATION_PATHS) as (keyof typeof CONVERSATION_PATHS)[])
  }
}

export function endpointStateBody(from: LocalParticipant, muted: boolean, seq: number): Record<string, unknown> {
  return { from: participant(from), endpointState: { state: { isMuted: muted }, endpointStateSequenceNumber: seq } }
}

// Eigenes neues Angebot im laufenden Anruf (Kamera, Freigabe). Antwort kommt als mediaAnswer an links.mediaAnswer.
export function renegotiationBody(surl: string, session: string, from: LocalParticipant, sdp: string, callModalities: Modality[] = []): Record<string, unknown> {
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
export function renegotiationAnswerBody(surl: string, session: string, from: LocalParticipant, sdp: string, callId: string): Record<string, unknown> {
  return {
    mediaAnswer: {
      callModalities: [],
      sender: participant(from),
      links: { mediaAcknowledgement: callbackUrl(surl, session, CALL_PATHS.mediaAcknowledgement) },
      clientContentForMediaController: mediaControllerLinks(surl, session),
      mediaContent: mediaContent(sdp)
    },
    debugContent: { callId, endpointId: from.endpointId }
  }
}

export function renegotiationRejectBody(from: LocalParticipant, end: TransactionEnd): Record<string, unknown> {
  return { mediaNegotiationFailure: { sender: participant(from), ...end } }
}

// Weitere Personen einladen wie die Web-App: mit den Rückruf-Links für Erfolg und Fehler, in Meetings und
// Gruppenchats (über links.addParticipantAndModality) zusätzlich mit dem Chat. Ohne die Links lehnte der Dienst
// im Live-Test mit 400 ab.
export function addParticipantBody(o: {
  surl: string
  session: string
  from: LocalParticipant
  to: { id: string; displayName?: string }[]
  groupChat?: GroupChat | null
}): Record<string, unknown> {
  return {
    participants: { from: participant(o.from), to: o.to.map((p) => (p.displayName ? { id: p.id, displayName: p.displayName } : { id: p.id })) },
    ...(o.groupChat ? { groupContext: null, groupChat: o.groupChat } : {}),
    links: linkSet(o.surl, o.session, CONVERSATION_PATHS, ['addParticipantSuccess', 'addParticipantFailure'])
  }
}

// ---------- Eingehender Anruf ----------

// Trouter-Ereignisse, die einen eingehenden Anruf melden
export const INCOMING_CALL_EVENTS = new Set([107, 109, 111, 119, 125, 126])
// Anruf auf einem anderen Gerät begonnen (115) bzw. keiner mehr aktiv (116): Banner der Web-App, für Plenum ohne Bedeutung
export const ACTIVE_CALL_EVENTS = new Set([115, 116])

// Inhalt eines eingehenden Anrufs aus dem Push: gp ist Base64-JSON, cp Base64-zlib
export function decodePush(body: any): any | null {
  if (!body || typeof body !== 'object') return null
  try {
    if (typeof body.gp === 'string') {
      try {
        return JSON.parse(Buffer.from(body.gp, 'base64').toString('utf8'))
      } catch {
        return JSON.parse(body.gp)
      }
    }
    if (body.gp && typeof body.gp === 'object') return body.gp
    if (typeof body.cp === 'string') {
      const raw = Buffer.from(body.cp, 'base64')
      let text: string
      try {
        text = inflateSync(raw).toString('utf8')
      } catch {
        text = inflateRawSync(raw).toString('utf8')
      }
      return JSON.parse(text)
    }
  } catch {
    return null
  }
  return null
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

export function parseIncoming(payload: any): IncomingInvite | null {
  const n = payload?.callNotification
  const inv = payload?.conversationInvitation
  const attachUrl = n?.links?.attach
  const conversationController = inv?.conversationController
  if (typeof attachUrl !== 'string' || typeof conversationController !== 'string') return null
  const offer = typeof n.mediaContent?.blob === 'string' ? n.mediaContent.blob : undefined
  const video = Array.isArray(n.callModalities) ? n.callModalities.includes('Video') : !!offer && offerSendsVideo(offer)
  return {
    callId: String(payload?.debugContent?.callId ?? n.callId ?? newId()),
    callerId: String(n.from?.id ?? ''),
    callerName: typeof n.from?.displayName === 'string' ? n.from.displayName : undefined,
    ownParticipantId: String(n.to?.participantId ?? newId()),
    attachUrl,
    conversationController,
    multiParty: !!inv.isMultiParty,
    offer,
    video,
    groupChat: payload.groupChat?.threadId ? { threadId: payload.groupChat.threadId, messageId: payload.groupChat.messageId ?? null } : undefined,
    meeting: !!payload.meetingInfo,
    ringFor: hms(n.routingTimeout)
  }
}

// ---------- Ende ----------

export interface CallEndInfo {
  code: number
  subCode?: number
  phrase?: string
  acceptedElsewhere: boolean
}

export function parseCallEnd(body: any): CallEndInfo {
  const e = body?.callEnd ?? body?.conversationEnd ?? body ?? {}
  return {
    code: typeof e.code === 'number' ? e.code : Number(e.code) || 0,
    subCode: typeof e.subCode === 'number' ? e.subCode : undefined,
    phrase: typeof e.phrase === 'string' ? e.phrase : undefined,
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
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  let path: string
  try {
    path = decodeURIComponent(u.pathname)
  } catch {
    return null
  }
  const join = /\/l\/meetup-join\/(19:[^/]+@thread\.(?:v2|skype|tacv2))\/([^/?#]+)/.exec(path)
  if (join) {
    let ctx: any = {}
    try {
      ctx = JSON.parse(u.searchParams.get('context') ?? '{}')
    } catch {
      ctx = {}
    }
    return {
      threadId: join[1],
      messageId: join[2],
      tenantId: typeof ctx.Tid === 'string' ? ctx.Tid : undefined,
      organizerId: typeof ctx.Oid === 'string' ? ctx.Oid : undefined
    }
  }
  const meet = /\/meet\/(\d+)/.exec(path)
  if (meet) return { meetingData: { meetingUrl: raw, meetingCode: meet[1], passcode: u.searchParams.get('p') ?? undefined } }
  return null
}
