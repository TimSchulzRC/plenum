import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import {
  DATA_ID_BOT,
  DATA_ID_MEDIA_CONTROL,
  FrameAssembler,
  MediaControl,
  RECIPIENT_MEDIA_CONTROL,
  SOURCE_ID_UNKNOWN,
  acceptsChannelId,
  decodeFrame,
  decodeMcpPayload,
  encodeFrame,
  encodeMcpPayload,
  type DataMessage,
  type McpMessage,
  type McpState,
  type MediaControlOptions
} from '../src/shared/calling/media-control.ts'

// Eine Nachricht zerteilt, wie ein Sender mit eingeschalteter Zerteilung sie schickt: Anfangsbit nur im ersten
// Stück, Folgenummer je Stück, Zahl der weiteren Stücke in jedem Stück. `size`: Nutzdaten je Stück.
function fragments(msg: DataMessage, firstSeq: number, size: number): Uint8Array[] {
  const count = Math.ceil(msg.data.length / size)
  return Array.from({ length: count }, (_, i) => {
    const frame = encodeFrame({ ...msg, data: msg.data.subarray(i * size, (i + 1) * size) }, firstSeq + i)
    if (i > 0) frame[2] &= 0x7f
    frame[5] = count - 1
    return frame
  })
}

// MediaControl mit Mitschnitt der gesendeten Nachrichten, der Zustände und des Protokolls
function setup(extra: Partial<MediaControlOptions> = {}) {
  const frames: Uint8Array[] = []
  const states: McpState[] = []
  const logs: string[] = []
  const mc = new MediaControl({
    send: (b) => void frames.push(b),
    log: (l) => void logs.push(l),
    onState: (s) => void states.push(s),
    ...extra
  })
  const sent = () => {
    const asm = new FrameAssembler()
    return frames.flatMap((f) => asm.push(f)).flatMap((m) => decodeMcpPayload(m.data))
  }
  const sentRequests = () => sent().filter((m) => m.type === 'sr').map((m) => (m.controlVideoStreaming as { controlInfo: { sourceId: number } }).controlInfo.sourceId)
  const state = () => states.at(-1) ?? 'idle'
  return { mc, frames, sent, sentRequests, state, states, logs }
}

// Eine Nachricht vom Server, wie sie über den Kanal kommt
function fromServer(messages: McpMessage[], seq = 0): Uint8Array {
  return encodeFrame({ dataId: DATA_ID_MEDIA_CONTROL, sourceId: 0xfffffffc, recipients: [0x01020304], data: encodeMcpPayload(messages) }, seq)
}

const ACK = { type: 'ack', send_capabilities: ['dsh', 'bwe'], receive_capabilities: ['sr'] }

// Der Handshake-Timer läuft auf einer Uhr zum Weiterdrehen
beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }))
afterEach(() => mock.timers.reset())

test('Kanal: Teams nimmt nur gerade IDs', () => {
  assert.equal(acceptsChannelId(0), true)
  assert.equal(acceptsChannelId(2), true)
  assert.equal(acceptsChannelId(1), false)
  assert.equal(acceptsChannelId(null), false)
})

test('Rahmen: Kopf Byte für Byte wie bei Teams', () => {
  const frame = encodeFrame({ dataId: 18, sourceId: SOURCE_ID_UNKNOWN, recipients: [RECIPIENT_MEDIA_CONTROL], data: new Uint8Array([1, 0x5b, 0x5d]) }, 0x0102)
  assert.deepEqual(
    [...frame],
    [0x10, 0x0f, 0x92, 0x01, 0x02, 0x00, 0xff, 0xff, 0xff, 0xfe, 0x01, 0xff, 0xff, 0xff, 0xfc, 0x01, 0x5b, 0x5d]
  )
  const { header, payload } = decodeFrame(frame)
  assert.deepEqual(header, {
    version: 1,
    headerLength: 15,
    start: true,
    dataId: 18,
    seq: 0x0102,
    following: 0,
    sourceId: SOURCE_ID_UNKNOWN,
    recipients: [RECIPIENT_MEDIA_CONTROL]
  })
  assert.deepEqual([...payload], [1, 0x5b, 0x5d])
})

test('Rahmen: Rundlauf mit mehreren und ohne Empfänger', () => {
  const asm = new FrameAssembler()
  const data = new TextEncoder().encode('hallo')
  const many = encodeFrame({ dataId: 0, sourceId: 7, recipients: [11, 12, 0xfffffff0], data }, 3)
  assert.equal(decodeFrame(many).header.headerLength, 23)
  assert.deepEqual(asm.push(many), [{ dataId: 0, sourceId: 7, recipients: [11, 12, 0xfffffff0], data }])
  const none = encodeFrame({ dataId: 63, sourceId: 0, recipients: [], data: new Uint8Array() }, 0)
  assert.equal(none.length, 11)
  assert.deepEqual(asm.push(none.buffer as ArrayBuffer), [{ dataId: 63, sourceId: 0, recipients: [], data: new Uint8Array() }])
})

test('Rahmen: Sicht mit Versatz in einem größeren Puffer', () => {
  const frame = encodeFrame({ dataId: 18, sourceId: 5, recipients: [6], data: new Uint8Array([1, 2, 3]) }, 9)
  const big = new Uint8Array(frame.length + 7)
  big.set(frame, 4)
  const [msg] = new FrameAssembler().push(big.subarray(4, 4 + frame.length))
  assert.deepEqual([...msg.data], [1, 2, 3])
  assert.equal(msg.sourceId, 5)
})

test('Zerteilung: Stücke über den Überlauf der Folgenummer ergeben das Ganze', () => {
  const data = Uint8Array.from({ length: 100 }, (_, i) => i)
  const frames = fragments({ dataId: 18, sourceId: 42, recipients: [1, 2], data }, 65534, 21)
  assert.deepEqual(
    frames.map((f) => decodeFrame(f).header.seq),
    [65534, 65535, 0, 1, 2]
  )
  const asm = new FrameAssembler()
  assert.deepEqual(
    frames.flatMap((f) => asm.push(f)),
    [{ dataId: 18, sourceId: 42, recipients: [1, 2], data }]
  )
})

test('Zerteilung: Lücke verwirft die Nachricht, Fortsetzung ohne Anfang wird ignoriert', () => {
  const logs: string[] = []
  const asm = new FrameAssembler((l) => logs.push(l))
  const data = Uint8Array.from({ length: 30 }, (_, i) => i)
  const frames = fragments({ dataId: 18, sourceId: 1, recipients: [], data }, 10, 10)
  assert.equal(frames.length, 3)
  assert.deepEqual(asm.push(frames[0]), [])
  assert.deepEqual(asm.push(frames[2]), [])
  assert.deepEqual(asm.push(frames[1]), [])
  assert.match(logs.join('\n'), /Lücke/)
  assert.match(logs.join('\n'), /ohne Anfang/)
  // Die nächste ganze Nachricht kommt wieder durch
  const again = fragments({ dataId: 18, sourceId: 1, recipients: [], data }, 13, 10)
  assert.deepEqual(
    again.flatMap((f) => asm.push(f)).map((m) => m.data),
    [data]
  )
})

test('Zerteilung: zwei Daten-IDs verschränkt, neuer Anfang verwirft Unfertiges', () => {
  const asm = new FrameAssembler()
  const a = fragments({ dataId: 18, sourceId: 1, recipients: [], data: new Uint8Array(30).fill(1) }, 0, 10)
  const b = fragments({ dataId: 0, sourceId: 2, recipients: [], data: new Uint8Array(30).fill(2) }, 0, 10)
  const out = [a[0], b[0], a[1], b[1], a[2], b[2]].flatMap((f) => asm.push(f))
  assert.deepEqual(
    out.map((m) => [m.dataId, m.data.length, m.data[0]]),
    [
      [18, 30, 1],
      [0, 30, 2]
    ]
  )
  const c = fragments({ dataId: 18, sourceId: 1, recipients: [], data: new Uint8Array(30).fill(3) }, 3, 10)
  const d = encodeFrame({ dataId: 18, sourceId: 1, recipients: [], data: new Uint8Array([4]) }, 9)
  assert.deepEqual(asm.push(c[0]), [])
  assert.deepEqual(
    asm.push(d).map((m) => [...m.data]),
    [[4]]
  )
  assert.deepEqual(asm.push(c[1]), [])
})

test('Rahmen: kaputte Rahmen und zu große Daten-ID', () => {
  const asm = new FrameAssembler()
  assert.deepEqual(asm.push(new Uint8Array(5)), [])
  const bad = encodeFrame({ dataId: 18, sourceId: 1, recipients: [1, 2], data: new Uint8Array() }, 0)
  bad[1] = 12 // Kopflänge kleiner als 11 + 4 · 2
  assert.deepEqual(asm.push(bad), [])
  assert.throws(() => encodeFrame({ dataId: 64, sourceId: 1, recipients: [], data: new Uint8Array() }, 0))
})

test('Handshake: syn mit Teams-Fähigkeiten, ack schaltet frei und stoppt den Timer', () => {
  const { mc, frames, sent, state, states } = setup()
  mc.open()
  assert.equal(frames.length, 1)
  const { header } = decodeFrame(frames[0])
  assert.equal(header.dataId, 18)
  assert.equal(header.sourceId, SOURCE_ID_UNKNOWN)
  assert.deepEqual(header.recipients, [RECIPIENT_MEDIA_CONTROL])
  assert.deepEqual(sent(), [{ type: 'syn', client_capabilities: ['dsh', 'bwe', 'sr'] }])
  assert.equal(state(), 'handshaking')

  mc.receive(fromServer([ACK]).buffer as ArrayBuffer)
  assert.equal(state(), 'active')
  mock.timers.tick(10_000)
  assert.deepEqual(states, ['handshaking', 'active'])

  // Zweites open auf dem verbundenen Kanal: kein neuer Handshake
  mc.open()
  assert.equal(frames.length, 1)
})

test('Quell-ID aus dem Roster gilt für die nächsten Rahmen, Folgenummern zählen weiter', () => {
  const { mc, frames } = setup()
  mc.setSourceId(4711)
  mc.open()
  assert.equal(decodeFrame(frames[0]).header.sourceId, 4711)
  mc.setSourceId(4712)
  mc.requestVideo([{ sourceId: 1, streamMsid: 1 }])
  assert.equal(frames.length, 1)
  mc.receive(fromServer([{ type: 'ack', send_capabilities: [], receive_capabilities: ['sr'] }]))
  assert.equal(frames.length, 2)
  assert.equal(decodeFrame(frames[1]).header.sourceId, 4712)
  assert.equal(decodeFrame(frames[1]).header.seq, 1)
})

test('Quellanfrage: Nachricht wie bei Teams', () => {
  const { mc, sent } = setup()
  mc.open()
  mc.receive(fromServer([ACK]))
  mc.requestVideo([
    { sourceId: 1001, streamMsid: 1234 },
    { sourceId: 1002, streamMsid: 1300, sharing: true },
    { sourceId: -1, streamMsid: 1234 }
  ])
  assert.deepEqual(sent().slice(1), [
    {
      type: 'sr',
      controlVideoStreaming: {
        sequenceNumber: 1,
        controlInfo: { sourceId: 1001, streamMsid: 1234, fmtParams: [{ 'max-fs': 3600, 'max-mbps': 108000, 'max-fps': 3000, 'profile-level-id': '64001f' }] }
      }
    },
    {
      type: 'sr',
      controlVideoStreaming: {
        sequenceNumber: 2,
        controlInfo: { sourceId: 1002, streamMsid: 1300, fmtParams: [{ 'max-fs': 8160, 'max-mbps': 135000, 'max-fps': 1500, 'profile-level-id': '64001f' }] }
      }
    },
    {
      type: 'sr',
      controlVideoStreaming: {
        sequenceNumber: 3,
        controlInfo: { sourceId: -1, streamMsid: 1234, fmtParams: [{ 'max-fs': 3600, 'max-mbps': 108000, 'max-fps': 3000, 'profile-level-id': '64001f' }] }
      }
    }
  ])
})

test('Warteschlange: vor dem ack gesammelt, je m-Zeile nur die letzte, nach dem ack gesendet', () => {
  const { mc, frames, sent } = setup()
  mc.requestVideo([{ sourceId: 1, streamMsid: 1300 }])
  assert.equal(frames.length, 0)
  mc.open()
  mc.requestVideo([
    { sourceId: 2, streamMsid: 1300 },
    { sourceId: 3, streamMsid: 1301 }
  ])
  assert.equal(frames.length, 1)
  mc.receive(fromServer([ACK]))
  type Sr = { sequenceNumber: number; controlInfo: { sourceId: number } }
  assert.deepEqual(
    sent()
      .slice(1)
      .map((m) => m.controlVideoStreaming as Sr)
      .map((c) => [c.sequenceNumber, c.controlInfo.sourceId]),
    [
      [2, 2],
      [3, 3]
    ]
  )
})

test('Kein ack nach 5 s: Wartendes fällt weg, spätes ack schaltet trotzdem frei', () => {
  const { mc, state, logs, sentRequests } = setup()
  mc.open()
  mc.requestVideo([{ sourceId: 9, streamMsid: 1300 }])
  mock.timers.tick(4999)
  assert.equal(state(), 'handshaking')
  mock.timers.tick(1)
  assert.equal(state(), 'timed-out')
  assert.ok(logs.includes('MCP: 1 Quellanfrage(n) verworfen (timeout)'))
  mc.requestVideo([{ sourceId: 9, streamMsid: 1300 }])
  assert.equal(logs.filter((l) => l.endsWith('(timeout)')).length, 2)
  mc.receive(fromServer([ACK]))
  assert.equal(state(), 'active')
  mc.requestVideo([{ sourceId: 9, streamMsid: 1300 }])
  assert.deepEqual(sentRequests(), [9])
})

test('Server nimmt keine Quellanfragen: nichts geht über die MCP', () => {
  const { mc, logs, sentRequests } = setup()
  mc.open()
  mc.requestVideo([{ sourceId: 1, streamMsid: 1300 }])
  mc.receive(fromServer([{ type: 'ack', send_capabilities: ['dsh'], receive_capabilities: [] }]))
  mc.requestVideo([{ sourceId: 2, streamMsid: 1300 }])
  assert.equal(logs.filter((l) => l.endsWith('(unsupported)')).length, 2)
  assert.deepEqual(sentRequests(), [])
})

test('Senden wirft: Quellanfrage fällt weg', () => {
  let broken = false
  const { mc, logs } = setup({
    send: () => {
      if (broken) throw new Error('Kanal zu')
    }
  })
  mc.open()
  mc.receive(fromServer([ACK]))
  broken = true
  mc.requestVideo([{ sourceId: 1, streamMsid: 1300 }])
  assert.ok(logs.some((l) => l.startsWith('MCP: Senden fehlgeschlagen (sr)')))
  assert.ok(logs.includes('MCP: 1 Quellanfrage(n) verworfen (send-failed)'))
})

test('Schließen: Timer weg, Wartendes fällt weg, neuer Kanal startet neu', () => {
  const { mc, frames, sent, state, logs } = setup()
  mc.open()
  mc.requestVideo([{ sourceId: 1, streamMsid: 1300 }])
  mc.close()
  assert.equal(state(), 'closed')
  assert.ok(logs.includes('MCP: 1 Quellanfrage(n) verworfen (closed)'))
  mock.timers.tick(10_000)
  mc.receive(fromServer([ACK]))
  assert.equal(state(), 'closed')
  mc.open()
  assert.equal(state(), 'handshaking')
  assert.equal(decodeFrame(frames[frames.length - 1]).header.seq, 0)
  assert.equal(sent().filter((m) => m.type === 'syn').length, 2)
})

test('dsh vom Server, auch vor dem ack und zerteilt; bwe und sr_res bleiben still', () => {
  const speakers: number[][] = []
  const { mc, logs } = setup({ onDominantSpeakers: (h) => speakers.push(h) })
  mc.open()
  mc.receive(fromServer([{ type: 'dsh', history: [300, 200, '100'] }]))
  const messages = [ACK, { type: 'bwe', bw: 1_500_000 }, { type: 'sr_res', sequenceNumber: 4, result: 'ok' }, { type: 'dsh', history: [200] }]
  const big = fragments({ dataId: DATA_ID_MEDIA_CONTROL, sourceId: 0xfffffffc, recipients: [1], data: encodeMcpPayload(messages) }, 1, 25)
  assert.ok(big.length > 1)
  for (const f of big) mc.receive(f)
  assert.deepEqual(speakers, [[300, 200, 100], [200]])
  assert.ok(!logs.some((l) => l.includes('unbekannte')))
})

test('Bot-Daten (Daten-ID 3) gehen zusammengesetzt an onBotData', () => {
  const got: string[] = []
  const { mc } = setup({ onBotData: (d) => void got.push(new TextDecoder().decode(d)) })
  const json = JSON.stringify({ recognitionResults: [{ id: 'bot/1', text: 'Hallo zusammen, alle da?' }] })
  for (const f of fragments({ dataId: DATA_ID_BOT, sourceId: 7, recipients: [], data: new TextEncoder().encode(json) }, 0, 20)) mc.receive(f)
  assert.deepEqual(got, [json])
})

test('Unbekanntes, falsche Version, kaputtes JSON und fremde Daten-IDs', () => {
  const { mc, logs, state } = setup()
  mc.open()
  mc.receive(fromServer([{ type: 'neu' }]))
  const wrongVersion = encodeFrame({ dataId: 18, sourceId: 1, recipients: [], data: new Uint8Array([2, 0x5b, 0x5d]) }, 0)
  const badJson = encodeFrame({ dataId: 18, sourceId: 1, recipients: [], data: new Uint8Array([1, 0x7b]) }, 0)
  const other = encodeFrame({ dataId: 32, sourceId: 1, recipients: [], data: new Uint8Array([1]) }, 0)
  for (const f of [wrongVersion, badJson, other, other]) mc.receive(f)
  const text = logs.join('\n')
  assert.match(text, /unbekannte Nachricht neu/)
  assert.match(text, /Version 2/)
  assert.match(text, /Daten-ID 32/)
  assert.equal(logs.filter((l) => l.includes('Daten-ID 32')).length, 1)
  assert.equal(state(), 'handshaking')
})
