// Steuerkanal für Medien in Besprechungen ("media control plane", MCP), so wie Teams' Browser-Client ihn über den
// WebRTC-Datenkanal `main-channel` spricht. In Besprechungen schickt der Medienserver das Video eines Teilnehmers erst
// auf eine unserer Empfangs-m-Zeilen, wenn wir es mit einer Quellanfrage (`sr`) bestellen. Über denselben Kanal kommt
// der Sprecherverlauf (`dsh`).
//
// Rein: kein RTCPeerConnection. Senden kommt von außen.
//
// Einbau in die Medienschicht:
//
//   const dc = pc.createDataChannel(MAIN_CHANNEL_LABEL, MAIN_CHANNEL_OPTIONS)
//   dc.binaryType = 'arraybuffer'
//   const mc = new MediaControl({ send: (b) => dc.send(b), onDominantSpeakers })
//   dc.onopen = () => acceptsChannelId(dc.id) && mc.open()
//   dc.onmessage = (e) => mc.receive(e.data)
//   dc.onclose = () => mc.close()
//   mc.requestVideo([{ sourceId: msiAusDemRoster, streamMsid: xSourceStreamIdDerMZeile }])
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
//   danach     Nutzdaten; bei der MCP (Daten-ID 18) ein Byte 0x01 und ein JSON-Array von Nachrichten, bei den
//              Bots (Daten-ID 3) JSON ohne Versionsbyte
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

// Daten-IDs auf dem Kanal: 0 Ereignisse an andere Teilnehmer, 3 Bots (Transkript, Untertitel), 18 MCP, 32 Videoabos
// im 1:1-Anruf (bei Teams aus). Ausgewertet wird die MCP, die Bot-Daten gehen an onBotData.
export const DATA_ID_BOT = 3
export const DATA_ID_MEDIA_CONTROL = 18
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

// Eine Nachricht als ein Rahmen, ohne Zerteilung (wie Teams)
export function encodeFrame(msg: DataMessage, seq: number): Uint8Array {
  if (!Number.isInteger(msg.dataId) || msg.dataId < 0 || msg.dataId > 63) throw new Error(`Daten-ID ${msg.dataId} passt nicht in 6 Bit`)
  if (msg.recipients.length > 255) throw new Error('Mehr als 255 Empfänger')
  const headerLength = BASE_HEADER + 4 * msg.recipients.length
  const frame = new Uint8Array(headerLength + msg.data.length)
  const view = new DataView(frame.buffer)
  view.setUint8(0, (FRAME_VERSION << 4) | (headerLength >> 8))
  view.setUint8(1, headerLength & 0xff)
  view.setUint8(2, 0x80 | msg.dataId)
  view.setUint16(3, seq & 0xffff)
  view.setUint8(5, 0)
  view.setUint32(6, msg.sourceId >>> 0)
  view.setUint8(10, msg.recipients.length)
  msg.recipients.forEach((r, i) => view.setUint32(BASE_HEADER + 4 * i, r >>> 0))
  frame.set(msg.data, headerLength)
  return frame
}

// Kopf eines Rahmens lesen; wirft bei kaputten Rahmen
export function decodeFrame(bytes: Uint8Array): { header: FrameHeader; payload: Uint8Array } {
  if (bytes.length < BASE_HEADER) throw new Error(`Rahmen mit ${bytes.length} Byte ist zu kurz`)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const headerLength = ((bytes[0] & 0x0f) << 8) | bytes[1]
  const count = bytes[10]
  if (headerLength < BASE_HEADER + 4 * count || headerLength > bytes.length) throw new Error(`Kopflänge ${headerLength} passt nicht zum Rahmen`)
  return {
    header: {
      version: bytes[0] >> 4,
      headerLength,
      start: (bytes[2] & 0x80) !== 0,
      dataId: bytes[2] & 0x3f,
      seq: view.getUint16(3),
      following: bytes[5],
      sourceId: view.getUint32(6),
      recipients: Array.from({ length: count }, (_, i) => view.getUint32(BASE_HEADER + 4 * i))
    },
    payload: bytes.subarray(headerLength)
  }
}

function toBytes(data: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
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

  constructor(log: (line: string) => void = () => {}) {
    this.log = log
  }

  push(data: ArrayBuffer | ArrayBufferView): DataMessage[] {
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

// Fähigkeiten im `syn`, wie Teams sie anbietet; vdclc, heartbeat, ssbwe und leave sind dort aus. Der Server nennt
// im `ack` unter `send_capabilities`, was er schickt (dsh, vdclc, heartbeat, sr_res), unter `receive_capabilities`,
// was er annimmt (sr, ssbwe, leave).
const CLIENT_CAPABILITIES = ['dsh', 'bwe', 'sr']

// Teams wartet 5 s auf das ack
const HANDSHAKE_TIMEOUT_MS = 5000

// ---------------------------------------------------------------------------------------------------------------
// Videoabos (Quellanfragen)

// Empfangsgrenzen einer Anfrage wie bei Teams: Kamera 720p mit 30 fps, Bildschirm 1080p mit 15 fps. max-fs in
// Makroblöcken (16 × 16), max-fps in Hundertstel Bildern pro Sekunde, max-mbps auf Teams' Stufen aufgerundet
// (… 67500, 108000, 135000, 198000 …), H.264-Profil High Level 3.1. Mit mehreren Kacheln verkleinert Teams die Höhe
// (2 → 720, 3 → 540, ab 4 → 360); Plenum bestellt immer die Vorgabe.
interface FmtParams {
  'max-fs': number
  'max-mbps': number
  'max-fps': number
  'profile-level-id': string
}
const FMT_PARAMS: Record<'video' | 'sharing', FmtParams> = {
  video: { 'max-fs': 3600, 'max-mbps': 108000, 'max-fps': 3000, 'profile-level-id': '64001f' },
  sharing: { 'max-fs': 8160, 'max-mbps': 135000, 'max-fps': 1500, 'profile-level-id': '64001f' }
}

export interface VideoSubscription {
  // MSI der Quelle aus dem Roster (endpoints[].call.mediaStreams[].sourceId); -1 beendet das Abo auf dieser m-Zeile
  sourceId: number
  // a=x-source-streamid der Empfangs-m-Zeile (ohne das Attribut: Index der m-Zeile + 10)
  streamMsid: number
  // Bildschirmfreigabe statt Kamera
  sharing?: boolean
}

interface SourceRequest {
  sequenceNumber: number
  controlInfo: { sourceId: number; streamMsid: number; fmtParams: FmtParams[] }
}

// Warum Quellanfragen verworfen werden. unsupported: Der Server nimmt sie laut ack nicht über die MCP an.
type DropReason = 'timeout' | 'unsupported' | 'closed' | 'send-failed'

// ---------------------------------------------------------------------------------------------------------------
// Steuerung

export type McpState = 'idle' | 'handshaking' | 'active' | 'timed-out' | 'closed'

export interface MediaControlOptions {
  // Einen fertigen Rahmen auf den Kanal legen; darf werfen, wenn der Kanal zu ist
  send(data: Uint8Array): void
  log?(line: string): void
  // Verlauf der dominanten Sprecher als MSIs, der aktuelle zuerst
  onDominantSpeakers?(history: number[]): void
  // Nachricht eines Bots (Daten-ID 3), zusammengesetzt
  onBotData?(data: Uint8Array): void
  onState?(state: McpState): void
}

export class MediaControl {
  private opts: MediaControlOptions
  private log: (line: string) => void
  private assembler: FrameAssembler
  private state: McpState = 'idle'
  // Der Server nimmt Quellanfragen über die MCP an (laut ack)
  private srAccepted = false
  private frameSeq = 0
  private srSeq = 0
  private sourceId = SOURCE_ID_UNKNOWN
  // Quellanfragen, die auf das ack warten; je Empfangs-m-Zeile nur die letzte
  private queue: SourceRequest[] = []
  private handshakeTimer: ReturnType<typeof setTimeout> | undefined
  private ignoredDataIds = new Set<number>()

  constructor(opts: MediaControlOptions) {
    this.opts = opts
    this.log = (line) => opts.log?.(`MCP: ${line}`)
    this.assembler = new FrameAssembler(this.log)
  }

  // MSI unseres data-Stroms aus dem Roster; gilt für die nächsten Rahmen
  setSourceId(id: number): void {
    this.sourceId = id
  }

  // Kanal ist offen: Handshake beginnen. Läuft schon einer oder ist die MCP aktiv, bleibt es dabei.
  open(): void {
    if (this.state === 'handshaking' || this.state === 'active') {
      this.log('Kanal schon verbunden, kein neuer Handshake')
      return
    }
    this.assembler.reset()
    this.frameSeq = 0
    this.srAccepted = false
    this.setState('handshaking')
    this.log(`syn mit ${CLIENT_CAPABILITIES.join(', ')}`)
    // Der Timer läuft auch, wenn das syn nicht rausging; sonst hingen wartende Anfragen fest
    this.sendMessages([{ type: 'syn', client_capabilities: CLIENT_CAPABILITIES }])
    clearTimeout(this.handshakeTimer)
    this.handshakeTimer = setTimeout(() => this.onHandshakeTimeout(), HANDSHAKE_TIMEOUT_MS)
  }

  receive(data: ArrayBuffer | ArrayBufferView): void {
    if (this.state === 'closed') return
    for (const msg of this.assembler.push(data)) {
      if (msg.dataId === DATA_ID_BOT && this.opts.onBotData) {
        this.opts.onBotData(msg.data)
        continue
      }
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

  // Videos bestellen: je Eintrag eine Quellanfrage für eine Empfangs-m-Zeile. Vor dem ack warten sie.
  requestVideo(subs: VideoSubscription[]): void {
    const dropped: SourceRequest[] = []
    for (const sub of subs) {
      const fmtParams = [sub.sharing ? FMT_PARAMS.sharing : FMT_PARAMS.video]
      const req: SourceRequest = { sequenceNumber: ++this.srSeq, controlInfo: { sourceId: sub.sourceId, streamMsid: sub.streamMsid, fmtParams } }
      if (this.state === 'idle' || this.state === 'handshaking') this.enqueue(req)
      else if (!this.srAccepted || !this.sendRequest(req)) dropped.push(req)
    }
    this.drop(dropped, this.dropReason())
  }

  // Kanal zu: Timer stoppen, wartende Anfragen verwerfen
  close(): void {
    if (this.state === 'closed') return
    clearTimeout(this.handshakeTimer)
    this.assembler.reset()
    this.srAccepted = false
    this.setState('closed')
    this.drop(this.takeQueue(), 'closed')
  }

  private enqueue(req: SourceRequest): void {
    this.queue = [...this.queue.filter((q) => q.controlInfo.streamMsid !== req.controlInfo.streamMsid), req]
  }

  private takeQueue(): SourceRequest[] {
    const queued = this.queue
    this.queue = []
    return queued
  }

  // Warum nach dem Handshake nichts über die MCP geht
  private dropReason(): DropReason {
    if (this.state === 'timed-out') return 'timeout'
    if (this.state === 'closed') return 'closed'
    return this.srAccepted ? 'send-failed' : 'unsupported'
  }

  private drop(requests: SourceRequest[], reason: DropReason): void {
    if (requests.length) this.log(`${requests.length} Quellanfrage(n) verworfen (${reason})`)
  }

  private sendRequest(req: SourceRequest): boolean {
    return this.sendMessages([{ type: 'sr', controlVideoStreaming: req }])
  }

  private sendMessages(messages: McpMessage[]): boolean {
    try {
      const frame = encodeFrame({ dataId: DATA_ID_MEDIA_CONTROL, sourceId: this.sourceId, recipients: [RECIPIENT_MEDIA_CONTROL], data: encodeMcpPayload(messages) }, this.frameSeq)
      this.frameSeq = (this.frameSeq + 1) & 0xffff
      this.opts.send(frame)
      return true
    } catch (e) {
      this.log(`Senden fehlgeschlagen (${messages.map((m) => m.type).join(', ')}): ${(e as Error).message}`)
      return false
    }
  }

  private handle(m: McpMessage): void {
    switch (m.type) {
      case 'ack':
        return this.onAck(m)
      case 'dsh':
        // Teams wertet dsh auch vor dem ack aus
        if (Array.isArray(m.history)) this.opts.onDominantSpeakers?.(m.history.map(Number).filter(Number.isFinite))
        return
      // Echo des syn, Bandbreitenschätzung, Antworten auf Quellanfragen und nicht angebotene Arten
      case 'syn':
      case 'bwe':
      case 'sr_res':
      case 'vdclc':
      case 'heartbeat':
        return
      default:
        this.log(`unbekannte Nachricht ${m.type}`)
    }
  }

  private onAck(m: McpMessage): void {
    const send = Array.isArray(m.send_capabilities) ? m.send_capabilities : []
    const recv = Array.isArray(m.receive_capabilities) ? m.receive_capabilities : []
    this.srAccepted = recv.includes('sr')
    this.log(`ack: dsh ${send.includes('dsh')}, sr ${this.srAccepted}`)
    clearTimeout(this.handshakeTimer)
    this.setState('active')
    const queued = this.takeQueue()
    if (this.srAccepted) this.drop(queued.filter((req) => !this.sendRequest(req)), 'send-failed')
    else this.drop(queued, 'unsupported')
  }

  private onHandshakeTimeout(): void {
    if (this.state !== 'handshaking') return
    this.log(`kein ack nach ${HANDSHAKE_TIMEOUT_MS} ms`)
    this.setState('timed-out')
    this.drop(this.takeQueue(), 'timeout')
  }

  private setState(s: McpState): void {
    if (s === this.state) return
    this.state = s
    this.opts.onState?.(s)
  }
}
