// Steuerkanal für Medien in Besprechungen ("media control plane", MCP), so wie Teams' Browser-Client ihn über den
// WebRTC-Datenkanal `main-channel` spricht. In Besprechungen schickt der Medienserver das Video eines Teilnehmers erst
// auf eine unserer Empfangs-m-Zeilen, wenn wir es mit einer Quellanfrage (`sr`) bestellen. Über denselben Kanal kommen
// der Sprecherverlauf (`dsh`), Grenzen für unser eigenes Senden (`vdclc`) und Bandbreitenschätzungen (`bwe`).
//
// Rein: kein RTCPeerConnection, keine eigene Uhr. Senden, Uhr und Timer kommen von außen.
//
// Einbau in die Medienschicht:
//
//   const dc = pc.createDataChannel(MAIN_CHANNEL_LABEL, MAIN_CHANNEL_OPTIONS)
//   dc.binaryType = 'arraybuffer'
//   const mc = new MediaControl({ send: (b) => dc.send(b), onDominantSpeakers, onSendLimits, onFallback })
//   dc.onopen = () => acceptsChannelId(dc.id) && mc.open()
//   dc.onmessage = (e) => mc.receive(e.data)
//   dc.onclose = () => mc.close()
//   mc.requestVideo([{ sourceId: msiAusDemRoster, streamMsid: xSourceStreamIdDerMZeile, subStreamIndex: 0, mid: '3' }])
//
// Rahmen auf dem Kanal (Zahlen Big Endian):
//   Byte 0     obere 4 Bit Version (1), untere 4 Bit = Bit 8–11 der Kopflänge
//   Byte 1     Bit 0–7 der Kopflänge (11 + 4 · Empfänger)
//   Byte 2     Bit 7 = erstes Stück einer Nachricht, Bit 0–5 = Daten-ID
//   Byte 3–4   Folgenummer je Daten-ID und Richtung, zählt jedes Stück, läuft bei 65536 über
//   Byte 5     Zahl der Stücke nach dem ersten (Teams schreibt sie in jedes Stück, gelesen wird nur das erste)
//   Byte 6–9   Quell-ID: MSI unseres `data`-Stroms aus dem Roster, vorher 0xfffffffe
//   Byte 10    Zahl der Empfänger
//   ab 11      Empfänger, je 4 Byte (MCP: nur 0xfffffffc)
//   danach     Nutzdaten; bei der MCP (Daten-ID 18) ein Byte 0x01 und ein JSON-Array von Nachrichten
//
// Teams zerteilt in der Standardeinstellung nicht (enableFragmentation aus), liest aber zerteilte Nachrichten.

// Name und Einstellungen des Kanals. Teams übergibt ein leeres Objekt, also die Vorgaben des Browsers: geordnet,
// zuverlässig (ohne maxRetransmits und maxPacketLifeTime), im Band ausgehandelt (DCEP, die ID vergibt SCTP), ohne
// Unterprotokoll. `a=sctp-port:5000` wie bei Chromium.
export const MAIN_CHANNEL_LABEL = 'main-channel'
export const MAIN_CHANNEL_OPTIONS: RTCDataChannelInit = { ordered: true }

// Teams nimmt nur Kanäle mit gerader ID (wir sind DTLS-Client). Ein Kanal mit gerader ID, den der Server öffnet
// (`ondatachannel`), ersetzt den eigenen; ungerade IDs werden nicht benutzt.
export function acceptsChannelId(id: number | null | undefined): boolean {
  return typeof id === 'number' && id % 2 === 0
}

// Daten-IDs auf dem Kanal. 0: Ereignisse an andere Teilnehmer, 18: MCP, 32: Videoabos im 1:1-Anruf (bei Teams aus)
export const DATA_ID_USER_EVENTS = 0
export const DATA_ID_MEDIA_CONTROL = 18
export const DATA_ID_P2P_VIDEO = 32
// Quell-ID, solange das Roster unseren `data`-Strom noch nicht kennt
export const SOURCE_ID_UNKNOWN = 0xfffffffe
// Empfänger jeder MCP-Nachricht (der Medienserver)
export const RECIPIENT_MEDIA_CONTROL = 0xfffffffc

const FRAME_VERSION = 1
const BASE_HEADER = 11
const MCP_VERSION = 1

// ---------------------------------------------------------------------------------------------------------------
// Rahmen

export interface DataMessage {
  dataId: number
  sourceId: number
  recipients: number[]
  data: Uint8Array
}
export type DecodedMessage = DataMessage

export interface FrameHeader {
  version: number
  headerLength: number
  start: boolean
  dataId: number
  seq: number
  // Stücke nach dem ersten
  following: number
  sourceId: number
  recipients: number[]
}

// Eine Nachricht in Rahmen packen. `firstSeq` ist die Folgenummer des ersten Stücks, jedes weitere zählt eins hoch.
// `maxFrameSize` 0 heißt: nicht zerteilen (wie Teams).
export function encodeFrames(msg: DataMessage, firstSeq: number, maxFrameSize = 0): Uint8Array[] {
  if (!Number.isInteger(msg.dataId) || msg.dataId < 0 || msg.dataId > 63) throw new Error(`Daten-ID ${msg.dataId} passt nicht in 6 Bit`)
  if (msg.recipients.length > 255) throw new Error('Mehr als 255 Empfänger')
  const headerLength = BASE_HEADER + 4 * msg.recipients.length
  const room = maxFrameSize > 0 ? maxFrameSize - headerLength : Math.max(1, msg.data.length)
  if (room <= 0) throw new Error(`Rahmengröße ${maxFrameSize} reicht nicht für den Kopf (${headerLength} Byte)`)
  const count = Math.max(1, Math.ceil(msg.data.length / room))
  if (count > 256) throw new Error('Nachricht braucht mehr als 256 Stücke')
  const frames: Uint8Array[] = []
  for (let i = 0; i < count; i++) {
    const part = msg.data.subarray(i * room, (i + 1) * room)
    const frame = new Uint8Array(headerLength + part.length)
    const view = new DataView(frame.buffer)
    view.setUint8(0, (FRAME_VERSION << 4) | (headerLength >> 8))
    view.setUint8(1, headerLength & 0xff)
    view.setUint8(2, (i === 0 ? 0x80 : 0) | msg.dataId)
    view.setUint16(3, (firstSeq + i) & 0xffff)
    view.setUint8(5, count - 1)
    view.setUint32(6, msg.sourceId >>> 0)
    view.setUint8(10, msg.recipients.length)
    msg.recipients.forEach((r, j) => view.setUint32(BASE_HEADER + 4 * j, r >>> 0))
    frame.set(part, headerLength)
    frames.push(frame)
  }
  return frames
}

// Eine Nachricht als ein Rahmen, ohne Zerteilung
export function encodeFrame(msg: DataMessage, seq: number): Uint8Array {
  return encodeFrames(msg, seq)[0]
}

// Kopf eines Rahmens lesen; wirft bei kaputten Rahmen
export function decodeFrame(bytes: Uint8Array): { header: FrameHeader; payload: Uint8Array } {
  if (bytes.length < BASE_HEADER) throw new Error(`Rahmen mit ${bytes.length} Byte ist zu kurz`)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const headerLength = ((bytes[0] & 0x0f) << 8) | bytes[1]
  const count = bytes[10]
  if (headerLength < BASE_HEADER + 4 * count || headerLength > bytes.length) throw new Error(`Kopflänge ${headerLength} passt nicht zum Rahmen`)
  const recipients: number[] = []
  for (let i = 0; i < count; i++) recipients.push(view.getUint32(BASE_HEADER + 4 * i))
  return {
    header: {
      version: bytes[0] >> 4,
      headerLength,
      start: (bytes[2] & 0x80) !== 0,
      dataId: bytes[2] & 0x3f,
      seq: view.getUint16(3),
      following: bytes[5],
      sourceId: view.getUint32(6),
      recipients
    },
    payload: bytes.subarray(headerLength)
  }
}

function toBytes(data: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (data instanceof Uint8Array) return data
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (data && typeof (data as ArrayBuffer).byteLength === 'number') return new Uint8Array(data as ArrayBuffer)
  throw new Error('Keine Binärdaten')
}

interface Pending {
  parts: Uint8Array[]
  remaining: number
  nextSeq: number
  sourceId: number
  recipients: number[]
}

// Setzt zerteilte Nachrichten wieder zusammen, getrennt je Daten-ID. Ein neues erstes Stück verwirft eine
// unfertige Nachricht, eine Lücke in den Folgenummern die laufende.
export class FrameAssembler {
  private pending = new Map<number, Pending>()
  private log: (line: string) => void

  constructor(log?: (line: string) => void) {
    this.log = log ?? (() => {})
  }

  push(data: ArrayBuffer | ArrayBufferView): DecodedMessage[] {
    let frame: ReturnType<typeof decodeFrame>
    try {
      frame = decodeFrame(toBytes(data))
    } catch (e) {
      this.log(`Datenkanal: Rahmen verworfen (${(e as Error).message})`)
      return []
    }
    const { header, payload } = frame
    const id = header.dataId
    let p = this.pending.get(id)
    if (header.start) {
      if (p) this.log(`Datenkanal: unfertige Nachricht für Daten-ID ${id} verworfen`)
      p = { parts: [], remaining: header.following, nextSeq: 0, sourceId: header.sourceId, recipients: header.recipients }
    } else {
      if (!p) {
        this.log(`Datenkanal: Fortsetzung ohne Anfang für Daten-ID ${id} (Folgenummer ${header.seq})`)
        return []
      }
      if (header.seq !== p.nextSeq) {
        this.log(`Datenkanal: Lücke bei Daten-ID ${id}, erwartet ${p.nextSeq}, bekommen ${header.seq}`)
        this.pending.delete(id)
        return []
      }
      p.remaining--
    }
    p.parts.push(payload)
    p.nextSeq = (header.seq + 1) & 0xffff
    if (p.remaining > 0) {
      this.pending.set(id, p)
      return []
    }
    this.pending.delete(id)
    return [{ dataId: id, sourceId: p.sourceId, recipients: p.recipients, data: concat(p.parts) }]
  }

  reset(): void {
    this.pending.clear()
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0].slice()
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------------
// MCP-Nachrichten

export type McpMessage = { type: string; [key: string]: unknown }

export function encodeMcpPayload(messages: McpMessage[]): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(messages))
  const out = new Uint8Array(1 + json.length)
  out[0] = MCP_VERSION
  out.set(json, 1)
  return out
}

// Wirft bei falscher Version oder kaputtem JSON. Ein einzelnes Objekt statt eines Arrays wird angenommen.
export function decodeMcpPayload(data: Uint8Array): McpMessage[] {
  if (data[0] !== MCP_VERSION) throw new Error(`MCP-Version ${data[0]} unbekannt`)
  const parsed: unknown = JSON.parse(new TextDecoder().decode(data.subarray(1)))
  const list = Array.isArray(parsed) ? parsed : [parsed]
  return list.filter((m): m is McpMessage => !!m && typeof m === 'object' && typeof (m as McpMessage).type === 'string')
}

// Fähigkeiten, die der Client im `syn` anbietet. Teams' Vorgabe: dsh, bwe, sr. vdclc, heartbeat, ssbwe und leave
// sind in Teams ausgeschaltet; ssbwe und leave baut dieses Modul nicht nach.
export type McpCapability = 'dsh' | 'bwe' | 'sr' | 'vdclc' | 'heartbeat'
export const DEFAULT_CAPABILITIES: McpCapability[] = ['dsh', 'bwe', 'sr']
const CAPABILITY_ORDER: McpCapability[] = ['dsh', 'bwe', 'sr', 'vdclc', 'heartbeat']

// Was nach dem `ack` gilt: angeboten und vom Server bestätigt. Der Server nennt in `send_capabilities`, was er
// schickt (dsh, vdclc, heartbeat, sr_res), in `receive_capabilities`, was er annimmt (sr, ssbwe, leave).
export interface McpFeatures {
  dsh: boolean
  sr: boolean
  vdclc: boolean
  heartbeat: boolean
}

// ---------------------------------------------------------------------------------------------------------------
// Videoabos (Quellanfragen)

// max-mbps rundet Teams auf diese Stufen (Makroblöcke pro Sekunde) auf
const MBPS_LEVELS = [2812, 4218, 8437, 16875, 33750, 67500, 108000, 135000, 198000, 244800, 270000, 352500, 520000]
// H.264-Profil, das Teams für empfangenes Video bestellt (High, Level 3.1)
export const H264_SUBSCRIBE_PROFILE = '64001f'
// Teams' Vorgaben: Kamera 720p mit 30 fps, Bildschirm 1080p mit 15 fps. Mit mehreren Kacheln begrenzt Teams die
// Höhe: 1 Kachel 1080, 2 → 720, 3 → 540, ab 4 → 360.
export const VIDEO_DEFAULTS = { width: 1280, height: 720, fps: 30 }
export const SHARING_DEFAULTS = { width: 1920, height: 1080, fps: 15 }

// Empfangsgrenzen einer Anfrage. max-fs in Makroblöcken (16 × 16), max-fps in Hundertstel Bildern pro Sekunde.
export interface FmtParams {
  'max-fs': number
  'max-mbps': number
  'max-fps': number
  'profile-level-id'?: string
}

export function maxMbpsFor(maxFs: number, maxFps100: number): number {
  const mbps = (maxFs * maxFps100) / 100
  // Teams fällt oberhalb der letzten Stufe auf die erste zurück; hier bleibt es bei der letzten
  return MBPS_LEVELS.find((level) => mbps <= level) ?? MBPS_LEVELS[MBPS_LEVELS.length - 1]
}

export function receiveFmtParams(opts: { width?: number; height?: number; fps?: number; sharing?: boolean; profileLevelId?: string | null } = {}): FmtParams {
  const d = opts.sharing ? SHARING_DEFAULTS : VIDEO_DEFAULTS
  const maxFs = Math.ceil((opts.width ?? d.width) / 16) * Math.ceil((opts.height ?? d.height) / 16)
  const maxFps = Math.round((opts.fps ?? d.fps) * 100)
  const params: FmtParams = { 'max-fs': maxFs, 'max-mbps': maxMbpsFor(maxFs, maxFps), 'max-fps': maxFps }
  const profile = opts.profileLevelId === undefined ? H264_SUBSCRIBE_PROFILE : opts.profileLevelId
  if (profile) params['profile-level-id'] = profile
  return params
}

export interface VideoSubscription {
  // MSI der Quelle aus dem Roster (endpoints[].call.mediaStreams[].sourceId); -1 beendet das Abo auf dieser m-Zeile
  sourceId: number
  // a=x-source-streamid der Empfangs-m-Zeile (ohne das Attribut: Index der m-Zeile + 10)
  streamMsid: number | string
  // Index innerhalb der aufgefächerten Multistream-m-Zeilen (gleiche x-source-streamid)
  subStreamIndex?: number
  // mid der m-Zeile, nur für den Weg über die Signalisierung
  mid?: string | number
  width?: number
  height?: number
  fps?: number
  // Bildschirmfreigabe: Vorgaben 1080p und 15 fps
  sharing?: boolean
  // null lässt profile-level-id weg
  profileLevelId?: string | null
}

export interface ControlInfo {
  sourceId: number
  streamMsid: number | string
  fmtParams: FmtParams[]
  subStreamIndex?: number
}

export interface SourceRequest {
  sequenceNumber: number
  controlInfo: ControlInfo
  mid?: string | number
}

// mcp: gesendet; queued: wartet auf das ack; signaling: muss über HTTP (onFallback)
export type SourceRequestRoute = 'mcp' | 'queued' | 'signaling'
// unsupported: sr nicht angeboten oder vom Server nicht bestätigt
export type FallbackReason = 'timeout' | 'unsupported' | 'closed' | 'send-failed'

function streamMsidOf(v: number | string): number | string {
  return typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v
}

export function controlInfoFor(sub: VideoSubscription): ControlInfo {
  const info: ControlInfo = { sourceId: sub.sourceId, streamMsid: streamMsidOf(sub.streamMsid), fmtParams: [receiveFmtParams(sub)] }
  if (sub.subStreamIndex !== undefined) info.subStreamIndex = sub.subStreamIndex
  return info
}

export function sourceRequestMessage(req: SourceRequest): McpMessage {
  return { type: 'sr', controlVideoStreaming: { sequenceNumber: req.sequenceNumber, controlInfo: req.controlInfo } }
}

// Body für POST an links.applyChannelParameters (aus den Links des Media-Controllers), wenn die MCP nicht geht.
// mediaParameter ist JSON in einem String.
export function signalingSourceRequestBody(req: SourceRequest, mid?: string | number): unknown {
  const m = mid ?? req.mid
  if (m === undefined) throw new Error('Für die Signalisierung fehlt die mid der m-Zeile')
  const mediaParameter = JSON.stringify({ controlVideoStreaming: { sequenceNumber: req.sequenceNumber, controlInfo: req.controlInfo } })
  return { payload: { applyChannelParameters: { multiChannelParameter: { mids: [m], mediaParameter } } } }
}

// ---------------------------------------------------------------------------------------------------------------
// Sendegrenzen (vdclc über die MCP, controlVideoStreaming über die Signalisierung)

export interface SendLayerLimit {
  maxFs?: number
  maxMbps?: number
  // Bilder pro Sekunde (auf der Leitung in Hundertstel)
  maxFps?: number
  // Bit pro Sekunde (auf der Leitung in Einheiten von 1200 Bit/s)
  maxBitrate?: number
  maxWidth?: number
  maxHeight?: number
  ssrc?: number
  rid?: string
  keyFrame?: boolean
  ladderType?: number
  profileLevelId?: string
}

export interface SendLimits {
  sourceId: number
  sequenceNumber?: number
  simulcast: boolean
  layers: SendLayerLimit[]
}

// "max-fs=3600;max-fps=3000" → { 'max-fs': '3600', 'max-fps': '3000' }
export function parseFmtpString(s: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of s.split(';')) {
    if (!part) continue
    const at = part.indexOf('=')
    if (at < 0) out[part.trim()] = ''
    else out[part.slice(0, at).trim()] = part.slice(at + 1).trim()
  }
  return out
}

function num(v: string | undefined): number | undefined {
  if (v === undefined || v === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

function layerOf(fmtp: string): SendLayerLimit {
  const p = parseFmtpString(fmtp)
  const layer: SendLayerLimit = {}
  const set = <K extends keyof SendLayerLimit>(k: K, v: SendLayerLimit[K] | undefined) => {
    if (v !== undefined) layer[k] = v
  }
  set('maxFs', num(p['max-fs']))
  set('maxMbps', num(p['max-mbps']))
  const fps = num(p['max-fps'])
  set('maxFps', fps === undefined ? undefined : fps / 100)
  const br = num(p['max-br'])
  set('maxBitrate', br === undefined ? undefined : br * 1200)
  set('maxWidth', num(p['max-width']))
  set('maxHeight', num(p['max-height']))
  set('ssrc', num(p.ssrc))
  set('rid', p.rid)
  set('keyFrame', p.KeyFrame === undefined ? undefined : num(p.KeyFrame) !== 0)
  set('ladderType', num(p['ladder-type']))
  set('profileLevelId', p['profile-level-id'])
  return layer
}

// vdclc-Nachricht: { type: 'vdclc', sourceId, fmtParamsList: ['max-fs=…;max-fps=…;max-br=…;rid=…;sequence-number=…'] }.
// `fallbackSeq` gilt, wenn kein Eintrag sequence-number trägt.
export function parseSendLimits(msg: Record<string, unknown>, fallbackSeq?: number): SendLimits | null {
  const sourceId = Number(msg.sourceId)
  if (!Number.isFinite(sourceId) || !Array.isArray(msg.fmtParamsList)) return null
  const list = msg.fmtParamsList.filter((f): f is string => typeof f === 'string')
  if (!list.length) return null
  let sequenceNumber: number | undefined
  for (const f of list) {
    sequenceNumber = num(parseFmtpString(f)['sequence-number'])
    if (sequenceNumber !== undefined) break
  }
  sequenceNumber ??= fallbackSeq
  const layers = list.map(layerOf)
  return { sourceId, sequenceNumber, simulcast: layers.some((l) => l.rid !== undefined) || layers.length > 1, layers }
}

// Dasselbe aus dem Callback /controlVideoStreaming der Signalisierung:
// { sequenceNumber, controlInfo: [{ sourceId, fmtParamsList? , fmtParams? }] }
export function sendLimitsFromSignaling(cvs: unknown): SendLimits | null {
  if (!cvs || typeof cvs !== 'object') return null
  const c = cvs as { sequenceNumber?: unknown; controlInfo?: unknown }
  const first = Array.isArray(c.controlInfo) ? (c.controlInfo[0] as { sourceId?: unknown; fmtParamsList?: unknown; fmtParams?: unknown } | undefined) : undefined
  if (!first) return null
  const fmtParamsList = Array.isArray(first.fmtParamsList) ? first.fmtParamsList : [first.fmtParams]
  return parseSendLimits({ sourceId: first.sourceId, fmtParamsList }, num(String(c.sequenceNumber ?? '')))
}

// ---------------------------------------------------------------------------------------------------------------
// Steuerung

export type McpState = 'idle' | 'handshaking' | 'active' | 'timed-out' | 'closed'
export type HealthState = 'healthy' | 'unhealthy'
// Gibt eine Funktion zurück, die den Timer abbricht
export type SetTimer = (fn: () => void, ms: number) => () => void

export interface MediaControlOptions {
  // Einen fertigen Rahmen auf den Kanal legen; darf werfen, wenn der Kanal zu ist
  send(data: Uint8Array): void
  now?: () => number
  setTimer?: SetTimer
  log?(line: string): void
  capabilities?: McpCapability[]
  // Teams: 5 s Handshake, Heartbeat jede Sekunde, nach 5 s ohne Heartbeat gilt die Gegenrichtung als gestört
  handshakeTimeoutMs?: number
  heartbeatIntervalMs?: number
  heartbeatTimeoutMs?: number
  // Quellanfragen schon vor dem ack senden (Teams: aus)
  sendBeforeAck?: boolean
  // MSI unseres data-Stroms, falls schon bekannt
  sourceId?: number
  // 0: nicht zerteilen
  maxFrameSize?: number
  // Verlauf der dominanten Sprecher als MSIs, der aktuelle zuerst
  onDominantSpeakers?(history: number[]): void
  onSendLimits?(limits: SendLimits): void
  // Geschätzte Bandbreite in Bit/s (video_bw nur, wenn der Server sie mitschickt)
  onBandwidth?(bw: number, videoBw?: number): void
  onState?(state: McpState): void
  onHealth?(health: { uplink: HealthState; downlink: HealthState }): void
  onSourceRequestResult?(sequenceNumber: number, result: string): void
  // Quellanfragen, die über die Signalisierung gehen müssen (signalingSourceRequestBody)
  onFallback?(requests: SourceRequest[], reason: FallbackReason): void
}

const defaultSetTimer: SetTimer = (fn, ms) => {
  const h = setTimeout(fn, ms)
  return () => clearTimeout(h)
}

const NO_FEATURES: McpFeatures = { dsh: false, sr: false, vdclc: false, heartbeat: false }

export class MediaControl {
  private opts: MediaControlOptions
  private now: () => number
  private setTimer: SetTimer
  private log: (line: string) => void
  private caps: McpCapability[]
  private assembler: FrameAssembler
  private stateValue: McpState = 'idle'
  private featuresValue: McpFeatures = { ...NO_FEATURES }
  private frameSeq = 0
  private srSeq = 0
  private sourceId: number
  private queue: SourceRequest[] = []
  private cancelHandshake: (() => void) | null = null
  private cancelHeartbeat: (() => void) | null = null
  private lastHeartbeat = 0
  private uplink = 1
  private downlink = 1
  private lastSendLimitSeq = new Map<number, number | undefined>()
  private ignoredDataIds = new Set<number>()

  constructor(opts: MediaControlOptions) {
    this.opts = opts
    this.now = opts.now ?? Date.now
    this.setTimer = opts.setTimer ?? defaultSetTimer
    this.log = (line) => opts.log?.(`MCP: ${line}`)
    this.caps = CAPABILITY_ORDER.filter((c) => (opts.capabilities ?? DEFAULT_CAPABILITIES).includes(c))
    this.sourceId = opts.sourceId ?? SOURCE_ID_UNKNOWN
    this.assembler = new FrameAssembler(this.log)
  }

  get state(): McpState {
    return this.stateValue
  }

  get features(): McpFeatures {
    return { ...this.featuresValue }
  }

  // Wartende Quellanfragen (für Tests und Protokoll)
  get queued(): SourceRequest[] {
    return [...this.queue]
  }

  // MSI unseres data-Stroms aus dem Roster; gilt für die nächsten Rahmen
  setSourceId(id: number): void {
    this.sourceId = id
  }

  // Kanal ist offen: Handshake beginnen. Läuft schon einer oder ist die MCP aktiv, bleibt es dabei.
  open(): void {
    if (this.stateValue === 'handshaking' || this.stateValue === 'active') {
      this.log('Kanal schon verbunden, kein neuer Handshake')
      return
    }
    this.assembler.reset()
    this.frameSeq = 0
    this.featuresValue = { ...NO_FEATURES }
    this.setState('handshaking')
    this.log(`syn mit ${this.caps.join(', ') || 'nichts'}`)
    // Der Timer läuft auch, wenn das syn nicht rausging; sonst hingen wartende Anfragen fest
    this.sendMessages([{ type: 'syn', client_capabilities: [...this.caps] }])
    this.cancelHandshake?.()
    this.cancelHandshake = this.setTimer(() => this.onHandshakeTimeout(), this.opts.handshakeTimeoutMs ?? 5000)
    if (this.opts.sendBeforeAck && this.caps.includes('sr')) this.flushQueue()
  }

  receive(data: ArrayBuffer | ArrayBufferView): void {
    if (this.stateValue === 'closed') return
    for (const msg of this.assembler.push(data)) {
      if (msg.dataId !== DATA_ID_MEDIA_CONTROL) {
        if (!this.ignoredDataIds.has(msg.dataId)) this.log(`Daten-ID ${msg.dataId} wird nicht ausgewertet`)
        this.ignoredDataIds.add(msg.dataId)
        continue
      }
      let messages: McpMessage[]
      try {
        messages = decodeMcpPayload(msg.data)
      } catch (e) {
        this.log(`Nachricht verworfen (${(e as Error).message})`)
        continue
      }
      for (const m of messages) this.handle(m)
    }
  }

  // Videos bestellen: je Eintrag eine Quellanfrage für eine Empfangs-m-Zeile. Liefert die Anfragen mit ihrem Weg.
  requestVideo(subs: VideoSubscription[]): (SourceRequest & { route: SourceRequestRoute })[] {
    const out: (SourceRequest & { route: SourceRequestRoute })[] = []
    const fallback: SourceRequest[] = []
    for (const sub of subs) {
      const req: SourceRequest = { sequenceNumber: ++this.srSeq, controlInfo: controlInfoFor(sub) }
      if (sub.mid !== undefined) req.mid = sub.mid
      let route = this.route()
      if (route === 'mcp' && !this.sendMessages([sourceRequestMessage(req)])) route = 'signaling'
      if (route === 'queued') this.enqueue(req)
      if (route === 'signaling') fallback.push(req)
      out.push({ ...req, route })
    }
    if (fallback.length) this.fallback(fallback, this.fallbackReason())
    return out
  }

  // Sendegrenzen, die über die Signalisierung kamen (/controlVideoStreaming), mit derselben Reihenfolgeprüfung
  receiveSignalingSendLimits(controlVideoStreaming: unknown): void {
    const limits = sendLimitsFromSignaling(controlVideoStreaming)
    if (limits) this.deliverSendLimits(limits)
  }

  // Kanal zu: Timer stoppen, wartende Anfragen gehen an die Signalisierung
  close(): void {
    if (this.stateValue === 'closed') return
    this.cancelHandshake?.()
    this.cancelHandshake = null
    this.stopHeartbeat()
    this.assembler.reset()
    this.featuresValue = { ...NO_FEATURES }
    this.setState('closed')
    const queued = this.queue
    this.queue = []
    if (queued.length) this.fallback(queued, 'closed')
  }

  private route(): SourceRequestRoute {
    const wantsSr = this.caps.includes('sr')
    switch (this.stateValue) {
      case 'active':
        return this.featuresValue.sr ? 'mcp' : 'signaling'
      case 'handshaking':
        return wantsSr ? (this.opts.sendBeforeAck ? 'mcp' : 'queued') : 'signaling'
      case 'idle':
        return wantsSr ? 'queued' : 'signaling'
      default:
        return 'signaling'
    }
  }

  private fallbackReason(): FallbackReason {
    if (!this.caps.includes('sr')) return 'unsupported'
    switch (this.stateValue) {
      case 'active':
        return this.featuresValue.sr ? 'send-failed' : 'unsupported'
      case 'timed-out':
        return 'timeout'
      case 'closed':
        return 'closed'
      default:
        return 'send-failed'
    }
  }

  // Pro Empfangsplatz zählt nur die letzte Anfrage
  private enqueue(req: SourceRequest): void {
    const slot = (r: SourceRequest) => `${r.controlInfo.streamMsid}/${r.controlInfo.subStreamIndex ?? ''}`
    this.queue = this.queue.filter((q) => slot(q) !== slot(req))
    this.queue.push(req)
  }

  private flushQueue(): void {
    const queued = this.queue
    this.queue = []
    const failed = queued.filter((req) => !this.sendMessages([sourceRequestMessage(req)]))
    if (failed.length) this.fallback(failed, 'send-failed')
  }

  private fallback(requests: SourceRequest[], reason: FallbackReason): void {
    if (this.opts.onFallback) this.opts.onFallback(requests, reason)
    else this.log(`${requests.length} Quellanfrage(n) verworfen (${reason}, kein Weg über die Signalisierung)`)
  }

  private sendMessages(messages: McpMessage[]): boolean {
    const data = encodeMcpPayload(messages)
    try {
      const frames = encodeFrames(
        { dataId: DATA_ID_MEDIA_CONTROL, sourceId: this.sourceId, recipients: [RECIPIENT_MEDIA_CONTROL], data },
        this.frameSeq,
        this.opts.maxFrameSize ?? 0
      )
      this.frameSeq = (this.frameSeq + frames.length) & 0xffff
      for (const f of frames) this.opts.send(f)
      return true
    } catch (e) {
      this.log(`Senden fehlgeschlagen (${messages.map((m) => m.type).join(', ')}): ${(e as Error).message}`)
      return false
    }
  }

  private handle(m: McpMessage): void {
    switch (m.type) {
      case 'syn':
        return
      case 'ack':
        return this.onAck(m)
      case 'bwe':
        if (this.caps.includes('bwe') && typeof m.bw === 'number') this.opts.onBandwidth?.(m.bw, typeof m.video_bw === 'number' ? m.video_bw : undefined)
        return
      case 'dsh':
        // Teams wertet dsh auch vor dem ack aus
        if (this.caps.includes('dsh') && Array.isArray(m.history)) this.opts.onDominantSpeakers?.(m.history.map(Number).filter(Number.isFinite))
        return
      case 'sr_res':
        if (typeof m.sequenceNumber === 'number') this.opts.onSourceRequestResult?.(m.sequenceNumber, String(m.result))
        return
      case 'vdclc': {
        if (!this.featuresValue.vdclc) return
        const limits = parseSendLimits(m)
        if (limits) this.deliverSendLimits(limits)
        return
      }
      case 'heartbeat':
        if (!this.featuresValue.heartbeat) return
        this.lastHeartbeat = this.now()
        this.setUplink(m.state === 1 ? 1 : 0)
        this.checkDownlink()
        return
      default:
        this.log(`unbekannte Nachricht ${m.type}`)
    }
  }

  private onAck(m: McpMessage): void {
    const send = Array.isArray(m.send_capabilities) ? m.send_capabilities : []
    const recv = Array.isArray(m.receive_capabilities) ? m.receive_capabilities : []
    this.featuresValue = {
      dsh: this.caps.includes('dsh') && send.includes('dsh'),
      sr: this.caps.includes('sr') && recv.includes('sr'),
      vdclc: this.caps.includes('vdclc') && send.includes('vdclc'),
      heartbeat: this.caps.includes('heartbeat') && send.includes('heartbeat')
    }
    const f = this.featuresValue
    this.log(`ack: dsh ${f.dsh}, sr ${f.sr}, vdclc ${f.vdclc}, heartbeat ${f.heartbeat}`)
    this.cancelHandshake?.()
    this.cancelHandshake = null
    this.setState('active')
    this.uplink = 0
    this.downlink = 0
    this.lastHeartbeat = this.now()
    if (f.heartbeat && !this.cancelHeartbeat) this.scheduleHeartbeat()
    if (!this.queue.length) return
    if (f.sr) this.flushQueue()
    else {
      const queued = this.queue
      this.queue = []
      this.fallback(queued, 'unsupported')
    }
  }

  private onHandshakeTimeout(): void {
    this.cancelHandshake = null
    if (this.stateValue !== 'handshaking') return
    this.log(`kein ack nach ${this.opts.handshakeTimeoutMs ?? 5000} ms`)
    this.setState('timed-out')
    const queued = this.queue
    this.queue = []
    if (queued.length) this.fallback(queued, 'timeout')
  }

  private deliverSendLimits(limits: SendLimits): void {
    const prev = this.lastSendLimitSeq.get(limits.sourceId)
    if (prev !== undefined && limits.sequenceNumber !== undefined && limits.sequenceNumber < prev) {
      this.log(`veraltete Sendegrenzen für ${limits.sourceId} verworfen (${limits.sequenceNumber} < ${prev})`)
      return
    }
    this.lastSendLimitSeq.set(limits.sourceId, limits.sequenceNumber)
    this.opts.onSendLimits?.(limits)
  }

  private scheduleHeartbeat(): void {
    this.cancelHeartbeat = this.setTimer(() => {
      this.cancelHeartbeat = null
      if (this.stateValue !== 'active') return
      this.checkDownlink()
      this.sendMessages([{ type: 'heartbeat', state: this.downlink }])
      this.scheduleHeartbeat()
    }, this.opts.heartbeatIntervalMs ?? 1000)
  }

  private stopHeartbeat(): void {
    this.cancelHeartbeat?.()
    this.cancelHeartbeat = null
    this.uplink = 1
    this.downlink = 1
  }

  // Unser Empfang: gestört, wenn zu lange kein Heartbeat kam. Das schicken wir im eigenen Heartbeat als state mit.
  private checkDownlink(): void {
    const next = this.now() - this.lastHeartbeat > (this.opts.heartbeatTimeoutMs ?? 5000) ? 1 : 0
    if (next === this.downlink) return
    this.downlink = next
    this.log(next ? 'Heartbeat vom Server ausgeblieben' : 'Heartbeat vom Server wieder da')
    this.reportHealth()
  }

  // Unser Senden: so, wie der Server es im state seines Heartbeats meldet
  private setUplink(next: number): void {
    if (next === this.uplink) return
    this.uplink = next
    this.log(next ? 'Server meldet gestörten Empfang' : 'Server empfängt wieder')
    this.reportHealth()
  }

  private reportHealth(): void {
    this.opts.onHealth?.({ uplink: this.uplink ? 'unhealthy' : 'healthy', downlink: this.downlink ? 'unhealthy' : 'healthy' })
  }

  private setState(s: McpState): void {
    if (s === this.stateValue) return
    this.stateValue = s
    this.opts.onState?.(s)
  }
}
