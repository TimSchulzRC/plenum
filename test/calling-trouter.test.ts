import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { gzipSync } from 'node:zlib'
import {
  Backoff,
  CALLS_APP,
  CHAT_APP,
  connectExpiry,
  parseFrame,
  parseTrouterInfo,
  REGISTRAR_URL,
  stableEndpointId,
  Trouter,
  TROUTER_URL,
  type RequestReply,
  type SocketLike,
  type TrouterDeps,
  type TrouterRequest,
  v4cBase,
  v4cUrl
} from '../src/main/calling/trouter.ts'

// Ausgedachte Adressen, IDs und Token
const TOKEN = 'SKYPE-TOKEN-PLATZHALTER'
const EPID = '00000000-0000-4000-8000-0000000000e1'
const START = 1_800_000_000_000

function info(n = 1, seOffsetS = 86_400) {
  return {
    surl: `https://trouter.example-01.teams.microsoft.com/v4/f/TESTSURL${n}/`,
    ccid: `ccid-${n}`,
    connectparams: { sr: `sr-${n}`, issuer: 'test', sp: 'connect', se: String(Math.floor(Date.now() / 1000) + seOffsetS), sig: `sig-${n}` }
  }
}

const connectedFrame = (arg: unknown) => `5:::${JSON.stringify({ name: 'trouter.connected', args: [arg] })}`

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

function harness(t: TestContext, o: { register?: (n: number) => number; deps?: Partial<TrouterDeps>; onRequest?: (req: TrouterRequest, body: string | undefined) => RequestReply | void } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START })
  const calls: Call[] = []
  const sockets: FakeSocket[] = []
  const requests: { req: TrouterRequest; body: string | undefined }[] = []
  const ups: (string | undefined)[] = []
  const logs: string[] = []
  const state = { token: TOKEN as string | undefined, gaps: 0, registrations: 0 }
  const trouter = new Trouter({
    app: CALLS_APP,
    epid: EPID,
    skypeToken: () => state.token,
    clientVersion: () => '1.0.0.0',
    http: async (url, init) => {
      calls.push({ url, ...init })
      if (init.method === 'DELETE') return { status: 200, text: '' }
      return { status: o.register?.(++state.registrations) ?? 202, text: '' }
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
    onGap: () => state.gaps++,
    log: (l) => logs.push(l),
    now: () => Date.now(),
    random: () => 0.5,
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
  // Server-Seite einer Verbindung: 1::, auf user.authenticate folgt trouter.connected
  const serve = async (s: FakeSocket, arg: unknown = info(sockets.indexOf(s) + 1)): Promise<void> => {
    s.receive('1::')
    s.receive(connectedFrame(arg))
    await flush()
  }
  const connect = async (): Promise<FakeSocket> => {
    trouter.start()
    await flush()
    const s = sockets.at(-1)!
    await serve(s)
    return s
  }
  const registrations = () => calls.filter((c) => c.method === 'POST')
  return { trouter, calls, sockets, requests, ups, logs, state, flush, tick, live, serve, connect, registrations }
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

test('trouter.connected prüfen: nur Adressen bei Microsoft, Ablauf in Sekunden oder Millisekunden', () => {
  const ok = parseTrouterInfo({ surl: 'https://trouter.example-01.teams.microsoft.com/v4/f/X', ccid: 'c', connectparams: { se: 1, sig: 'a' } })
  assert.deepEqual(ok, { surl: 'https://trouter.example-01.teams.microsoft.com/v4/f/X/', ccid: 'c', connectparams: { se: '1', sig: 'a' } })
  assert.equal(parseTrouterInfo({ surl: 'https://trouter.example.org/v4/f/X/', connectparams: {} }), null)
  assert.equal(parseTrouterInfo({ surl: 'https://trouter.example-01.teams.microsoft.com/v4/f/X/' }), null)
  const surl = 'https://trouter.example-01.teams.microsoft.com/'
  assert.equal(connectExpiry({ surl, connectparams: { se: '1800000000' } }), 1_800_000_000_000)
  assert.equal(connectExpiry({ surl, connectparams: { se: '1800000000000' } }), 1_800_000_000_000)
  assert.equal(connectExpiry({ surl, connectparams: {} }), undefined)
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

test('v4c-Adresse: /v3/c und /v4/a werden zu wss://…/v4/c, Abfrage ohne Token', () => {
  assert.equal(v4cBase('https://go-eu.trouter.teams.microsoft.com/v3/c'), 'wss://go-eu.trouter.teams.microsoft.com/v4/c')
  assert.equal(v4cBase('https://go.trouter.teams.microsoft.com/v4/a'), 'wss://go.trouter.teams.microsoft.com/v4/c')
  const o = { epid: EPID, product: 'SkypeSpaces', clientVersion: '1.0.0.0', conNum: '1_1', corId: 'kor-1' }
  const u = new URL(v4cUrl(TROUTER_URL, o))
  assert.equal(`${u.protocol}//${u.host}${u.pathname}`, 'wss://go.trouter.teams.microsoft.com/v4/c')
  assert.equal(u.searchParams.get('epid'), EPID)
  assert.equal(u.searchParams.get('timeout'), '40')
  assert.equal(u.searchParams.get('cor_id'), 'kor-1')
  assert.equal(u.searchParams.get('con_num'), '1_1')
  assert.equal(u.searchParams.has('ccid'), false)
  assert.equal(JSON.parse(u.searchParams.get('tc') ?? '{}').ua, 'SkypeSpaces')
  assert.equal(new URL(v4cUrl(TROUTER_URL, { ...o, ccid: 'ccid-9' })).searchParams.get('ccid'), 'ccid-9')
})

test('Endpunkt-ID: gleich für denselben Schlüssel, Form einer UUID v4', () => {
  const a = stableEndpointId('plenum-calls:konto-1')
  assert.equal(a, stableEndpointId('plenum-calls:konto-1'))
  assert.notEqual(a, stableEndpointId('plenum-chat:konto-1'))
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

// ---------- Verbindung ----------

test('Verbindet: WebSocket ohne Token, user.authenticate nach 1::, Registrierung nach trouter.connected', async (t) => {
  const h = harness(t, { deps: { userAgent: 'TestAgent' } })
  h.trouter.start()
  await h.flush()
  const s = h.sockets[0]
  assert.ok(s.url.startsWith(`${TROUTER_URL}?`))
  assert.ok(!s.url.includes(TOKEN))
  assert.equal(Object.keys(s.headers).some((k) => k.toLowerCase() === 'x-skypetoken'), false)
  assert.equal(s.headers.Origin, 'https://teams.microsoft.com')
  assert.equal(s.headers['User-Agent'], 'TestAgent')
  s.receive('1::')
  await h.flush()
  const auth = JSON.parse(s.sent[0].slice(4))
  assert.equal(auth.name, 'user.authenticate')
  assert.deepEqual(auth.args[0], { headers: { 'X-Skypetoken': TOKEN } })
  assert.equal(h.registrations().length, 0)
  assert.equal(h.trouter.up, false)
  s.receive(connectedFrame(info(1)))
  await h.flush()
  const [reg] = h.registrations()
  assert.equal(reg.url, REGISTRAR_URL)
  assert.equal(reg.headers['X-Skypetoken'], TOKEN)
  const body = JSON.parse(reg.body ?? '{}')
  assert.equal(body.registrationId, EPID)
  assert.equal(body.clientDescription.appId, 'SkypeSpacesWeb')
  assert.equal(body.clientDescription.templateKey, 'SkypeSpacesWeb_2.6')
  assert.equal(body.transports.TROUTER[0].path, info(1).surl)
  assert.equal(body.transports.TROUTER[0].ttl, 3600)
  assert.equal(h.trouter.surl, info(1).surl)
  assert.deepEqual(h.ups, [info(1).surl])
  assert.deepEqual(h.logs, ['Anruf-Trouter: verbunden und registriert'])
  assert.equal(h.state.gaps, 1)
  await h.trouter.stop()
})

test('Chat-Trouter: eigene App beim Registrar, Produkt TeamsCDL, Adresse aus der Konfiguration des Chat-Dienstes', async (t) => {
  const h = harness(t, { deps: { app: CHAT_APP, trouterUrl: () => 'https://go-eu.trouter.teams.microsoft.com/v3/c' } })
  const s = await h.connect()
  assert.ok(s.url.startsWith('wss://go-eu.trouter.teams.microsoft.com/v4/c?'))
  assert.equal(JSON.parse(new URL(s.url).searchParams.get('tc') ?? '{}').ua, 'TeamsCDL')
  const body = JSON.parse(h.registrations()[0].body ?? '{}')
  assert.equal(body.clientDescription.appId, 'TeamsCDLWebWorker')
  assert.equal(body.clientDescription.templateKey, 'TeamsCDLWebWorker_2.7')
  assert.deepEqual(h.logs, ['Chat-Trouter: verbunden und registriert'])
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
  assert.equal(h.sockets.length, 1)
  await h.tick(2_000)
  assert.equal(h.sockets.length, 2)
  await h.trouter.stop()
})

test('Server schließt: Backoff 2 s, dann 4 s; wieder verbunden mit ccid und connectparams, meldet die Lücke', async (t) => {
  const h = harness(t)
  const s1 = await h.connect()
  s1.onclose?.({ code: 1006 })
  assert.equal(h.trouter.surl, undefined)
  assert.equal(h.ups.at(-1), undefined)
  await h.tick(1_999)
  assert.equal(h.sockets.length, 1)
  await h.tick(1)
  assert.equal(h.sockets.length, 2)
  // Zweiter Versuch scheitert gleich wieder
  h.sockets[1].onerror?.({})
  await h.tick(3_999)
  assert.equal(h.sockets.length, 2)
  await h.tick(1)
  const s3 = h.sockets[2]
  assert.equal(new URL(s3.url).searchParams.get('ccid'), 'ccid-1')
  await h.serve(s3)
  assert.equal(JSON.parse(s3.sent[0].slice(4)).args[0].connectparams.sig, 'sig-1')
  assert.equal(h.trouter.surl, info(3).surl)
  assert.equal(h.logs.at(-1), 'Anruf-Trouter: wieder verbunden')
  assert.equal(h.state.gaps, 2)
  // Nach Erfolg beginnt der Backoff wieder bei 2 s
  s3.receive('0::')
  await h.tick(2_000)
  assert.equal(h.sockets.length, 4)
  await h.trouter.stop()
})

test('trouter.connected mit fremder Adresse wird verworfen', async (t) => {
  const h = harness(t)
  h.trouter.start()
  await h.flush()
  await h.serve(h.sockets[0], { ...info(1), surl: 'https://trouter.example.org/v4/f/X/' })
  assert.equal(h.registrations().length, 0)
  assert.equal(h.trouter.up, false)
  assert.ok(h.logs.some((l) => l.startsWith('Anruf-Trouter: connected (Antwort unlesbar)')))
  await h.trouter.stop()
})

test('Fremde Adressen für Trouter oder Registrar: es gilt die Adresse von Microsoft', async (t) => {
  const h = harness(t, { deps: { trouterUrl: () => 'https://evil.example/v4/c', registrarUrl: () => 'https://evil.example/registrations' } })
  const s = await h.connect()
  assert.ok(s.url.startsWith(`${TROUTER_URL}?`))
  assert.equal(h.registrations()[0].url, REGISTRAR_URL)
  assert.ok(h.calls.every((c) => !c.url.includes('evil.example')))
  await h.trouter.stop()
})

test('Ohne Skype-Token kein Versuch; sobald es da ist, verbindet tokensChanged sofort', async (t) => {
  const h = harness(t)
  h.state.token = undefined
  h.trouter.start()
  await h.flush()
  h.trouter.tokensChanged()
  await h.flush()
  assert.equal(h.sockets.length, 0)
  h.state.token = TOKEN
  h.trouter.tokensChanged()
  await h.flush()
  assert.equal(h.sockets.length, 1)
  await h.trouter.stop()
})

test('Erneuern scheitert: neu verbinden statt die Registrierung ablaufen zu lassen', async (t) => {
  const h = harness(t, { register: (n) => (n === 2 ? 503 : 202) })
  await h.connect()
  await h.live(55 * 60_000)
  assert.equal(h.trouter.up, false)
  assert.equal(h.ups.at(-1), undefined)
  await h.tick(2_000)
  await h.serve(h.sockets[1])
  assert.equal(h.trouter.up, true)
  assert.equal(h.logs.at(-1), 'Anruf-Trouter: wieder verbunden')
  await h.trouter.stop()
})

test('Registrierung scheitert: nicht verbunden, neuer Versuch', async (t) => {
  const h = harness(t, { register: (n) => (n === 1 ? 500 : 202) })
  await h.connect()
  assert.equal(h.trouter.up, false)
  assert.ok(h.ups.every((u) => u === undefined))
  await h.tick(2_000)
  await h.serve(h.sockets[1])
  assert.equal(h.trouter.up, true)
  await h.trouter.stop()
})

test('Aufbau ohne trouter.connected: nach 30 s Abbruch, Log zeigt nur die Rahmenarten', async (t) => {
  const h = harness(t)
  h.trouter.start()
  await h.flush()
  h.sockets[0].receive('1::')
  h.sockets[0].receive('5:::{"name":"irgendwas"}')
  await h.tick(30_000)
  assert.equal(h.logs[0], 'Anruf-Trouter: timeout (gesehen: connect ev:irgendwas), neuer Versuch in 2 s')
  assert.equal(h.trouter.up, false)
  await h.tick(2_000)
  assert.equal(h.sockets.length, 2)
  await h.trouter.stop()
})

test('Registrierung wird 5 min vor Ablauf der TTL erneuert; verlorene Ereignisse werden bestätigt und gemeldet', async (t) => {
  const h = harness(t)
  const s = await h.connect()
  assert.equal(h.registrations().length, 1)
  await h.live(55 * 60_000)
  assert.equal(h.registrations().length, 2)
  assert.equal(h.trouter.up, true)
  s.receive('5:::{"name":"trouter.message_loss","args":[{"droppedIndicators":[{"tag":"t1","etag":"e1"},{"kein":"tag"}]}]}')
  await h.flush()
  assert.equal(h.registrations().length, 2)
  const ack = s.sent.filter((f) => f.includes('trouter.processed_message_loss'))
  assert.equal(ack.length, 1)
  assert.deepEqual(JSON.parse(ack[0].replace(/^5:\d+\+::/, '')).args, [{ droppedIndicators: [{ tag: 't1', etag: 'e1' }] }])
  assert.equal(h.state.gaps, 2)
  await h.trouter.stop()
})

test('Stop meldet beim Registrar ab und schließt den Socket', async (t) => {
  const h = harness(t)
  const s = await h.connect()
  await h.trouter.stop()
  const del = h.calls.filter((c) => c.method === 'DELETE')
  assert.equal(del.length, 1)
  assert.equal(del[0].url, `${REGISTRAR_URL}/${EPID}`)
  assert.equal(del[0].headers['X-Skypetoken'], TOKEN)
  assert.equal(s.closedWith, 1000)
  assert.equal(h.ups.at(-1), undefined)
  assert.equal(h.trouter.up, false)
  await h.tick(10 * 60_000)
  assert.equal(h.sockets.length, 1)
})

test('Stop ohne je verbunden zu sein: keine Abmeldung', async (t) => {
  const h = harness(t, { register: () => 500 })
  await h.connect()
  await h.trouter.stop()
  assert.equal(h.calls.filter((c) => c.method === 'DELETE').length, 0)
})

test('Pause trennt, Fortsetzen verbindet nach 1 s neu', async (t) => {
  const h = harness(t)
  const s = await h.connect()
  h.trouter.suspend()
  assert.equal(s.closedWith, 1000)
  assert.equal(h.trouter.up, false)
  await h.tick(60_000)
  assert.equal(h.sockets.length, 1)
  h.trouter.resume()
  await h.tick(999)
  assert.equal(h.sockets.length, 1)
  await h.tick(1)
  assert.equal(h.sockets.length, 2)
  await h.trouter.stop()
})

test('Vor Ablauf der connectparams: zweite Verbindung, Wechsel ohne Lücke, alte nach 3 s zu', async (t) => {
  const h = harness(t)
  h.trouter.start()
  await h.flush()
  const s1 = h.sockets[0]
  // se in 30 min, neue Verbindung 5 min vorher
  await h.serve(s1, info(1, 1_800))
  await h.live(25 * 60_000)
  assert.equal(h.sockets.length, 2)
  assert.equal(h.trouter.surl, info(1).surl)
  const s2 = h.sockets[1]
  await h.serve(s2)
  assert.equal(h.trouter.surl, info(2).surl)
  assert.deepEqual(h.ups, [info(1).surl, info(2).surl])
  assert.equal(h.state.gaps, 1)
  assert.equal(s1.closedWith, undefined)
  await h.tick(3_000)
  assert.equal(s1.closedWith, 1000)
  assert.equal(s2.closedWith, undefined)
  await h.trouter.stop()
})

test('Alte Verbindung bricht vor der Registrierung der neuen ab: die Lücke wird gemeldet', async (t) => {
  const h = harness(t)
  h.trouter.start()
  await h.flush()
  const s1 = h.sockets[0]
  await h.serve(s1, info(1, 1_800))
  await h.live(25 * 60_000)
  s1.onclose?.({ code: 1006 })
  assert.equal(h.trouter.up, false)
  await h.serve(h.sockets[1])
  assert.equal(h.trouter.surl, info(2).surl)
  assert.equal(h.sockets.length, 2)
  assert.equal(h.state.gaps, 2)
  await h.trouter.stop()
})

test('Wechsel: verlorene Ereignisse auf der neuen Verbindung vor ihrer Registrierung melden die Lücke', async (t) => {
  const h = harness(t)
  h.trouter.start()
  await h.flush()
  await h.serve(h.sockets[0], info(1, 1_800))
  await h.live(25 * 60_000)
  const s2 = h.sockets[1]
  s2.receive('1::')
  s2.receive('5:::{"name":"trouter.message_loss","args":[{"droppedIndicators":[{"tag":"t1"}]}]}')
  s2.receive(connectedFrame(info(2)))
  await h.flush()
  assert.equal(h.trouter.surl, info(2).surl)
  assert.equal(h.state.gaps, 2)
  await h.trouter.stop()
})

test('Alte Verbindung schließt während des Wechsels: kein weiterer Versuch', async (t) => {
  const h = harness(t)
  h.trouter.start()
  await h.flush()
  const s1 = h.sockets[0]
  await h.serve(s1, info(1, 1_800))
  await h.live(25 * 60_000)
  await h.serve(h.sockets[1])
  // Der Server schließt die alte Verbindung, bevor Plenum sie nach 3 s selbst schließt
  s1.onclose?.({ code: 1000 })
  await h.live(2 * 60_000)
  assert.equal(h.sockets.length, 2)
  assert.equal(h.trouter.surl, info(2).surl)
  await h.trouter.stop()
})
