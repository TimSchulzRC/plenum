import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { CallingEngine, type CallingEngineDeps, type CallingUrls, type FetchInit } from '../src/main/calling/engine.ts'
import { DEFAULT_CONVERSATION_SERVICE, type IncomingInvite } from '../src/main/calling/ngc.ts'
import type { SessionEvent } from '../src/main/calling/session.ts'
import type { SocketLike } from '../src/main/calling/trouter.ts'

// Ausgedachte Adressen, IDs und Token
const TOKEN = 'SKYPE-TOKEN-PLATZHALTER'
const EPID = '00000000-0000-4000-8000-0000000000e1'
const SOCKETIO = 'https://trouter.example-01.teams.microsoft.com/'
const API = 'https://api.flightproxy.teams.microsoft.com/api/v2/ep/conv-test'
const SELF_MRI = '8:orgid:00000000-0000-0000-0000-0000000000a1'
const PEER = '8:orgid:00000000-0000-0000-0000-0000000000b2'
const START = 1_800_000_000_000

const surlOf = (n: number) => `https://trouter.example-01.teams.microsoft.com/v4/f/TESTSURL${n}/`

class FakeSocket implements SocketLike {
  readonly sent: string[] = []
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onclose: ((ev: { code?: number }) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  send(data: string): void {
    this.sent.push(data)
  }
  close(): void {}
  receive(text: string): void {
    this.onmessage?.({ data: text })
  }
}

interface Call extends FetchInit {
  url: string
}

type Reply = { status: number; text: string }

function isTrouter(url: string): boolean {
  return url.includes('/v4/a') || url.includes('socket.io/1/') || url.includes('/registrar/')
}

function harness(t: TestContext, o: { api?: (c: Call) => Reply | Promise<Reply>; urls?: CallingUrls; deps?: Partial<CallingEngineDeps> } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START })
  const calls: Call[] = []
  const sockets: FakeSocket[] = []
  const incoming: IncomingInvite[] = []
  const ups: boolean[] = []
  const logs: string[] = []
  const sleeps: number[] = []
  const state = { token: TOKEN as string | undefined, allocations: 0, api: o.api }
  const engine = new CallingEngine({
    accountId: 'konto-1',
    epid: EPID,
    skypeToken: () => state.token,
    clientVersion: () => '1.0.0.0',
    clientInfo: () => 'SkypeSpaces/1.0.0.0/test',
    urls: () => o.urls ?? {},
    fetch: async (url, init) => {
      const c = { url, ...init }
      calls.push(c)
      if (url.includes('/v4/a')) {
        const n = ++state.allocations
        return { status: 200, text: JSON.stringify({ socketio: SOCKETIO, surl: surlOf(n), connectparams: { se: String(START / 1000 + 86_400), sig: `sig-${n}` } }) }
      }
      if (url.includes('socket.io/1/')) return { status: 200, text: `sitzung${state.allocations}:40:60:websocket` }
      if (url.includes('/registrar/')) return { status: 202, text: '' }
      return state.api ? state.api(c) : { status: 200, text: '' }
    },
    socket: () => {
      const s = new FakeSocket()
      sockets.push(s)
      return s
    },
    log: (l) => logs.push(l),
    onIncoming: (inv) => incoming.push(inv),
    onUp: (up) => ups.push(up),
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    // Diese Tests prüfen Sitzungen, der Weg über /v4/a braucht keine Trouter-Ereignisse
    trouterProtocol: 'v4a',
    ...o.deps
  })
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r))
  }
  const tick = async (ms: number): Promise<void> => {
    t.mock.timers.tick(ms)
    await flush()
  }
  const connect = async (): Promise<void> => {
    engine.start()
    await flush()
    sockets.at(-1)!.receive('1::')
    await flush()
  }
  let frameId = 100
  // Trouter-Anfrage an Plenum schicken, Antwort-Frame zurück
  const request = (url: string, body: unknown, headers: Record<string, string> = {}): any => {
    const s = sockets.at(-1)!
    const id = ++frameId
    s.receive(`3:::${JSON.stringify({ id, method: 'POST', url, headers, body: typeof body === 'string' ? body : JSON.stringify(body) })}`)
    const out = s.sent.filter((f) => f.startsWith('3:::')).map((f) => JSON.parse(f.slice(4)))
    const r = out.find((x) => x.id === id)
    assert.ok(r, 'keine Antwort auf die Anfrage')
    return r
  }
  const api = () => calls.filter((c) => !isTrouter(c.url))
  return { engine, calls, sockets, incoming, ups, logs, sleeps, state, flush, tick, connect, request, api }
}

function sessionDeps(events: SessionEvent[] = []) {
  return {
    self: { id: SELF_MRI, displayName: 'Erika Beispiel', endpointId: EPID, participantId: 'leg-self', languageId: 'de-DE' },
    applyAnswer: async () => undefined,
    answerOffer: async () => 'v=0 antwort',
    onEvent: (e: SessionEvent) => events.push(e)
  }
}

const CONV = { conversationController: `${API}/controller`, sequenceNumber: 1, links: { leave: `${API}/leave`, notificationLinks: `${API}/notificationLinks` } }

function pathOf(url: string): string {
  return new URL(url).pathname
}

// ---------- HTTP zum Anrufdienst ----------

test('Anfrage an den Anrufdienst: Token, Chain-ID, Client-Kennung, JSON-Körper und 15 s je Versuch', async (t) => {
  const h = harness(t, { api: () => ({ status: 201, text: '{"ok":true}' }) })
  const r = await h.engine.http('POST', `${API}/leave`, { a: 1 }, { callId: 'call-1', name: 'leave' })
  assert.deepEqual(r, { status: 201, json: { ok: true } })
  const [c] = h.calls
  assert.equal(c.method, 'POST')
  assert.equal(c.body, '{"a":1}')
  assert.equal(c.timeout, 15_000)
  assert.equal(c.headers['X-Skypetoken'], TOKEN)
  assert.equal(c.headers['X-Microsoft-Skype-Chain-ID'], 'call-1')
  assert.equal(c.headers['X-Microsoft-Skype-Client'], 'SkypeSpaces/1.0.0.0/test')
  assert.equal(c.headers['Content-Type'], 'application/json')
  await h.engine.http('POST', `${API}/ack`, null, { callId: 'call-1', name: 'ack' })
  assert.equal(h.calls[1].body, undefined)
  assert.equal(h.calls[1].headers['Content-Type'], undefined)
})

test('Fremder Host bekommt kein Token: Status 0 ohne Anfrage', async (t) => {
  const h = harness(t)
  for (const url of ['https://evil.example/leave', 'http://api.flightproxy.teams.microsoft.com/leave', 'https://teams.microsoft.com.evil.example/x', 'kaputt']) {
    assert.deepEqual(await h.engine.http('POST', url, {}, { callId: 'c', name: 'leave' }), { status: 0 })
  }
  assert.equal(h.calls.length, 0)
  assert.ok(h.logs.every((l) => !l.includes('evil')))
})

test('Wiederholt bei 0, 429 und 5xx nach 200 ms, 1 s und 5 s, höchstens vier Versuche', async (t) => {
  const h = harness(t, { api: () => ({ status: 503, text: '' }) })
  const r = await h.engine.http('POST', `${API}/x`, {}, { callId: 'c', name: 'x' })
  assert.equal(r.status, 503)
  assert.equal(h.calls.length, 4)
  assert.deepEqual(h.sleeps, [200, 1_000, 5_000])
  // Jeder Versuch mit eigener Message-ID
  assert.equal(new Set(h.calls.map((c) => c.headers['X-Microsoft-Skype-Message-ID'])).size, 4)
})

test('Netzfehler und 429 werden wiederholt bis zum Erfolg', async (t) => {
  let n = 0
  const h = harness(t, {
    api: () => {
      n++
      if (n === 1) throw new Error('ECONNRESET')
      if (n === 2) return { status: 429, text: '' }
      return { status: 200, text: '{"links":{}}' }
    }
  })
  const r = await h.engine.http('POST', `${API}/x`, {}, { callId: 'c', name: 'x' })
  assert.deepEqual(r, { status: 200, json: { links: {} } })
  assert.deepEqual(h.sleeps, [200, 1_000])
})

test('4xx ohne Wiederholung; ohne Token 401 ohne Anfrage', async (t) => {
  const h = harness(t, { api: () => ({ status: 404, text: 'kein json' }) })
  assert.deepEqual(await h.engine.http('DELETE', `${API}/callLeg`, {}, { callId: 'c', name: 'hangup' }), { status: 404, json: undefined })
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].method, 'DELETE')
  h.state.token = undefined
  assert.deepEqual(await h.engine.http('POST', `${API}/x`, {}, { callId: 'c', name: 'x' }), { status: 401 })
  assert.equal(h.calls.length, 1)
})

// ---------- Verteilung der Trouter-Anfragen ----------

test('Rückruf an unbekannte Sitzung: 404', async (t) => {
  const h = harness(t)
  await h.connect()
  const r = h.request('/v4/f/TESTSURL1/callAgent/00000000-0000-4000-8000-00000000dead/0badf00d/call/end/', { callEnd: { code: 0 } })
  assert.equal(r.status, 404)
  await h.engine.stop()
})

test('Rückruf an laufende Sitzung: callAcceptance bekommt die Bestätigung im Körper der Trouter-Antwort', async (t) => {
  const h = harness(t, { api: (c) => (c.url === DEFAULT_CONVERSATION_SERVICE ? { status: 201, text: JSON.stringify(CONV) } : { status: 200, text: '' }) })
  await h.connect()
  const events: SessionEvent[] = []
  const s = h.engine.createSession('outgoing', sessionDeps(events))
  assert.equal(h.engine.sessions.get(s.sessionId), s)
  await s.start({ offer: 'v=0 angebot', modalities: ['Audio'], to: [{ id: PEER }] })
  const start = h.api()[0]
  assert.equal(start.url, DEFAULT_CONVERSATION_SERVICE)
  const body = JSON.parse(start.body ?? '{}')
  const acceptance = body.callInvitation.links.acceptance
  assert.ok(acceptance.startsWith(`${surlOf(1)}callAgent/${s.sessionId}/`))
  const r = h.request(pathOf(acceptance), { callAcceptance: { mediaContent: { blob: 'v=0 antwort' }, links: { callLeg: `${API}/callLeg` } } }, { 'X-Microsoft-Skype-Message-ID': 'm-1' })
  assert.equal(r.status, 200)
  assert.ok(JSON.parse(r.body).callAcceptanceAcknowledgement.links.mediaRenegotiation.startsWith(`${surlOf(1)}callAgent/${s.sessionId}/`))
  await h.flush()
  assert.equal(s.phase, 'connected')
  await h.engine.stop()
})

test('Message-ID aus den Kopfzeilen (beliebige Schreibweise) verhindert doppelte Bearbeitung', async (t) => {
  const h = harness(t)
  await h.connect()
  const events: SessionEvent[] = []
  const s = h.engine.createSession('outgoing', sessionDeps(events))
  const url = `/v4/f/TESTSURL1/callAgent/${s.sessionId}/0badf00d/conversation/rosterUpdate/`
  h.request(url, { participants: {} }, { 'x-microsoft-skype-message-id': 'm-7' })
  h.request(url, { participants: {} }, { 'X-Microsoft-Skype-Message-ID': 'm-7' })
  await h.flush()
  assert.equal(events.filter((e) => e.type === 'roster').length, 1)
  await h.engine.stop()
})

test('Beendete Sitzung wird entfernt, späte Rückrufe bekommen 404', async (t) => {
  const h = harness(t)
  await h.connect()
  const events: SessionEvent[] = []
  const s = h.engine.createSession('outgoing', sessionDeps(events))
  s.end('remote', { code: 0, acceptedElsewhere: false })
  assert.equal(h.engine.sessions.has(s.sessionId), false)
  assert.equal(events.at(-1)?.type, 'ended')
  assert.equal(h.request(`/v4/f/TESTSURL1/callAgent/${s.sessionId}/0badf00d/call/end/`, { callEnd: {} }).status, 404)
  await h.engine.stop()
})

// ---------- eingehende Anrufe ----------

function push(callId: string, evt: number | string = 107) {
  const payload = {
    callNotification: {
      from: { id: PEER, displayName: 'Max Muster' },
      to: { participantId: 'leg-0001' },
      links: { attach: `${API}/attach` },
      callModalities: ['Audio']
    },
    conversationInvitation: { conversationController: `${API}/controller`, isMultiParty: false },
    debugContent: { callId }
  }
  return { evt, gp: Buffer.from(JSON.stringify(payload)).toString('base64') }
}

test('Eingehender Anruf (evt 107): sofort 200, Meldung einmal je Anruf-ID', async (t) => {
  const h = harness(t)
  await h.connect()
  const r = h.request('/v4/f/TESTSURL1/', push('call-in-1'))
  assert.equal(r.status, 200)
  // Erst antworten, dann melden
  assert.equal(h.incoming.length, 0)
  await h.flush()
  assert.equal(h.incoming.length, 1)
  assert.equal(h.incoming[0].callId, 'call-in-1')
  assert.equal(h.incoming[0].attachUrl, `${API}/attach`)
  assert.equal(h.incoming[0].callerName, 'Max Muster')
  // Derselbe Anruf noch einmal (anderer Push), dann ein neuer als evt-Text
  assert.equal(h.request('/v4/f/TESTSURL1/', push('call-in-1')).status, 200)
  h.request('/v4/f/TESTSURL1/', push('call-in-2', '107'))
  await h.flush()
  assert.deepEqual(
    h.incoming.map((i) => i.callId),
    ['call-in-1', 'call-in-2']
  )
  assert.ok(h.logs.every((l) => !l.includes('Max Muster')))
  await h.engine.stop()
})

test('Derselbe Anruf klingelt nach 10 min wieder (Speicher der gemeldeten Anrufe läuft ab)', async (t) => {
  const h = harness(t)
  await h.connect()
  h.request('/v4/f/TESTSURL1/', push('call-in-1'))
  await h.flush()
  for (let i = 0; i < 21; i++) {
    await h.tick(30_000)
    h.sockets.at(-1)!.receive('2::')
  }
  h.request('/v4/f/TESTSURL1/', push('call-in-1'))
  await h.flush()
  assert.equal(h.incoming.length, 2)
  await h.engine.stop()
})

test('Push ohne lesbaren Inhalt und unbekannte Anfragen: 200 und Logzeile ohne IDs', async (t) => {
  const h = harness(t)
  await h.connect()
  assert.equal(h.request('/v4/f/TESTSURL1/', { evt: 107, gp: '%%%' }).status, 200)
  assert.equal(h.request('/v4/f/TESTSURL1/00000000-0000-4000-8000-0000000000aa/irgendwas', { evt: 3 }).status, 200)
  assert.equal(h.request('/v4/f/TESTSURL1/', 'kein json').status, 200)
  await h.flush()
  assert.equal(h.incoming.length, 0)
  assert.ok(h.logs.some((l) => l.includes('evt 107') && l.includes('ohne lesbaren Inhalt')))
  const unknown = h.logs.find((l) => l.includes('unbekannte Anfrage') && l.includes('evt 3'))
  assert.ok(unknown)
  assert.ok(!unknown.includes('00000000-0000-4000-8000-0000000000aa'))
  // base64url-ID der Trouter-Adresse wird ebenfalls geschwärzt
  assert.equal(h.request('/v4/f/Ab3dEf_gH1jK-lMn0pQ/', { evt: 4 }).status, 200)
  const b64 = h.logs.find((l) => l.includes('evt 4'))
  assert.ok(b64?.includes('(f/{id}/, evt 4)'), b64)
  // Anruf auf anderem Gerät (115/116): beantwortet, ohne Logzeile
  const before = h.logs.length
  assert.equal(h.request('/v4/f/Ab3dEf_gH1jK-lMn0pQ/', { evt: 115 }).status, 200)
  assert.equal(h.request('/v4/f/Ab3dEf_gH1jK-lMn0pQ/', { evt: 116 }).status, 200)
  assert.equal(h.logs.length, before)
  await h.engine.stop()
})

// ---------- Trouter-Wechsel und Ende ----------

test('Neue Trouter-Adresse: laufende Anrufe nennen ihre Rückrufe neu', async (t) => {
  const h = harness(t, { api: (c) => (c.url === DEFAULT_CONVERSATION_SERVICE ? { status: 201, text: JSON.stringify(CONV) } : { status: 200, text: '' }) })
  await h.connect()
  assert.equal(h.engine.surl, surlOf(1))
  const s = h.engine.createSession('outgoing', sessionDeps())
  await s.start({ offer: 'v=0', modalities: ['Audio'], to: [{ id: PEER }] })
  h.sockets[0].onclose?.({ code: 1006 })
  assert.equal(h.engine.up, false)
  // Backoff 2 s ± 20 % (Zufall des Trouters nicht ersetzt)
  await h.tick(2_400)
  h.sockets[1].receive('1::')
  await h.flush()
  assert.equal(h.engine.surl, surlOf(2))
  assert.deepEqual(h.ups, [true, false, true])
  const refresh = h.api().filter((c) => c.url === `${API}/notificationLinks`)
  assert.equal(refresh.length, 1)
  const body = JSON.parse(refresh[0].body ?? '{}')
  assert.ok(body.links.conversationUpdate.startsWith(`${surlOf(2)}callAgent/${s.sessionId}/`))
  await h.engine.stop()
})

test('Stop legt laufende Anrufe auf und meldet beim Registrar ab', async (t) => {
  const h = harness(t, { api: (c) => (c.url === DEFAULT_CONVERSATION_SERVICE ? { status: 201, text: JSON.stringify(CONV) } : { status: 200, text: '' }) })
  await h.connect()
  const events: SessionEvent[] = []
  const s = h.engine.createSession('outgoing', sessionDeps(events))
  await s.start({ offer: 'v=0', modalities: ['Audio'], to: [{ id: PEER }] })
  await h.engine.stop()
  assert.equal(h.engine.sessions.size, 0)
  assert.ok(h.api().some((c) => c.url === `${API}/leave`))
  assert.ok(h.calls.some((c) => c.method === 'DELETE' && c.url.endsWith(`/registrations/${EPID}`)))
  assert.equal(events.find((e) => e.type === 'ended')?.type, 'ended')
})

test('waitUp: wartet auf die Registrierung', async (t) => {
  let connectAfterSleeps = 3
  const h = harness(t, {
    deps: {
      sleep: async (ms) => {
        t.mock.timers.tick(ms)
        for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r))
        if (--connectAfterSleeps === 0) h.sockets.at(-1)?.receive('1::')
      }
    }
  })
  h.engine.start()
  await h.flush()
  assert.equal(await h.engine.waitUp(), surlOf(1))
  await h.engine.stop()
})

test('waitUp: ohne Registrierung undefined nach der Frist', async (t) => {
  const g = harness(t, {
    deps: {
      sleep: async (ms) => {
        t.mock.timers.tick(ms)
      }
    }
  })
  g.state.token = undefined
  g.engine.start()
  const before = Date.now()
  assert.equal(await g.engine.waitUp(5_000), undefined)
  assert.ok(Date.now() - before >= 5_000)
  await g.engine.stop()
})

test('Unterhaltungsdienst auf fremdem Host: kein Token dorthin und der Start scheitert sofort', async (t) => {
  const h = harness(t, { urls: { conversationService: 'https://evil.example/epconv/' } })
  await h.connect()
  const events: SessionEvent[] = []
  const s = h.engine.createSession('outgoing', sessionDeps(events))
  await assert.rejects(s.start({ offer: 'v=0', modalities: ['Audio'], to: [{ id: PEER }] }))
  assert.equal(h.api().length, 0)
  assert.equal(s.ended, true)
  await h.engine.stop()
})
