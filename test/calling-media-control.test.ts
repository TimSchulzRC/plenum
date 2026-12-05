import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DATA_ID_MEDIA_CONTROL,
  FrameAssembler,
  MAIN_CHANNEL_LABEL,
  MAIN_CHANNEL_OPTIONS,
  MediaControl,
  RECIPIENT_MEDIA_CONTROL,
  SOURCE_ID_UNKNOWN,
  acceptsChannelId,
  decodeFrame,
  decodeMcpPayload,
  encodeFrame,
  encodeFrames,
  encodeMcpPayload,
  maxMbpsFor,
  parseSendLimits,
  receiveFmtParams,
  sendLimitsFromSignaling,
  signalingSourceRequestBody,
  type FallbackReason,
  type McpMessage,
  type MediaControlOptions,
  type SendLimits,
  type SourceRequest
} from '../src/shared/calling/media-control.ts'

// Uhr und Timer zum Weiterdrehen
function fakeClock() {
  let t = 0
  let next = 1
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    now: () => t,
    setTimer: (fn: () => void, ms: number) => {
      const id = next++
      timers.set(id, { at: t + ms, fn })
      return () => void timers.delete(id)
    },
    pending: () => timers.size,
    advance(ms: number) {
      const end = t + ms
      for (;;) {
        let due: [number, { at: number; fn: () => void }] | undefined
        for (const e of timers) if (e[1].at <= end && (!due || e[1].at < due[1].at)) due = e
        if (!due) break
        timers.delete(due[0])
        t = due[1].at
        due[1].fn()
      }
      t = end
    }
  }
}

// MediaControl mit Mitschnitt der gesendeten Nachrichten
function setup(extra: Partial<MediaControlOptions> = {}) {
  const clock = fakeClock()
  const frames: Uint8Array[] = []
  const fallbacks: { requests: SourceRequest[]; reason: FallbackReason }[] = []
  const logs: string[] = []
  const mc = new MediaControl({
    send: (b) => void frames.push(b),
    now: clock.now,
    setTimer: clock.setTimer,
    log: (l) => void logs.push(l),
    onFallback: (requests, reason) => void fallbacks.push({ requests, reason }),
    ...extra
  })
  const sent = () => {
    const asm = new FrameAssembler()
    return frames.flatMap((f) => asm.push(f)).flatMap((m) => decodeMcpPayload(m.data))
  }
  return { mc, clock, frames, sent, fallbacks, logs }
}

// Eine Nachricht vom Server, wie sie über den Kanal kommt
function fromServer(messages: McpMessage[], seq = 0, maxFrameSize = 0): Uint8Array[] {
  return encodeFrames({ dataId: DATA_ID_MEDIA_CONTROL, sourceId: 0xfffffffc, recipients: [0x01020304], data: encodeMcpPayload(messages) }, seq, maxFrameSize)
}

const ACK = { type: 'ack', send_capabilities: ['dsh', 'bwe'], receive_capabilities: ['sr'] }

test('Kanal: Name, Einstellungen und gerade IDs', () => {
  assert.equal(MAIN_CHANNEL_LABEL, 'main-channel')
  assert.deepEqual(MAIN_CHANNEL_OPTIONS, { ordered: true })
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

test('Zerteilung: Anfangsbit nur vorn, Folgenummern laufen, Rundlauf ergibt das Ganze', () => {
  const data = Uint8Array.from({ length: 100 }, (_, i) => i)
  // Kopf 19 Byte (zwei Empfänger), 40 Byte je Rahmen → 21 Byte Nutzdaten, also 5 Stücke
  const frames = encodeFrames({ dataId: 18, sourceId: 42, recipients: [1, 2], data }, 65534, 40)
  assert.equal(frames.length, 5)
  const headers = frames.map((f) => decodeFrame(f).header)
  assert.deepEqual(
    headers.map((h) => h.start),
    [true, false, false, false, false]
  )
  assert.deepEqual(
    headers.map((h) => h.seq),
    [65534, 65535, 0, 1, 2]
  )
  assert.deepEqual(
    headers.map((h) => h.following),
    [4, 4, 4, 4, 4]
  )
  assert.ok(frames.every((f) => f.length <= 40))
  const asm = new FrameAssembler()
  const out = frames.flatMap((f) => asm.push(f))
  assert.equal(out.length, 1)
  assert.deepEqual(out[0], { dataId: 18, sourceId: 42, recipients: [1, 2], data })
})

test('Zerteilung: Lücke verwirft die Nachricht, Fortsetzung ohne Anfang wird ignoriert', () => {
  const logs: string[] = []
  const asm = new FrameAssembler((l) => logs.push(l))
  const data = Uint8Array.from({ length: 30 }, (_, i) => i)
  const frames = encodeFrames({ dataId: 18, sourceId: 1, recipients: [], data }, 10, 21)
  assert.equal(frames.length, 3)
  assert.deepEqual(asm.push(frames[0]), [])
  assert.deepEqual(asm.push(frames[2]), [])
  assert.deepEqual(asm.push(frames[1]), [])
  assert.match(logs.join('\n'), /Lücke/)
  assert.match(logs.join('\n'), /ohne Anfang/)
  // Die nächste ganze Nachricht kommt wieder durch
  const again = encodeFrames({ dataId: 18, sourceId: 1, recipients: [], data }, 13, 21)
  assert.deepEqual(
    again.flatMap((f) => asm.push(f)).map((m) => m.data),
    [data]
  )
})

test('Zerteilung: zwei Daten-IDs verschränkt, neuer Anfang verwirft Unfertiges', () => {
  const asm = new FrameAssembler()
  const a = encodeFrames({ dataId: 18, sourceId: 1, recipients: [], data: new Uint8Array(30).fill(1) }, 0, 21)
  const b = encodeFrames({ dataId: 0, sourceId: 2, recipients: [], data: new Uint8Array(30).fill(2) }, 0, 21)
  const out = [a[0], b[0], a[1], b[1], a[2], b[2]].flatMap((f) => asm.push(f))
  assert.deepEqual(
    out.map((m) => [m.dataId, m.data.length, m.data[0]]),
    [
      [18, 30, 1],
      [0, 30, 2]
    ]
  )
  const c = encodeFrames({ dataId: 18, sourceId: 1, recipients: [], data: new Uint8Array(30).fill(3) }, 3, 21)
  const d = encodeFrame({ dataId: 18, sourceId: 1, recipients: [], data: new Uint8Array([4]) }, 9)
  assert.deepEqual(asm.push(c[0]), [])
  assert.deepEqual(
    asm.push(d).map((m) => [...m.data]),
    [[4]]
  )
  assert.deepEqual(asm.push(c[1]), [])
})

test('Rahmen: kaputte Rahmen und zu kleine Rahmengröße', () => {
  const asm = new FrameAssembler()
  assert.deepEqual(asm.push(new Uint8Array(5)), [])
  const bad = encodeFrame({ dataId: 18, sourceId: 1, recipients: [1, 2], data: new Uint8Array() }, 0)
  bad[1] = 12 // Kopflänge kleiner als 11 + 4 · 2
  assert.deepEqual(asm.push(bad), [])
  assert.throws(() => encodeFrames({ dataId: 18, sourceId: 1, recipients: [1, 2], data: new Uint8Array(4) }, 0, 19))
  assert.throws(() => encodeFrame({ dataId: 64, sourceId: 1, recipients: [], data: new Uint8Array() }, 0))
})

test('Handshake: syn mit Vorgaben, ack schaltet frei und stoppt den Timer', () => {
  const states: string[] = []
  const { mc, clock, frames, sent } = setup({ onState: (s) => states.push(s) })
  mc.open()
  assert.equal(frames.length, 1)
  const { header } = decodeFrame(frames[0])
  assert.equal(header.dataId, 18)
  assert.equal(header.sourceId, SOURCE_ID_UNKNOWN)
  assert.deepEqual(header.recipients, [RECIPIENT_MEDIA_CONTROL])
  assert.deepEqual(sent(), [{ type: 'syn', client_capabilities: ['dsh', 'bwe', 'sr'] }])
  assert.equal(mc.state, 'handshaking')
  assert.equal(clock.pending(), 1)

  for (const f of fromServer([ACK])) mc.receive(f.buffer as ArrayBuffer)
  assert.equal(mc.state, 'active')
  assert.deepEqual(mc.features, { dsh: true, sr: true, vdclc: false, heartbeat: false })
  assert.equal(clock.pending(), 0)
  clock.advance(10_000)
  assert.equal(mc.state, 'active')
  assert.deepEqual(states, ['handshaking', 'active'])

  // Zweites open auf dem verbundenen Kanal: kein neuer Handshake
  mc.open()
  assert.equal(frames.length, 1)
})

test('Handshake: Fähigkeiten in fester Reihenfolge, Quell-ID aus dem Roster', () => {
  const { mc, frames, sent } = setup({ capabilities: ['heartbeat', 'sr', 'vdclc'], sourceId: 4711 })
  mc.open()
  assert.deepEqual(sent(), [{ type: 'syn', client_capabilities: ['sr', 'vdclc', 'heartbeat'] }])
  assert.equal(decodeFrame(frames[0]).header.sourceId, 4711)
  mc.setSourceId(4712)
  mc.requestVideo([{ sourceId: 1, streamMsid: 1 }])
  assert.equal(frames.length, 1)
  for (const f of fromServer([{ type: 'ack', send_capabilities: [], receive_capabilities: ['sr'] }])) mc.receive(f)
  assert.equal(frames.length, 2)
  assert.equal(decodeFrame(frames[1]).header.sourceId, 4712)
  assert.equal(decodeFrame(frames[1]).header.seq, 1)
})

test('Quellanfrage: Nachricht wie bei Teams', () => {
  const { mc, sent } = setup()
  mc.open()
  for (const f of fromServer([ACK])) mc.receive(f)
  const reqs = mc.requestVideo([
    { sourceId: 1001, streamMsid: '1234', subStreamIndex: 2, mid: '5' },
    { sourceId: 1002, streamMsid: 1300, sharing: true },
    { sourceId: -1, streamMsid: 1234, subStreamIndex: 3, width: 640, height: 360, fps: 15, profileLevelId: null }
  ])
  assert.deepEqual(
    reqs.map((r) => [r.sequenceNumber, r.route]),
    [
      [1, 'mcp'],
      [2, 'mcp'],
      [3, 'mcp']
    ]
  )
  assert.deepEqual(sent().slice(1), [
    {
      type: 'sr',
      controlVideoStreaming: {
        sequenceNumber: 1,
        controlInfo: {
          sourceId: 1001,
          streamMsid: 1234,
          fmtParams: [{ 'max-fs': 3600, 'max-mbps': 108000, 'max-fps': 3000, 'profile-level-id': '64001f' }],
          subStreamIndex: 2
        }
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
        controlInfo: { sourceId: -1, streamMsid: 1234, fmtParams: [{ 'max-fs': 920, 'max-mbps': 16875, 'max-fps': 1500 }], subStreamIndex: 3 }
      }
    }
  ])
})

test('Empfangsgrenzen: Makroblöcke, Stufen für max-mbps', () => {
  assert.deepEqual(receiveFmtParams({ width: 1920, height: 1080, fps: 30 }), { 'max-fs': 8160, 'max-mbps': 244800, 'max-fps': 3000, 'profile-level-id': '64001f' })
  assert.equal(receiveFmtParams({ width: 960, height: 540 })['max-fs'], 2040)
  assert.equal(receiveFmtParams({ fps: 7.5 })['max-fps'], 750)
  assert.equal(maxMbpsFor(99, 1500), 2812)
  assert.equal(maxMbpsFor(3600, 3000), 108000)
  assert.equal(maxMbpsFor(3601, 3000), 135000)
  assert.equal(maxMbpsFor(32400, 6000), 520000)
})

test('Warteschlange: vor dem ack gesammelt, je m-Zeile nur die letzte, nach dem ack gesendet', () => {
  const { mc, frames, sent } = setup()
  const before = mc.requestVideo([{ sourceId: 1, streamMsid: 1300, subStreamIndex: 0 }])
  assert.equal(before[0].route, 'queued')
  assert.equal(frames.length, 0)
  mc.open()
  mc.requestVideo([
    { sourceId: 2, streamMsid: 1300, subStreamIndex: 0 },
    { sourceId: 3, streamMsid: 1300, subStreamIndex: 1 }
  ])
  assert.equal(frames.length, 1)
  assert.deepEqual(
    mc.queued.map((r) => r.controlInfo.sourceId),
    [2, 3]
  )
  for (const f of fromServer([ACK])) mc.receive(f)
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
  assert.equal(mc.queued.length, 0)
})

test('Senden vor dem ack, wenn eingeschaltet', () => {
  const { mc, sent } = setup({ sendBeforeAck: true })
  mc.requestVideo([{ sourceId: 1, streamMsid: 1300 }])
  mc.open()
  const [syn, sr] = sent()
  assert.equal(syn.type, 'syn')
  assert.equal(sr.type, 'sr')
  assert.equal(mc.requestVideo([{ sourceId: 2, streamMsid: 1301 }])[0].route, 'mcp')
})

test('Kein ack nach 5 s: Wartendes geht an die Signalisierung, spätes ack schaltet trotzdem frei', () => {
  const { mc, clock, fallbacks } = setup()
  mc.open()
  mc.requestVideo([{ sourceId: 9, streamMsid: 1300, subStreamIndex: 1, mid: '4' }])
  clock.advance(4999)
  assert.equal(mc.state, 'handshaking')
  clock.advance(1)
  assert.equal(mc.state, 'timed-out')
  assert.equal(fallbacks.length, 1)
  assert.equal(fallbacks[0].reason, 'timeout')
  const [req] = fallbacks[0].requests
  assert.deepEqual(signalingSourceRequestBody(req), {
    payload: {
      applyChannelParameters: {
        multiChannelParameter: {
          mids: ['4'],
          mediaParameter: JSON.stringify({
            controlVideoStreaming: {
              sequenceNumber: 1,
              controlInfo: {
                sourceId: 9,
                streamMsid: 1300,
                fmtParams: [{ 'max-fs': 3600, 'max-mbps': 108000, 'max-fps': 3000, 'profile-level-id': '64001f' }],
                subStreamIndex: 1
              }
            }
          })
        }
      }
    }
  })
  assert.equal(mc.requestVideo([{ sourceId: 9, streamMsid: 1300 }])[0].route, 'signaling')
  assert.equal(fallbacks[1].reason, 'timeout')
  for (const f of fromServer([ACK])) mc.receive(f)
  assert.equal(mc.state, 'active')
  assert.equal(mc.requestVideo([{ sourceId: 9, streamMsid: 1300 }])[0].route, 'mcp')
})

test('Server nimmt keine Quellanfragen: alles über die Signalisierung', () => {
  const { mc, fallbacks } = setup()
  mc.open()
  mc.requestVideo([{ sourceId: 1, streamMsid: 1300 }])
  for (const f of fromServer([{ type: 'ack', send_capabilities: ['dsh'], receive_capabilities: [] }])) mc.receive(f)
  assert.deepEqual(
    fallbacks.map((f) => [f.reason, f.requests.length]),
    [['unsupported', 1]]
  )
  assert.equal(mc.requestVideo([{ sourceId: 2, streamMsid: 1300 }])[0].route, 'signaling')
  assert.throws(() => signalingSourceRequestBody(fallbacks[0].requests[0]), /mid/)
  assert.ok(signalingSourceRequestBody(fallbacks[0].requests[0], '3'))
})

test('Senden wirft: Quellanfrage geht an die Signalisierung', () => {
  let broken = false
  const { mc, fallbacks } = setup({
    send: () => {
      if (broken) throw new Error('Kanal zu')
    }
  })
  mc.open()
  for (const f of fromServer([ACK])) mc.receive(f)
  broken = true
  assert.equal(mc.requestVideo([{ sourceId: 1, streamMsid: 1300 }])[0].route, 'signaling')
  assert.equal(fallbacks[0].reason, 'send-failed')
})

test('Schließen: Timer weg, Wartendes an die Signalisierung, neuer Kanal startet neu', () => {
  const { mc, clock, frames, fallbacks, sent } = setup()
  mc.open()
  mc.requestVideo([{ sourceId: 1, streamMsid: 1300 }])
  mc.close()
  assert.equal(mc.state, 'closed')
  assert.equal(clock.pending(), 0)
  assert.deepEqual(
    fallbacks.map((f) => f.reason),
    ['closed']
  )
  for (const f of fromServer([ACK])) mc.receive(f)
  assert.equal(mc.state, 'closed')
  assert.equal(mc.requestVideo([{ sourceId: 2, streamMsid: 1300 }])[0].route, 'signaling')
  mc.open()
  assert.equal(mc.state, 'handshaking')
  assert.equal(decodeFrame(frames[frames.length - 1]).header.seq, 0)
  assert.deepEqual(sent().filter((m) => m.type === 'syn').length, 2)
})

test('dsh, bwe und sr_res vom Server, auch zerteilt', () => {
  const speakers: number[][] = []
  const bw: [number, number | undefined][] = []
  const results: [number, string][] = []
  const { mc } = setup({
    onDominantSpeakers: (h) => speakers.push(h),
    onBandwidth: (b, v) => bw.push([b, v]),
    onSourceRequestResult: (s, r) => results.push([s, r])
  })
  mc.open()
  // dsh zählt schon vor dem ack
  for (const f of fromServer([{ type: 'dsh', history: [300, 200, '100'] }])) mc.receive(f)
  const messages = [ACK, { type: 'bwe', bw: 1_500_000 }, { type: 'bwe', bw: 900_000, video_bw: 700_000 }, { type: 'sr_res', sequenceNumber: 4, result: 'ok' }]
  const big = fromServer(messages, 1, 40)
  assert.ok(big.length > 1)
  for (const f of big) mc.receive(f)
  assert.deepEqual(speakers, [[300, 200, 100]])
  assert.deepEqual(bw, [
    [1_500_000, undefined],
    [900_000, 700_000]
  ])
  assert.deepEqual(results, [[4, 'ok']])
})

test('Ohne angebotenes dsh und bwe bleiben die Callbacks still', () => {
  let calls = 0
  const { mc } = setup({ capabilities: ['sr'], onDominantSpeakers: () => calls++, onBandwidth: () => calls++ })
  mc.open()
  for (const f of fromServer([ACK, { type: 'dsh', history: [1] }, { type: 'bwe', bw: 1 }])) mc.receive(f)
  assert.equal(calls, 0)
})

test('vdclc: nur wenn angeboten und bestätigt, ältere Folgenummern verworfen', () => {
  const limits: SendLimits[] = []
  const vdclc = (seq: number, fps = 3000) => ({
    type: 'vdclc',
    sourceId: 77,
    fmtParamsList: [`max-fs=3600;max-mbps=108000;max-fps=${fps};max-br=1000;rid=1;KeyFrame=1;sequence-number=${seq}`, 'max-fs=920;max-fps=1500;rid=2']
  })
  const off = setup({ onSendLimits: (l) => limits.push(l) })
  off.mc.open()
  for (const f of fromServer([ACK, vdclc(1)])) off.mc.receive(f)
  assert.equal(limits.length, 0)

  const { mc } = setup({ capabilities: ['dsh', 'bwe', 'sr', 'vdclc'], onSendLimits: (l) => limits.push(l) })
  mc.open()
  for (const f of fromServer([{ type: 'ack', send_capabilities: ['vdclc'], receive_capabilities: ['sr'] }, vdclc(5), vdclc(4, 1500), vdclc(6, 2400)])) mc.receive(f)
  assert.deepEqual(limits, [
    {
      sourceId: 77,
      sequenceNumber: 5,
      simulcast: true,
      layers: [
        { maxFs: 3600, maxMbps: 108000, maxFps: 30, maxBitrate: 1_200_000, rid: '1', keyFrame: true },
        { maxFs: 920, maxFps: 15, rid: '2' }
      ]
    },
    {
      sourceId: 77,
      sequenceNumber: 6,
      simulcast: true,
      layers: [
        { maxFs: 3600, maxMbps: 108000, maxFps: 24, maxBitrate: 1_200_000, rid: '1', keyFrame: true },
        { maxFs: 920, maxFps: 15, rid: '2' }
      ]
    }
  ])

  // Derselbe Inhalt über die Signalisierung, Folgenummer aus dem Rahmen
  mc.receiveSignalingSendLimits({ sequenceNumber: 3, controlInfo: [{ sourceId: 77, fmtParams: 'max-fs=920;max-fps=1500' }] })
  assert.equal(limits.length, 2)
  mc.receiveSignalingSendLimits({ sequenceNumber: 8, controlInfo: [{ sourceId: 77, fmtParams: 'max-fs=920;max-fps=1500;max-width=640;max-height=360' }] })
  assert.deepEqual(limits[2], { sourceId: 77, sequenceNumber: 8, simulcast: false, layers: [{ maxFs: 920, maxFps: 15, maxWidth: 640, maxHeight: 360 }] })
})

test('Sendegrenzen parsen: Randfälle', () => {
  assert.equal(parseSendLimits({ sourceId: 'x', fmtParamsList: ['max-fs=1'] }), null)
  assert.equal(parseSendLimits({ sourceId: 1, fmtParamsList: [] }), null)
  assert.equal(sendLimitsFromSignaling({ controlInfo: [] }), null)
  assert.deepEqual(parseSendLimits({ sourceId: 1, fmtParamsList: ['max-fs=8160;KeyFrame=0;ladder-type=2;profile-level-id=42e01f'] }), {
    sourceId: 1,
    sequenceNumber: undefined,
    simulcast: false,
    layers: [{ maxFs: 8160, keyFrame: false, ladderType: 2, profileLevelId: '42e01f' }]
  })
})

test('Heartbeat: jede Sekunde, Ausfall und Erholung in beide Richtungen', () => {
  const health: string[] = []
  const { mc, clock, sent } = setup({
    capabilities: ['sr', 'heartbeat'],
    onHealth: (h) => health.push(`${h.uplink}/${h.downlink}`)
  })
  mc.open()
  for (const f of fromServer([{ type: 'ack', send_capabilities: ['heartbeat'], receive_capabilities: ['sr'] }])) mc.receive(f)
  const beats = () => sent().filter((m) => m.type === 'heartbeat')
  clock.advance(3000)
  assert.deepEqual(beats(), [
    { type: 'heartbeat', state: 0 },
    { type: 'heartbeat', state: 0 },
    { type: 'heartbeat', state: 0 }
  ])
  // Nach mehr als 5 s ohne Heartbeat vom Server melden wir gestörten Empfang
  clock.advance(3000)
  assert.deepEqual(
    beats().map((b) => b.state),
    [0, 0, 0, 0, 0, 1]
  )
  assert.deepEqual(health, ['healthy/unhealthy'])
  let seq = 1
  for (const f of fromServer([{ type: 'heartbeat', state: 1 }], seq++)) mc.receive(f)
  assert.deepEqual(health, ['healthy/unhealthy', 'unhealthy/unhealthy', 'unhealthy/healthy'])
  clock.advance(1000)
  assert.equal(beats().at(-1)?.state, 0)
  for (const f of fromServer([{ type: 'heartbeat', state: 0 }], seq++)) mc.receive(f)
  assert.deepEqual(health.at(-1), 'healthy/healthy')
  mc.close()
  assert.equal(clock.pending(), 0)
})

test('Heartbeat bleibt aus, wenn der Server ihn nicht bestätigt', () => {
  const { mc, clock, sent } = setup({ capabilities: ['sr', 'heartbeat'] })
  mc.open()
  for (const f of fromServer([ACK])) mc.receive(f)
  clock.advance(5000)
  assert.equal(sent().filter((m) => m.type === 'heartbeat').length, 0)
})

test('Unbekanntes, falsche Version, kaputtes JSON und fremde Daten-IDs', () => {
  const { mc, logs } = setup()
  mc.open()
  for (const f of fromServer([{ type: 'neu' }])) mc.receive(f)
  const wrongVersion = encodeFrame({ dataId: 18, sourceId: 1, recipients: [], data: new Uint8Array([2, 0x5b, 0x5d]) }, 0)
  const badJson = encodeFrame({ dataId: 18, sourceId: 1, recipients: [], data: new Uint8Array([1, 0x7b]) }, 0)
  const other = encodeFrame({ dataId: 32, sourceId: 1, recipients: [], data: new Uint8Array([1]) }, 0)
  for (const f of [wrongVersion, badJson, other, other]) mc.receive(f)
  const text = logs.join('\n')
  assert.match(text, /unbekannte Nachricht neu/)
  assert.match(text, /Version 2/)
  assert.match(text, /Daten-ID 32/)
  assert.equal(logs.filter((l) => l.includes('Daten-ID 32')).length, 1)
  assert.equal(mc.state, 'handshaking')
})
