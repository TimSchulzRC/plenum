import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { gzipSync } from 'node:zlib'
import {
  Backoff,
  CALLS_REGISTRAR_URL,
  CALLS_TROUTER_URL,
  CallsTrouter,
  connectExpiry,
  handshakeShape,
  parseFrame,
  parseHandshake,
  parseTrouterInfo,
  type CallsTrouterDeps,
  type RequestReply,
  type SocketLike,
  type TrouterRequest,
  v4cBase,
  v4cUrl
} from '../src/main/calling/trouter.ts'

// Ausgedachte Adressen, IDs und Token
const TOKEN = 'SKYPE-TOKEN-PLATZHALTER'
const EPID = '00000000-0000-4000-8000-0000000000e1'
const SOCKETIO = 'https://trouter.example-01.teams.microsoft.com/'
const START = 1_800_000_000_000

function info(n = 1, seOffsetS = 86_400) {
  return {
    socketio: SOCKETIO,
    surl: `https://trouter.example-01.teams.microsoft.com/v4/f/TESTSURL${n}/`,
    ccid: `ccid-${n}`,
    connectparams: { sr: `sr-${n}`, issuer: 'test', sp: 'connect', se: String(Math.floor(Date.now() / 1000) + seOffsetS), sig: `sig-${n}` }
  }
}

class FakeSocket implements SocketLike {
  readonly sent: string[] = []
  closedWith?: number
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onclose: ((ev: { code?: number }) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  readonly url: string
  readonly headers: Record<string, string>
  constructor(url: string, headers: Record<string, string>) {
    this.url = url
    this.headers = headers
  }
  send(data: string): void {
    this.sent.push(data)
  }
  close(code?: number): void {
    this.closedWith = code
  }
  receive(text: string): void {
    this.onmessage?.({ data: text })
  }
}

interface Call {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
}

type Kind = 'allocate' | 'handshake' | 'register' | 'unregister'
type Route = (c: Call, n: number) => { status: number; text: string } | Promise<{ status: number; text: string }>

function kindOf(c: Call): Kind {
  if (c.url.includes('/v4/a')) return 'allocate'
  if (c.url.includes('socket.io/1/?')) return 'handshake'
  return c.method === 'DELETE' ? 'unregister' : 'register'
}

function harness(t: TestContext, o: { routes?: Partial<Record<Kind, Route>>; deps?: Partial<CallsTrouterDeps>; onRequest?: (req: TrouterRequest, body: string | undefined) => RequestReply | void } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START })
  const calls: Call[] = []
  const sockets: FakeSocket[] = []
  const requests: { req: TrouterRequest; body: string | undefined }[] = []
  const ups: (string | undefined)[] = []
  const logs: string[] = []
  const counts: Record<Kind, number> = { allocate: 0, handshake: 0, register: 0, unregister: 0 }
  const state = { token: TOKEN as string | undefined }
  const routes: Record<Kind, Route> = {
    allocate: (_c, n) => ({ status: 200, text: JSON.stringify(info(n)) }),
    handshake: (_c, n) => ({ status: 200, text: `sitzung${n}:40:60:websocket,xhr-polling` }),
    register: () => ({ status: 202, text: '' }),
    unregister: () => ({ status: 200, text: '' }),
    ...o.routes
  }
  const trouter = new CallsTrouter({
    epid: EPID,
    skypeToken: () => state.token,
    clientVersion: () => '1.0.0.0',
    http: async (url, init) => {
      const c = { url, ...init }
      calls.push(c)
      const k = kindOf(c)
      return routes[k](c, ++counts[k])
    },
    socket: (url, headers) => {
      const s = new FakeSocket(url, headers)
      sockets.push(s)
      return s
    },
    onRequest: (req, body) => {
      requests.push({ req, body })
      return o.onRequest?.(req, body)
    },
    onUp: (s) => ups.push(s),
    log: (l) => logs.push(l),
    now: () => Date.now(),
    random: () => 0.5,
    protocol: 'v4a',
    ...o.deps
  })
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r))
  }
  const tick = async (ms: number): Promise<void> => {
    t.mock.timers.tick(ms)
    await flush()
  }
  // Zeit vergehen lassen, der Server sendet dabei alle 30 s einen Herzschlag
  const live = async (ms: number): Promise<void> => {
    for (let left = ms; left > 0; left -= 30_000) {
      await tick(Math.min(30_000, left))
      sockets.at(-1)?.receive('2::')
    }
    await flush()
  }
  const of = (k: Kind) => calls.filter((c) => kindOf(c) === k)
  const connect = async (): Promise<FakeSocket> => {
    trouter.start()
    await flush()
    const s = sockets.at(-1)!
    s.receive('1::')
    await flush()
    return s
  }
  return { trouter, calls, sockets, requests, ups, logs, state, flush, tick, live, of, connect }
}

function reply(frame: string | undefined): any {
  assert.ok(frame?.startsWith('3:::'), frame)
  return JSON.parse(frame.slice(4))
}

// ---------- Bausteine ----------

test('Frames von Socket.io 0.9 lesen', () => {
  assert.deepEqual(parseFrame('1::'), { type: 'connect' })
  assert.deepEqual(parseFrame('2::'), { type: 'heartbeat' })
  assert.deepEqual(parseFrame('0::'), { type: 'disconnect' })
  assert.deepEqual(parseFrame('5:3+::{"name":"trouter.message_loss"}'), { type: 'event', name: 'trouter.message_loss', args: [] })
  const req = parseFrame('3:::{"id":7,"method":"POST","url":"/v4/f/x/callAgent/s/0badf00d/call/end/","body":"{}"}')
  assert.equal(req.type, 'request')
  assert.equal((req as any).request.id, 7)
  assert.deepEqual(parseFrame('3:::{"kein":"id"}'), { type: 'other' })
  assert.deepEqual(parseFrame('6:::1+["pong"]'), { type: 'other' })
  assert.deepEqual(parseFrame('kaputt'), { type: 'other' })
})

test('Handshake und Antwort von /v4/a prüfen', () => {
  assert.deepEqual(parseHandshake('abc123:40:60:websocket,xhr-polling'), { sessionId: 'abc123' })
  assert.equal(parseHandshake('abc123:40:60:xhr-polling'), null)
  assert.equal(parseHandshake('<html>'), null)
  const ok = parseTrouterInfo({ socketio: 'https://trouter.example-01.teams.microsoft.com', surl: 'https://trouter.example-01.teams.microsoft.com/v4/f/X', connectparams: { se: 1, sig: 'a' } })
  assert.equal(ok?.socketio, SOCKETIO)
  assert.equal(ok?.surl, 'https://trouter.example-01.teams.microsoft.com/v4/f/X/')
  assert.deepEqual(ok?.connectparams, { se: '1', sig: 'a' })
  // Tokens nur an Microsoft
  assert.equal(parseTrouterInfo({ socketio: SOCKETIO, surl: 'https://trouter.example.org/v4/f/X/', connectparams: {} }), null)
  assert.equal(parseTrouterInfo({ socketio: 'https://evil.example/', surl: 'https://trouter.example-01.teams.microsoft.com/v4/f/X/', connectparams: {} }), null)
  assert.equal(parseTrouterInfo({ socketio: SOCKETIO, surl: 'https://trouter.example-01.teams.microsoft.com/v4/f/X/' }), null)
})

test('Ablauf der connectparams in Sekunden oder Millisekunden', () => {
  const base = { socketio: SOCKETIO, surl: SOCKETIO }
  assert.equal(connectExpiry({ ...base, connectparams: { se: '1800000000' } }), 1_800_000_000_000)
  assert.equal(connectExpiry({ ...base, connectparams: { se: '1800000000000' } }), 1_800_000_000_000)
  assert.equal(connectExpiry({ ...base, connectparams: {} }), undefined)
})

test('Backoff verdoppelt ab 2 s bis höchstens 5 min, Streuung ±20 %', () => {
  const b = new Backoff(() => 0.5)
  assert.deepEqual(
    Array.from({ length: 10 }, () => b.next()),
    [2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 128_000, 256_000, 300_000, 300_000]
  )
  b.reset()
  assert.equal(b.next(), 2_000)
  assert.equal(new Backoff(() => 0).next(), 1_600)
  assert.equal(new Backoff(() => 1).next(), 2_400)
})

// ---------- Verbindung ----------

test('Verbindet: Adresse holen, Handshake, WebSocket, Anmeldung und Registrierung', async (t) => {
  const h = harness(t)
  const s = await h.connect()
  const [alloc] = h.of('allocate')
  assert.equal(alloc.method, 'POST')
  assert.ok(alloc.url.startsWith(`${CALLS_TROUTER_URL}?`))
  assert.equal(new URL(alloc.url).searchParams.get('epid'), EPID)
  assert.equal(alloc.headers['X-Skypetoken'], TOKEN)
  const hs = new URL(h.of('handshake')[0].url)
  assert.equal(hs.origin + hs.pathname, `${SOCKETIO}socket.io/1/`)
  assert.equal(hs.searchParams.get('sig'), 'sig-1')
  assert.equal(hs.searchParams.get('epid'), EPID)
  assert.equal(hs.searchParams.get('ccid'), 'ccid-1')
  assert.ok(s.url.startsWith('wss://trouter.example-01.teams.microsoft.com/socket.io/1/websocket/sitzung1?'))
  assert.equal(s.headers['X-Skypetoken'], TOKEN)
  const auth = JSON.parse(s.sent[0].replace(/^5:::/, ''))
  assert.equal(auth.name, 'user.authenticate')
  assert.equal(auth.args[0].headers['X-Skypetoken'], TOKEN)
  assert.equal(auth.args[0].connectparams.sig, 'sig-1')
  const [reg] = h.of('register')
  assert.equal(reg.url, CALLS_REGISTRAR_URL)
  const body = JSON.parse(reg.body ?? '{}')
  assert.equal(body.registrationId, EPID)
  assert.equal(body.clientDescription.appId, 'SkypeSpacesWeb')
  assert.equal(body.transports.TROUTER[0].path, info(1).surl)
  assert.equal(body.transports.TROUTER[0].ttl, 3600)
  assert.equal(h.trouter.up, true)
  assert.equal(h.trouter.surl, info(1).surl)
  assert.deepEqual(h.ups, [info(1).surl])
  assert.ok(h.logs.some((l) => l.includes('verbunden und registriert')))
  assert.ok(h.logs.every((l) => !l.includes(TOKEN)))
  await h.trouter.stop()
})

test('Anfrage bekommt sofort Antwort mit Status, Körper, MS-CV.0 und den Trouter-Kopfzeilen', async (t) => {
  const h = harness(t, { onRequest: () => ({ status: 200, body: '{"callAcceptanceAcknowledgement":{}}' }) })
  const s = await h.connect()
  const headers = { 'ms-cv': 'cvTEST', 'trouter-request': '{"id":"r1"}', 'Trouter-Is-Broadcast': 'false' }
  s.receive(`3:::${JSON.stringify({ id: 42, method: 'POST', url: '/v4/f/TESTSURL1/callAgent/s/0badf00d/call/acceptance/', headers, body: '{"callAcceptance":{}}' })}`)
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].body, '{"callAcceptance":{}}')
  const r = reply(s.sent.at(-1))
  assert.equal(r.id, 42)
  assert.equal(r.status, 200)
  assert.equal(r.body, '{"callAcceptanceAcknowledgement":{}}')
  assert.equal(r.headers['MS-CV'], 'cvTEST.0')
  assert.equal(r.headers['trouter-request'], '{"id":"r1"}')
  assert.equal(r.headers['trouter-is-broadcast'], 'false')
  assert.equal(r.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(r.headers['trouter-client']), { cd: 0 })
  await h.trouter.stop()
})

test('gzip-Körper wird vor dem Empfänger entpackt', async (t) => {
  const h = harness(t)
  const s = await h.connect()
  const body = gzipSync('{"evt":107}').toString('base64')
  s.receive(`3:::${JSON.stringify({ id: 1, url: '/v4/f/TESTSURL1/', headers: { 'X-Microsoft-Skype-Content-Encoding': 'gzip' }, body })}`)
  s.receive(`3:::${JSON.stringify({ id: 2, url: '/v4/f/TESTSURL1/', headers: { 'X-Microsoft-Skype-Content-Encoding': 'gzip' }, body: 'kein-gzip' })}`)
  assert.equal(h.requests[0].body, '{"evt":107}')
  assert.equal(h.requests[1].body, undefined)
  await h.trouter.stop()
})

test('Empfänger ohne Rückgabe: 200 ohne Körper; Empfänger wirft: 500', async (t) => {
  let throws = false
  const h = harness(t, {
    onRequest: () => {
      if (throws) throw new Error('kaputt')
    }
  })
  const s = await h.connect()
  s.receive('3:::{"id":1,"url":"/x"}')
  const r1 = reply(s.sent.at(-1))
  assert.equal(r1.status, 200)
  assert.equal(r1.body, '')
  assert.equal(r1.headers['Content-Type'], undefined)
  throws = true
  s.receive('3:::{"id":2,"url":"/x"}')
  assert.equal(reply(s.sent.at(-1)).status, 500)
  await h.trouter.stop()
})

test('Herzschlag wird beantwortet, Ping alle 30 s mit steigender Nummer', async (t) => {
  const h = harness(t)
  const s = await h.connect()
  s.receive('2::')
  assert.equal(s.sent.at(-1), '2::')
  await h.tick(30_000)
  assert.equal(s.sent.at(-1), '5:1+::{"name":"ping"}')
  await h.tick(30_000)
  assert.equal(s.sent.at(-1), '5:2+::{"name":"ping"}')
  await h.trouter.stop()
})

test('Ohne Lebenszeichen über 95 s: Verbindung gilt als tot, neuer Versuch nach Backoff', async (t) => {
  const h = harness(t)
  const s = await h.connect()
  await h.tick(90_000)
  assert.equal(h.trouter.up, true)
  await h.tick(30_000)
  assert.equal(h.trouter.up, false)
  assert.equal(s.closedWith, 1000)
  assert.deepEqual(h.ups, [info(1).surl, undefined])
  assert.equal(h.of('allocate').length, 1)
  await h.tick(2_000)
  assert.equal(h.of('allocate').length, 2)
  await h.trouter.stop()
})

test('Server schließt: nicht mehr registriert, Backoff 2 s, dann 4 s, nach Erfolg wieder 2 s', async (t) => {
  const h = harness(t)
  const s1 = await h.connect()
  s1.onclose?.({ code: 1006 })
  assert.equal(h.trouter.surl, undefined)
  assert.equal(h.ups.at(-1), undefined)
  await h.tick(1_999)
  assert.equal(h.of('allocate').length, 1)
  await h.tick(1)
  assert.equal(h.sockets.length, 2)
  // Zweiter Versuch scheitert gleich wieder
  h.sockets[1].onerror?.({})
  await h.tick(3_999)
  assert.equal(h.sockets.length, 2)
  await h.tick(1)
  assert.equal(h.sockets.length, 3)
  h.sockets[2].receive('1::')
  await h.flush()
  assert.equal(h.trouter.surl, info(3).surl)
  assert.ok(h.logs.some((l) => l.includes('wieder verbunden')))
  h.sockets[2].receive('0::')
  await h.tick(2_000)
  assert.equal(h.sockets.length, 4)
  await h.trouter.stop()
})

test('Antwort von /v4/a mit fremdem Host: kein Handshake, kein WebSocket', async (t) => {
  const h = harness(t, { routes: { allocate: () => ({ status: 200, text: JSON.stringify({ ...info(1), surl: 'https://trouter.example.org/v4/f/X/' }) }) } })
  h.trouter.start()
  await h.flush()
  assert.equal(h.of('handshake').length, 0)
  assert.equal(h.sockets.length, 0)
  assert.ok(h.logs.some((l) => l.includes('info (Antwort unlesbar)')))
  await h.trouter.stop()
})

test('Fremde Adressen für Trouter oder Registrar: es gilt die Adresse von Microsoft', async (t) => {
  const h = harness(t, { deps: { trouterUrl: () => 'https://evil.example/v4/a', registrarUrl: () => 'https://evil.example/registrations' } })
  await h.connect()
  assert.ok(h.of('allocate')[0].url.startsWith(`${CALLS_TROUTER_URL}?`))
  assert.equal(h.of('register')[0].url, CALLS_REGISTRAR_URL)
  assert.ok(h.calls.every((c) => !c.url.includes('evil.example')))
  await h.trouter.stop()
})

test('Trouter-Adresse des Chat-Dienstes (/v3/c) wird zu /v4/a', async (t) => {
  const h = harness(t, { deps: { trouterUrl: () => 'https://go-eu.trouter.teams.microsoft.com/v3/c' } })
  await h.connect()
  assert.ok(h.of('allocate')[0].url.startsWith('https://go-eu.trouter.teams.microsoft.com/v4/a?'))
  await h.trouter.stop()
})

test('Ohne Skype-Token kein Versuch; sobald es da ist, verbindet tokensChanged sofort', async (t) => {
  const h = harness(t)
  h.state.token = undefined
  h.trouter.start()
  await h.flush()
  assert.equal(h.calls.length, 0)
  h.trouter.tokensChanged()
  await h.flush()
  assert.equal(h.calls.length, 0)
  h.state.token = TOKEN
  h.trouter.tokensChanged()
  await h.flush()
  assert.equal(h.of('allocate').length, 1)
  await h.trouter.stop()
})

test('Registrierung scheitert: nicht verbunden, neuer Versuch', async (t) => {
  const h = harness(t, { routes: { register: (_c, n) => ({ status: n === 1 ? 500 : 202, text: '' }) } })
  await h.connect()
  assert.equal(h.trouter.up, false)
  assert.ok(h.ups.every((u) => u === undefined))
  await h.tick(2_000)
  h.sockets[1].receive('1::')
  await h.flush()
  assert.equal(h.trouter.up, true)
  await h.trouter.stop()
})

test('Registrierung wird 5 min vor Ablauf der TTL erneuert; verlorene Ereignisse werden bestätigt', async (t) => {
  const h = harness(t)
  const s = await h.connect()
  assert.equal(h.of('register').length, 1)
  await h.live(55 * 60_000)
  assert.equal(h.of('register').length, 2)
  assert.equal(h.trouter.up, true)
  s.receive('5:::{"name":"trouter.message_loss","args":[{"droppedIndicators":[{"tag":"t1","etag":"e1"},{"kein":"tag"}]}]}')
  await h.flush()
  // Bestätigung wie die Web-App, keine neue Registrierung
  assert.equal(h.of('register').length, 2)
  const ack = s.sent.filter((f) => f.includes('trouter.processed_message_loss'))
  assert.equal(ack.length, 1)
  assert.deepEqual(JSON.parse(ack[0].replace(/^5:\d+\+::/, '')).args, [{ droppedIndicators: [{ tag: 't1', etag: 'e1' }] }])
  assert.ok(h.logs.includes('Anruf-Trouter: Server meldet verlorene Ereignisse (1)'))
  await h.trouter.stop()
})

test('Aufbau hängt: nach 30 s neuer Versuch', async (t) => {
  const h = harness(t, { routes: { handshake: (_c, n) => (n === 1 ? new Promise(() => undefined) : { status: 200, text: 'sitzung2:40:60:websocket' }) } })
  h.trouter.start()
  await h.flush()
  assert.equal(h.sockets.length, 0)
  await h.tick(30_000)
  await h.tick(2_000)
  assert.equal(h.sockets.length, 1)
  assert.ok(h.sockets[0].url.includes('/websocket/sitzung2?'))
  await h.trouter.stop()
})

test('Stop meldet beim Registrar ab und schließt den Socket', async (t) => {
  const h = harness(t)
  const s = await h.connect()
  await h.trouter.stop()
  const [del] = h.of('unregister')
  assert.equal(del.url, `${CALLS_REGISTRAR_URL}/${EPID}`)
  assert.equal(del.headers['X-Skypetoken'], TOKEN)
  assert.equal(s.closedWith, 1000)
  assert.equal(h.ups.at(-1), undefined)
  assert.equal(h.trouter.up, false)
  // Danach keine neuen Versuche
  await h.tick(10 * 60_000)
  assert.equal(h.of('allocate').length, 1)
})

test('Stop ohne je verbunden zu sein: keine Abmeldung', async (t) => {
  const h = harness(t, { routes: { register: () => ({ status: 500, text: '' }) } })
  await h.connect()
  await h.trouter.stop()
  assert.equal(h.of('unregister').length, 0)
})

test('Pause trennt, Fortsetzen verbindet nach 1 s neu', async (t) => {
  const h = harness(t)
  const s = await h.connect()
  h.trouter.suspend()
  assert.equal(s.closedWith, 1000)
  assert.equal(h.trouter.up, false)
  await h.tick(60_000)
  assert.equal(h.of('allocate').length, 1)
  h.trouter.resume()
  await h.tick(999)
  assert.equal(h.of('allocate').length, 1)
  await h.tick(1)
  assert.equal(h.of('allocate').length, 2)
  await h.trouter.stop()
})

test('Vor Ablauf der connectparams: zweite Verbindung, Wechsel ohne Lücke, alte nach 3 s zu', async (t) => {
  const h = harness(t, { routes: { allocate: (_c, n) => ({ status: 200, text: JSON.stringify(info(n, n === 1 ? 1_800 : 86_400)) }) } })
  const s1 = await h.connect()
  // se in 30 min, neue Verbindung 5 min vorher
  await h.live(25 * 60_000)
  assert.equal(h.sockets.length, 2)
  assert.equal(h.trouter.surl, info(1).surl)
  const s2 = h.sockets[1]
  s2.receive('1::')
  await h.flush()
  assert.equal(h.trouter.surl, info(2).surl)
  assert.deepEqual(h.ups, [info(1).surl, info(2).surl])
  assert.equal(s1.closedWith, undefined)
  await h.tick(3_000)
  assert.equal(s1.closedWith, 1000)
  assert.equal(s2.closedWith, undefined)
  await h.trouter.stop()
})

test('Alte Verbindung schließt während des Wechsels: kein weiterer Wechsel', async (t) => {
  const h = harness(t, { routes: { allocate: (_c, n) => ({ status: 200, text: JSON.stringify(info(n, n === 1 ? 1_800 : 86_400)) }) } })
  const s1 = await h.connect()
  await h.live(25 * 60_000)
  h.sockets[1].receive('1::')
  await h.flush()
  // Der Server schließt die alte Verbindung, bevor Plenum sie nach 3 s selbst schließt
  s1.onclose?.({ code: 1000 })
  await h.live(2 * 60_000)
  assert.equal(h.of('allocate').length, 2)
  await h.trouter.stop()
})

// ---------- v4c: WebSocket ohne Handshake, Anmeldung als Ereignis ----------

const connectedFrame = (n = 1, extra: Record<string, unknown> = {}) => `5:::${JSON.stringify({ name: 'trouter.connected', args: [{ ...info(n), ...extra }] })}`

test('v4c-Adresse: /v3/c und /v4/a werden zu wss://…/v4/c, Abfrage ohne Token', () => {
  assert.equal(v4cBase('wss://go.trouter.teams.microsoft.com/v3/c'), 'wss://go.trouter.teams.microsoft.com/v4/c')
  assert.equal(v4cBase('https://go.trouter.teams.microsoft.com/v4/a'), 'wss://go.trouter.teams.microsoft.com/v4/c')
  const u = new URL(v4cUrl(CALLS_TROUTER_URL, EPID, '1.0.0.0', '1_1', 'kor-1'))
  assert.equal(`${u.protocol}//${u.host}${u.pathname}`, 'wss://go.trouter.teams.microsoft.com/v4/c')
  assert.equal(u.searchParams.get('epid'), EPID)
  assert.equal(u.searchParams.get('timeout'), '40')
  assert.equal(u.searchParams.get('cor_id'), 'kor-1')
  assert.equal(u.searchParams.get('con_num'), '1_1')
  assert.equal(u.searchParams.has('ccid'), false)
  assert.equal(JSON.parse(u.searchParams.get('tc') ?? '{}').ua, 'SkypeSpaces')
  assert.equal(new URL(v4cUrl(CALLS_TROUTER_URL, EPID, '1', '1_2', 'k', 'ccid-9')).searchParams.get('ccid'), 'ccid-9')
})

test('Unlesbarer Handshake: nur Aufbau der Antwort, kein Inhalt', () => {
  assert.equal(handshakeShape('<html>x</html>'), '14 Zeichen, 1 Teile, Sitzung lesbar false, websocket false, JSON false, HTML true')
  assert.equal(handshakeShape('{"sid":"geheim"}'), '16 Zeichen, 2 Teile, Sitzung lesbar false, websocket false, JSON true, HTML false')
  assert.ok(!handshakeShape('geheim+wert:40:60:websocket').includes('geheim'))
})

test('v4c verbindet: WebSocket ohne Token, user.authenticate nach 1::, Registrierung erst nach trouter.connected', async (t) => {
  const h = harness(t, { deps: { protocol: 'v4c', userAgent: 'TestAgent' } })
  h.trouter.start()
  await h.flush()
  assert.equal(h.of('allocate').length + h.of('handshake').length, 0)
  const s = h.sockets[0]
  assert.ok(s.url.startsWith('wss://go.trouter.teams.microsoft.com/v4/c?'))
  assert.equal(Object.keys(s.headers).some((k) => k.toLowerCase() === 'x-skypetoken'), false)
  assert.ok(!s.url.includes(TOKEN))
  assert.equal(s.headers.Origin, 'https://teams.microsoft.com')
  assert.equal(s.headers['User-Agent'], 'TestAgent')
  s.receive('1::')
  await h.flush()
  const auth = JSON.parse(s.sent[0].slice(4))
  assert.equal(auth.name, 'user.authenticate')
  assert.deepEqual(auth.args[0], { headers: { 'X-Skypetoken': TOKEN } })
  assert.equal(h.of('register').length, 0)
  assert.equal(h.trouter.up, false)
  s.receive(connectedFrame(1))
  await h.flush()
  const reg = h.of('register')
  assert.equal(reg.length, 1)
  assert.equal(JSON.parse(reg[0].body ?? '{}').transports.TROUTER[0].path, info(1).surl)
  assert.equal(h.trouter.surl, info(1).surl)
  assert.deepEqual(h.ups, [info(1).surl])
  assert.ok(h.logs.includes('Anruf-Trouter: verbunden und registriert'))
})

test('v4c nach Abbruch: ccid in der Adresse, connectparams der letzten Verbindung in user.authenticate', async (t) => {
  const h = harness(t, { deps: { protocol: 'v4c' } })
  h.trouter.start()
  await h.flush()
  const first = info(1)
  h.sockets[0].receive('1::')
  h.sockets[0].receive(`5:::${JSON.stringify({ name: 'trouter.connected', args: [first] })}`)
  await h.flush()
  h.sockets[0].onclose?.({ code: 1006 })
  await h.tick(2_000)
  const s = h.sockets[1]
  assert.ok(s, 'kein neuer Versuch')
  // War verbunden: kein Rückfall auf v4a
  assert.ok(s.url.includes('/v4/c?'))
  assert.equal(new URL(s.url).searchParams.get('ccid'), 'ccid-1')
  s.receive('1::')
  await h.flush()
  assert.deepEqual(JSON.parse(s.sent[0].slice(4)).args[0].connectparams, first.connectparams)
  s.receive(connectedFrame(2))
  await h.flush()
  assert.equal(h.trouter.surl, info(2).surl)
})

test('v4c scheitert beim Aufbau: nächster Versuch über v4a, danach wieder v4c; Log nennt den Weg', async (t) => {
  const h = harness(t, { deps: { protocol: 'v4c' }, routes: { handshake: () => ({ status: 200, text: '<html></html>' }) } })
  h.trouter.start()
  await h.flush()
  h.sockets[0].onclose?.({ code: 1006 })
  assert.ok(h.logs.some((l) => l.startsWith('Anruf-Trouter (v4c): closed (Code 1006)')))
  await h.tick(2_000)
  assert.equal(h.of('allocate').length, 1)
  assert.equal(h.of('handshake').length, 1)
  assert.equal(h.of('handshake')[0].headers.accept, '*/*')
  assert.ok(h.logs.some((l) => l.startsWith('Anruf-Trouter (v4a): handshake (HTTP 200, 13 Zeichen, 1 Teile') && l.includes('HTML true')))
  await h.tick(4_000)
  assert.equal(h.sockets.length, 2)
  assert.ok(h.sockets[1].url.includes('/v4/c?'))
  assert.equal(h.of('allocate').length, 1)
})

test('v4c ohne trouter.connected: nach 30 s Abbruch, Log zeigt die gesehenen Rahmen', async (t) => {
  const h = harness(t, { deps: { protocol: 'v4c' } })
  h.trouter.start()
  await h.flush()
  h.sockets[0].receive('1::')
  h.sockets[0].receive('5:::{"name":"irgendwas"}')
  await h.tick(30_000)
  assert.ok(h.logs.some((l) => l.startsWith('Anruf-Trouter (v4c): timeout (gesehen: connect ev:irgendwas)')), h.logs.join('\n'))
  assert.equal(h.trouter.up, false)
})

test('v4c: trouter.connected mit fremder Adresse wird verworfen', async (t) => {
  const h = harness(t, { deps: { protocol: 'v4c' } })
  h.trouter.start()
  await h.flush()
  h.sockets[0].receive('1::')
  h.sockets[0].receive(connectedFrame(1, { surl: 'https://trouter.example.org/v4/f/X/' }))
  await h.flush()
  assert.equal(h.of('register').length, 0)
  assert.equal(h.trouter.up, false)
  assert.ok(h.logs.some((l) => l.startsWith('Anruf-Trouter (v4c): connected (Antwort unlesbar)')))
})
