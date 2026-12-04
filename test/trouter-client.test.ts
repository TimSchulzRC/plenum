import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { DEAD_AFTER, PING_EVERY, REGISTER_EVERY, TrouterClient, type SocketLike, type TrouterDeps } from '../src/main/engine/trouter-client.ts'

class FakeSocket implements SocketLike {
  sent: string[] = []
  closed = false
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
  // Antwortet auf ping wie der Server
  autoPong = true
  send(d: string): void {
    this.sent.push(d)
    const m = /^5:(\d+)\+::\{"name":"ping"\}$/.exec(d)
    if (m && this.autoPong) queueMicrotask(() => this.server(`6:::${m[1]}+["pong"]`))
  }
  close(): void {
    this.closed = true
  }
  server(text: string): void {
    this.onmessage?.({ data: text })
  }
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r))
}

function message(n: number, conv = '19:a@thread.v2') {
  const body = {
    type: 'EventMessage',
    resourceType: 'NewMessage',
    time: `2026-12-04T10:00:0${n}Z`,
    resourceLink: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/conversations/${conv}/messages/${n}`,
    resource: { id: String(n), version: String(n), messagetype: 'Text', conversationLink: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/conversations/${conv}` }
  }
  return `3:::${JSON.stringify({ id: 100 + n, method: 'POST', url: '/v4/f/AbC/messaging', headers: { 'MS-CV': 'cv' }, body: JSON.stringify(body) })}`
}

function setup(over: Partial<TrouterDeps> = {}) {
  const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = []
  const sockets: FakeSocket[] = []
  const payloads: string[] = []
  const lines: string[] = []
  let gaps = 0
  let infoStatus = 200
  let se = String(Math.floor(Date.now() / 1000) + 3600)
  let skype: string | undefined = 'SKYPE'
  const deps: TrouterDeps = {
    epid: 'ep-1',
    skypeToken: () => skype,
    spacesToken: () => 'SPACES',
    clientVersion: () => '49/1',
    http: async (url, init) => {
      calls.push({ url, ...init })
      if (url.includes('/v4/a')) {
        return {
          status: infoStatus,
          text: JSON.stringify({
            socketio: 'https://pub.trouter.teams.microsoft.com:443/',
            surl: `https://pub.trouter.teams.microsoft.com:3443/v4/f/S${calls.length}/`,
            ccid: 'cc',
            connectparams: { sig: 's', se }
          })
        }
      }
      if (url.includes('socket.io/1/?')) return { status: 200, text: 'sid1:180:180:websocket,xhr-polling' }
      if (url.includes('/registrations')) return { status: init.method === 'DELETE' ? 200 : 202, text: '' }
      return { status: 404, text: '' }
    },
    socket: (url, headers) => {
      const s = new FakeSocket(url, headers)
      sockets.push(s)
      return s
    },
    onPayload: (p) => payloads.push(p),
    onGap: () => gaps++,
    log: (l) => lines.push(l),
    now: () => Date.now(),
    random: () => 0.5,
    ...over
  }
  const client = new TrouterClient(deps)
  return {
    client,
    calls,
    sockets,
    payloads,
    lines,
    gaps: () => gaps,
    setInfoStatus: (s: number) => (infoStatus = s),
    setSe: (v: string) => (se = v),
    setSkype: (v: string | undefined) => (skype = v)
  }
}

async function connect(t: ReturnType<typeof setup>, index = 0) {
  await flush()
  const s = t.sockets[index]
  assert.ok(s, 'WebSocket offen')
  s.server('1::')
  await flush()
  return s
}

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_764_000_000_000 }))
afterEach(() => mock.timers.reset())

test('Aufbau: Info, Handshake, WebSocket, Anmeldung, Registrierung nur für den Chat-Dienst', async () => {
  const t = setup()
  t.client.start()
  const s = await connect(t)
  assert.ok(s.url.startsWith('wss://pub.trouter.teams.microsoft.com:443/socket.io/1/websocket/sid1?'))
  assert.equal(s.headers['X-Skypetoken'], 'SKYPE')
  assert.match(s.sent[0], /^5:::\{"name":"user.authenticate"/)
  const regs = t.calls.filter((c) => c.url.includes('/registrations'))
  assert.equal(regs.length, 1)
  const body = JSON.parse(regs[0].body!)
  assert.equal(body.registrationId, 'ep-1')
  assert.equal(body.clientDescription.appId, 'TeamsCDLWebWorker')
  assert.equal(t.client.up, true)
  // Tokens nie im Log
  assert.ok(t.lines.every((l) => !/SKYPE|SPACES/.test(l)))
})

test('Chat-Ereignis: Antwort an Trouter und einmal an die App', async () => {
  const t = setup()
  t.client.start()
  const s = await connect(t)
  s.server(message(1))
  s.server(message(1))
  assert.equal(t.payloads.length, 1)
  const res = s.sent.filter((x) => x.startsWith('3:::')).map((x) => JSON.parse(x.slice(4)))
  assert.deepEqual(
    res.map((r) => [r.id, r.status, r.headers['MS-CV']]),
    [
      [101, 200, 'cv.0'],
      [101, 200, 'cv.0']
    ]
  )
  // Präsenz: Antwort ja, an die App nein
  s.server(`3:::${JSON.stringify({ id: 5, url: '/v4/f/AbC/unifiedPresenceService', body: '{"presence":[]}' })}`)
  assert.equal(t.payloads.length, 1)
  assert.equal(s.sent.filter((x) => x.startsWith('3:::')).length, 3)
  const stats = t.client.takeStats()
  assert.equal(stats.requests, 3)
  assert.equal(stats.payloads, 1)
  assert.equal(stats.duplicates, 1)
})

test('Lebenszeichen, Erneuern der Registrierung und Neuverbindung, wenn nichts mehr kommt', async () => {
  const t = setup()
  t.client.start()
  const s = await connect(t)
  for (let i = 0; i < REGISTER_EVERY / PING_EVERY; i++) {
    mock.timers.tick(PING_EVERY)
    await flush()
  }
  assert.ok(s.sent.includes('5:1+::{"name":"ping"}'))
  assert.equal(t.calls.filter((c) => c.url.includes('/registrations')).length, 2)
  assert.equal(t.client.up, true)
  // Ab jetzt schweigt der Server
  s.autoPong = false
  mock.timers.tick(DEAD_AFTER + PING_EVERY)
  assert.equal(s.closed, true)
  assert.equal(t.client.up, false)
  mock.timers.tick(3000)
  const s2 = await connect(t, 1)
  assert.ok(s2)
  assert.equal(t.client.up, true)
  // Nach der Lücke einmal abgleichen
  assert.equal(t.gaps(), 1)
  assert.equal(t.client.takeStats().drops, 1)
})

test('Abbruch: Backoff wächst, eine gesunde Verbindung setzt ihn zurück', async () => {
  const t = setup()
  t.setInfoStatus(503)
  t.client.start()
  await flush()
  assert.equal(t.sockets.length, 0)
  mock.timers.tick(2000)
  await flush()
  mock.timers.tick(4000)
  await flush()
  assert.equal(t.calls.filter((c) => c.url.includes('/v4/a')).length, 3)
  t.setInfoStatus(200)
  mock.timers.tick(8000)
  await connect(t)
  assert.equal(t.client.up, true)
  // Erste Verbindung: keine Lücke zu melden
  assert.equal(t.gaps(), 0)
  t.sockets[0].onclose?.({ code: 1006 })
  mock.timers.tick(1999)
  await flush()
  assert.equal(t.sockets.length, 1)
  mock.timers.tick(1)
  await connect(t, 1)
  assert.equal(t.gaps(), 1)
})

test('Ohne Skype-Token wartet der Client und verbindet, sobald er da ist', async () => {
  const t = setup()
  t.setSkype(undefined)
  t.client.start()
  await flush()
  assert.equal(t.calls.length, 0)
  t.setSkype('SKYPE')
  t.client.tokensChanged()
  await connect(t)
  assert.equal(t.client.up, true)
})

test('Wechsel vor Ablauf der connectparams: neue Verbindung erst registriert, dann die alte zu, nichts doppelt', async () => {
  const t = setup()
  t.setSe(String(Math.floor(Date.now() / 1000) + 10 * 60))
  t.client.start()
  const s1 = await connect(t)
  s1.server(message(1))
  // 5 min vor Ablauf beginnt der Wechsel
  for (let i = 0; i < 10; i++) {
    mock.timers.tick(PING_EVERY)
    await flush()
  }
  assert.equal(t.sockets.length, 2)
  const s2 = t.sockets[1]
  // Während des Aufbaus kommt noch etwas über die alte
  s1.server(message(2))
  s2.server('1::')
  await flush()
  assert.equal(t.client.up, true)
  // Dasselbe Ereignis über beide Verbindungen nur einmal
  s2.server(message(2))
  s2.server(message(3))
  assert.deepEqual(
    t.payloads.map((p) => JSON.parse(JSON.parse(p.slice(4)).body).resource.id),
    ['1', '2', '3']
  )
  mock.timers.tick(3000)
  assert.equal(s1.closed, true)
  assert.equal(s2.closed, false)
  assert.equal(t.gaps(), 0)
  assert.equal(t.client.takeStats().swaps, 1)
})

test('Ruhezustand: zu ohne Neuverbindung, nach dem Aufwachen gleich neu', async () => {
  const t = setup()
  t.client.start()
  const s = await connect(t)
  t.client.suspend()
  assert.equal(s.closed, true)
  mock.timers.tick(10 * 60_000)
  await flush()
  assert.equal(t.sockets.length, 1)
  t.client.resume()
  mock.timers.tick(1000)
  await connect(t, 1)
  assert.equal(t.client.up, true)
})

test('Beenden meldet beim Registrar ab', async () => {
  const t = setup()
  t.client.start()
  const s = await connect(t)
  await t.client.stop()
  assert.equal(s.closed, true)
  const del = t.calls.find((c) => c.method === 'DELETE')
  assert.ok(del?.url.endsWith('/registrations/ep-1'))
  assert.equal(t.client.up, false)
})

test('Trouter-Adresse außerhalb von Microsoft: keine Verbindung, kein Token', async () => {
  const t = setup({
    http: async (url) => ({ status: 200, text: url.includes('/v4/a') ? JSON.stringify({ socketio: 'https://evil.example/', surl: 'https://evil.example/f/', connectparams: {} }) : '' })
  })
  t.client.start()
  await flush()
  assert.equal(t.sockets.length, 0)
  assert.equal(t.client.takeStats().failures.info, 1)
})
