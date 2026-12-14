import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CallSession, type HttpReply, type SessionDeps, type SessionEvent, type SessionKind } from '../src/main/calling/session.ts'
import { CALL_TIMEOUTS, type IncomingInvite, type LocalParticipant } from '../src/main/calling/ngc.ts'

// Ausgedachte Adressen und IDs
const SURL = 'https://trouter.example-01.teams.microsoft.com/v4/f/TESTSURL/'
const SVC = 'https://api.flightproxy.teams.microsoft.com/api/v2/epconv/'
const API = 'https://api.flightproxy.teams.microsoft.com/api/v2/ep/conv-test'
const SELF: LocalParticipant = {
  id: '8:orgid:00000000-0000-0000-0000-0000000000a1',
  displayName: 'Erika Beispiel',
  endpointId: '00000000-0000-4000-8000-0000000000e1',
  participantId: '00000000-0000-4000-8000-0000000000f1',
  languageId: 'de-DE'
}
const PEER = '8:orgid:00000000-0000-0000-0000-0000000000b2'

const CONV_LINKS = {
  leave: `${API}/leave`,
  notificationLinks: `${API}/notificationLinks`,
  updateEndpointState: `${API}/updateEndpointState`,
  publishState: `${API}/publishState`
}
const CALL_LINKS = { callLeg: `${API}/callLeg`, mediaRenegotiation: `${API}/mediaRenegotiation` }

// Rückruf-Adresse (die Sitzung darin wertet erst die Engine aus, hier zählt der Pfad)
function cb(path: string): string {
  return `${SURL}callAgent/00000000-0000-4000-8000-0000000000aa/0badf00d${path}`
}

interface Sent {
  method: string
  url: string
  body: any
  name: string
  callId: string
}

interface Timer {
  fn: () => void
  ms: number
  active: boolean
}

type Responder = (s: Sent) => HttpReply | Promise<HttpReply>

function harness(kind: SessionKind, o: { reply?: Responder; surl?: string | null; answerOffer?: (sdp: string) => Promise<string | null>; applyAnswer?: (sdp: string, provisional: boolean) => Promise<void> } = {}) {
  const sent: Sent[] = []
  const events: SessionEvent[] = []
  const logs: string[] = []
  const applied: { sdp: string; provisional: boolean }[] = []
  const offers: string[] = []
  const fresh: { fresh: boolean; escalation: boolean }[] = []
  const timers: Timer[] = []
  const deps: SessionDeps = {
    self: SELF,
    surl: () => (o.surl === null ? undefined : (o.surl ?? SURL)),
    conversationServiceUrl: () => SVC,
    http: async (method, url, body, opts) => {
      const s = { method, url, body, name: opts.name, callId: opts.callId }
      sent.push(s)
      return o.reply ? o.reply(s) : { status: 200 }
    },
    applyAnswer: async (sdp, provisional) => {
      applied.push({ sdp, provisional })
      if (o.applyAnswer) await o.applyAnswer(sdp, provisional)
    },
    answerOffer: async (sdp, x) => {
      offers.push(sdp)
      fresh.push(x)
      return o.answerOffer ? o.answerOffer(sdp) : 'v=0 eigene-antwort'
    },
    onEvent: (e) => events.push(e),
    log: (l) => logs.push(l),
    setTimer: (fn, ms) => {
      const t = { fn, ms, active: true }
      timers.push(t)
      return () => {
        t.active = false
      }
    },
    random: () => 0
  }
  const session = new CallSession(kind, deps)
  // Zeitgeber mit dieser Dauer auslösen (wie nach Ablauf der Zeit)
  const fire = (ms: number): void => {
    const due = timers.filter((t) => t.active && t.ms === ms)
    assert.ok(due.length > 0, `kein Zeitgeber mit ${ms} ms`)
    for (const t of due) {
      t.active = false
      t.fn()
    }
  }
  const active = (ms: number): boolean => timers.some((t) => t.active && t.ms === ms)
  const phases = (): string[] => events.filter((e) => e.type === 'phase').map((e: any) => e.phase)
  const ended = () => events.find((e) => e.type === 'ended') as Extract<SessionEvent, { type: 'ended' }> | undefined
  const named = (name: string) => sent.filter((s) => s.name === name)
  return { session, opts: o, sent, events, logs, applied, offers, fresh, fire, active, phases, ended, named }
}

// Mikrotasks und damit alle eingereihten Rückrufe abarbeiten (Netz und Zeitgeber sind ersetzt)
function settle(): Promise<void> {
  return new Promise((r) => setImmediate(r))
}

const START_REPLY = { status: 201, json: { conversationController: `${API}/controller`, sequenceNumber: 1, state: { isMultiParty: false }, links: CONV_LINKS } }

function startReply(s: Sent): HttpReply {
  return s.name === 'startCall' || s.name === 'join' ? START_REPLY : { status: 200 }
}

async function outgoing(o: Parameters<typeof harness>[1] = {}) {
  const h = harness('outgoing', { reply: startReply, ...o })
  await h.session.start({ offer: 'v=0 angebot', modalities: ['Audio'], to: [{ id: PEER }] })
  return h
}

async function connectedOutgoing(keepAliveS: number | null = 60) {
  const h = await outgoing()
  h.session.handle(cb('/call/acceptance/'), { callAcceptance: { mediaContent: { blob: 'v=0 antwort' }, links: CALL_LINKS, callKeepAliveInterval: keepAliveS } }, 'msg-acc')
  await settle()
  return h
}

// ---------- ausgehend ----------

test('Ausgehend: Startanfrage mit Angebot an den Unterhaltungsdienst, Adressen aus der Antwort', async () => {
  const h = await outgoing()
  const [start] = h.sent
  assert.equal(start.method, 'POST')
  assert.equal(start.url, SVC)
  assert.equal(start.name, 'startCall')
  assert.equal(start.callId, h.session.callId)
  assert.equal(start.body.callInvitation.mediaContent.blob, 'v=0 angebot')
  assert.deepEqual(start.body.participants.to, [{ id: PEER }])
  assert.ok(start.body.callInvitation.links.acceptance.startsWith(`${SURL}callAgent/${h.session.sessionId}/`))
  assert.equal(h.session.phase, 'starting')
  assert.deepEqual(h.session.convLinks, CONV_LINKS)
  assert.equal(h.events.filter((e) => e.type === 'conversation').length, 1)
  assert.ok(h.active(CALL_TIMEOUTS.outgoingSetup))
})

test('Ausgehend: progress klingelt, vorläufige Antwort, callAcceptance verbindet mit Bestätigung in der Antwort', async () => {
  const h = await outgoing()
  assert.deepEqual(h.session.handle(cb('/call/progress/'), { callProgress: { status: 'ringing' } }, 'msg-1'), { status: 200 })
  await settle()
  assert.equal(h.session.phase, 'ringing')
  h.session.handle(cb('/call/mediaAnswer/'), { mediaAnswer: { mediaContent: { blob: 'v=0 vorläufig' } } }, 'msg-2')
  await settle()
  assert.deepEqual(h.applied, [{ sdp: 'v=0 vorläufig', provisional: true }])

  const reply = h.session.handle(cb('/call/acceptance/'), { callAcceptance: { mediaContent: { blob: 'v=0 antwort' }, links: CALL_LINKS, callKeepAliveInterval: 60 } }, 'msg-3')
  assert.equal(reply.status, 200)
  const ack = JSON.parse(reply.body ?? '{}')
  assert.match(ack.callAcceptanceAcknowledgement.links.mediaRenegotiation, new RegExp(`^${SURL}callAgent/${h.session.sessionId}/[0-9a-f]{8}/call/mediaRenegotiation/$`))
  await settle()
  assert.equal(h.session.phase, 'connected')
  assert.deepEqual(h.applied.at(-1), { sdp: 'v=0 antwort', provisional: false })
  assert.equal(h.session.callLinks.callLeg, CALL_LINKS.callLeg)
  assert.equal(h.active(CALL_TIMEOUTS.outgoingSetup), false)
  assert.deepEqual(h.phases(), ['starting', 'ringing', 'connected'])
})

test('Vorläufige Antwort nach der endgültigen wird nicht mehr angewendet', async () => {
  const h = await connectedOutgoing()
  h.session.handle(cb('/call/mediaAnswer/'), { mediaAnswer: { mediaContent: { blob: 'v=0 spät' } } }, 'msg-late')
  await settle()
  assert.deepEqual(
    h.applied.map((a) => a.sdp),
    ['v=0 antwort']
  )
})

test('Wartebereich: callAcceptance vom Controller lobby', async () => {
  const h = await outgoing()
  h.session.handle(cb('/call/acceptance/'), { callAcceptance: { controllerName: 'lobby', links: CALL_LINKS } }, 'msg-lobby')
  await settle()
  assert.equal(h.session.phase, 'lobby')
  assert.equal(h.session.connected, true)
})

test('Gleicher Rückruf zweimal (Message-ID): nur einmal bearbeitet', async () => {
  const h = await connectedOutgoing()
  const roster = { participants: { [PEER]: {} } }
  h.session.handle(cb('/conversation/rosterUpdate/'), roster, 'msg-r1')
  h.session.handle(cb('/conversation/rosterUpdate/'), roster, 'msg-r1')
  h.session.handle(cb('/conversation/rosterUpdate/'), roster, 'msg-r2')
  await settle()
  assert.equal(h.events.filter((e) => e.type === 'roster').length, 2)
})

test('conversationUpdate: ältere Folgenummern werden übergangen, neuere übernehmen Adressen', async () => {
  const h = await outgoing()
  h.session.handle(cb('/conversation/conversationUpdate/'), { sequenceNumber: 5, links: { mute: `${API}/mute` } }, 'u5')
  h.session.handle(cb('/conversation/conversationUpdate/'), { sequenceNumber: 3, links: { mute: `${API}/mute-alt` } }, 'u3')
  await settle()
  assert.equal(h.session.convLinks.mute, `${API}/mute`)
  // Antwort auf start und u5
  assert.equal(h.events.filter((e) => e.type === 'conversation').length, 2)
})

test('Keepalive des Anrufs alle 0,9 × callKeepAliveInterval an callLeg, nach 404 aus, der Anruf läuft weiter', async () => {
  const h = await connectedOutgoing(60)
  h.fire(54_000)
  await settle()
  const ka = h.named('keepAlive')
  assert.equal(ka.length, 1)
  assert.equal(ka[0].url, CALL_LINKS.callLeg)
  assert.deepEqual(ka[0].body, { callParticipantUpdate: {} })
  assert.equal(h.session.phase, 'connected')
  assert.ok(h.active(54_000), 'neu geplant')
  h.opts.reply = (s) => (s.name === 'keepAlive' ? { status: 404 } : { status: 200 })
  h.fire(54_000)
  await settle()
  // Wie Teams: nur der Keepalive hört auf
  assert.equal(h.ended(), undefined)
  assert.equal(h.session.phase, 'connected')
  assert.equal(h.active(54_000), false)
  assert.equal(h.named('keepAlive').length, 2)
})

test('Bestätigung einer Antwort mit neuer callLeg-Adresse: Keepalive geht an die neue (Besprechung nach dem Wartebereich)', async () => {
  const h = await connectedOutgoing(60)
  const leg = `${API}/leg-besprechung`
  h.session.handle(cb('/call/mediaAcknowledgement/'), { mediaAcknowledgement: { links: { callLeg: leg, mediaRenegotiation: `${API}/reneg-neu` } } }, 'mack')
  await settle()
  assert.equal(h.session.callLinks.callLeg, leg)
  assert.equal(h.session.callLinks.mediaRenegotiation, `${API}/reneg-neu`)
  // Leere Bestätigung ohne Körper: nichts ändern, kein Fehler
  h.session.handle(cb('/call/mediaAcknowledgement/'), undefined, 'mack-leer')
  await settle()
  assert.equal(h.session.callLinks.callLeg, leg)
  assert.ok(!h.logs.some((l) => l.includes('Rückruf gescheitert')))
  h.fire(54_000)
  await settle()
  assert.equal(h.named('keepAlive')[0]?.url, leg)
})

test('Neue callLeg-Adresse startet einen gestoppten Keepalive wieder', async () => {
  const h = await connectedOutgoing(60)
  h.opts.reply = (s) => (s.name === 'keepAlive' ? { status: 404 } : { status: 200 })
  h.fire(54_000)
  await settle()
  assert.equal(h.active(54_000), false)
  h.opts.reply = () => ({ status: 200 })
  h.session.handle(cb('/call/mediaAcknowledgement/'), { links: { callLeg: `${API}/leg-neu` } }, 'mack2')
  await settle()
  assert.ok(h.active(54_000))
  h.fire(54_000)
  await settle()
  assert.equal(h.named('keepAlive').at(-1)?.url, `${API}/leg-neu`)
  assert.equal(h.ended(), undefined)
})

test('Auflegen im Gespräch: leave mit Code 0', async () => {
  const h = await connectedOutgoing()
  await h.session.hangup()
  const [leave] = h.named('leave')
  assert.equal(leave.url, CONV_LINKS.leave)
  assert.equal(leave.body.callTransactionEnd.code, 0)
  assert.equal(h.ended()?.reason, 'local')
  assert.equal(h.session.ended, true)
})

test('Auflegen beim Klingeln: leave mit Code 487', async () => {
  const h = await outgoing()
  h.session.handle(cb('/call/progress/'), { callProgress: {} }, 'p1')
  await settle()
  await h.session.hangup()
  const [leave] = h.named('leave')
  assert.equal(leave.body.callTransactionEnd.code, 487)
  assert.equal(h.ended()?.reason, 'local')
  assert.equal(h.ended()?.end.code, 487)
})

test('Auflegen während der Startanfrage: sofort beendet, dann leave 487 an links.leave aus der Antwort', async () => {
  let release!: (r: HttpReply) => void
  const h = harness('outgoing', { reply: (s) => (s.name === 'startCall' ? new Promise<HttpReply>((r) => (release = r)) : { status: 200 }) })
  const started = h.session.start({ offer: 'v=0 angebot', modalities: ['Audio'], to: [{ id: PEER }] })
  await new Promise((r) => setImmediate(r))
  await h.session.hangup()
  assert.equal(h.ended()?.reason, 'local')
  assert.equal(h.sent.length, 1)
  release(START_REPLY)
  await started
  const cancel = h.named('cancel')
  assert.equal(cancel.length, 1)
  assert.equal(cancel[0].url, CONV_LINKS.leave)
  assert.equal(cancel[0].body.callTransactionEnd.code, 487)
  assert.equal(h.events.filter((e) => e.type === 'ended').length, 1)
})

test('Rückrufe vor der Antwort auf start: Annahme verbindet, Adressen der Antwort kommen dazu', async () => {
  let release!: (r: HttpReply) => void
  const h = harness('outgoing', { reply: (s) => (s.name === 'startCall' ? new Promise<HttpReply>((r) => (release = r)) : { status: 200 }) })
  const started = h.session.start({ offer: 'v=0', modalities: ['Audio'], to: [{ id: PEER }] })
  await new Promise((r) => setImmediate(r))
  h.session.handle(cb('/call/progress/'), { callProgress: {} }, 'p')
  h.session.handle(cb('/call/acceptance/'), { callAcceptance: { mediaContent: { blob: 'v=0 antwort' }, links: CALL_LINKS } }, 'acc')
  await settle()
  assert.equal(h.session.phase, 'connected')
  release(START_REPLY)
  await started
  assert.equal(h.session.phase, 'connected')
  assert.equal(h.session.convLinks.leave, CONV_LINKS.leave)
  await h.session.hangup()
  assert.equal(h.named('leave')[0]?.body.callTransactionEnd.code, 0)
  assert.equal(h.named('cancel').length, 0)
})

test('Auflegen während der Startanfrage, die dann scheitert: kein leave', async () => {
  let release!: (r: HttpReply) => void
  const h = harness('outgoing', { reply: (s) => (s.name === 'startCall' ? new Promise<HttpReply>((r) => (release = r)) : { status: 200 }) })
  const started = h.session.start({ offer: 'v=0', modalities: ['Audio'], to: [{ id: PEER }] })
  await new Promise((r) => setImmediate(r))
  await h.session.hangup()
  release({ status: 500, json: { links: CONV_LINKS } })
  await started
  assert.equal(h.sent.length, 1)
})

test('Startanfrage abgelehnt: Ende failed mit Code aus dem Körper oder dem Status', async () => {
  const h = harness('outgoing', { reply: () => ({ status: 403, json: { callEnd: { code: 0 } } }) })
  await assert.rejects(h.session.start({ offer: 'v=0', modalities: ['Audio'], to: [{ id: PEER }] }), /start-403/)
  assert.equal(h.ended()?.reason, 'failed')
  assert.equal(h.ended()?.end.code, 403)
  const h2 = harness('outgoing', { reply: () => ({ status: 480, json: { code: 480, subCode: 10037 } }) })
  await assert.rejects(h2.session.start({ offer: 'v=0', modalities: ['Audio'], to: [{ id: PEER }] }))
  assert.equal(h2.ended()?.end.subCode, 10037)
})

// Engine.http liefert Status 0 für fremde Hosts und nach vier gescheiterten Versuchen
test('Startanfrage nicht erreichbar, mit Status 0 oder ohne Trouter-Adresse: Ende failed und Fehler weitergereicht', async () => {
  const cases: [Parameters<typeof harness>[1], RegExp][] = [
    [
      {
        reply: () => {
          throw new Error('netz-weg')
        }
      },
      /netz-weg/
    ],
    [{ reply: () => ({ status: 0 }) }, /start-0/],
    [{ surl: null }, /trouter-down/]
  ]
  for (const [o, error] of cases) {
    const h = harness('outgoing', o)
    await assert.rejects(h.session.start({ offer: 'v=0', modalities: ['Audio'], to: [{ id: PEER }] }), error)
    assert.equal(h.ended()?.reason, 'failed')
  }
})

test('Gegenseite lehnt ab, ist besetzt, nicht erreichbar oder nimmt nicht ab', async () => {
  const cases: [number, string][] = [
    [603, 'declined'],
    [486, 'busy'],
    [480, 'unavailable'],
    [487, 'no-answer'],
    [408, 'no-answer'],
    [500, 'remote']
  ]
  for (const [code, reason] of cases) {
    const h = await outgoing()
    h.session.handle(cb('/call/progress/'), { callProgress: {} }, 'p')
    h.session.handle(cb('/call/end/'), { callEnd: { code } }, 'e')
    await settle()
    assert.equal(h.ended()?.reason, reason, `Code ${code}`)
  }
})

test('Ende durch die Gegenseite im Gespräch: remote, danach keine Bearbeitung mehr', async () => {
  const h = await connectedOutgoing()
  h.session.handle(cb('/call/end/'), { callEnd: { code: 0, phrase: 'bye' } }, 'end')
  await settle()
  assert.equal(h.ended()?.reason, 'remote')
  // Nach dem Ende: callAcceptance mit 410, Rest still übergangen
  assert.equal(h.session.handle(cb('/call/acceptance/'), { callAcceptance: {} }, 'acc2').status, 410)
  assert.deepEqual(h.session.handle(cb('/conversation/rosterUpdate/'), { participants: {} }, 'r9'), { status: 200 })
  await settle()
  assert.equal(h.events.filter((e) => e.type === 'roster').length, 0)
  assert.equal(h.events.filter((e) => e.type === 'ended').length, 1)
})

test('Endgültige Antwort lässt sich nicht anwenden: auflegen', async () => {
  const h = await outgoing({
    applyAnswer: async (_sdp, provisional) => {
      if (!provisional) throw new Error('sdp kaputt')
    }
  })
  h.session.handle(cb('/call/acceptance/'), { callAcceptance: { mediaContent: { blob: 'v=0 kaputt' }, links: CALL_LINKS } }, 'acc')
  await settle()
  assert.equal(h.session.ended, true)
  assert.equal(h.named('leave').length, 1)
})

// Ausgehender Anruf, den nach 90 s niemand annimmt
test('Aufbau-Zeitgeber ausgehend: legt mit 487 auf, Grund timeout', async () => {
  const h = await outgoing()
  h.fire(CALL_TIMEOUTS.outgoingSetup)
  await settle()
  assert.equal(h.named('leave')[0]?.body.callTransactionEnd.code, 487)
  assert.equal(h.ended()?.reason, 'timeout')
})

test('Stummschaltung: beim Start im Körper, Änderungen an updateEndpointState mit steigender Nummer', async () => {
  const h = harness('outgoing', { reply: startReply })
  await h.session.start({ offer: 'v=0', modalities: ['Audio'], muted: true, to: [{ id: PEER }] })
  assert.deepEqual(h.sent[0].body.endpointState, { endpointStateSequenceNumber: 0, state: { isMuted: true } })
  h.session.setMuted(false)
  h.session.setMuted(true)
  const states = h.named('updateEndpointState')
  assert.ok(states.length >= 2)
  const last = states.at(-1)!
  assert.equal(last.url, CONV_LINKS.updateEndpointState)
  assert.equal(last.body.endpointState.state.isMuted, true)
  const seqs = states.map((s) => s.body.endpointState.endpointStateSequenceNumber)
  assert.deepEqual(
    seqs,
    seqs.map((_, i) => i + 1)
  )
})

test('Stummschalten vor der Antwort auf start wird nachgereicht', async () => {
  let release!: (r: HttpReply) => void
  const h = harness('outgoing', { reply: (s) => (s.name === 'startCall' ? new Promise<HttpReply>((r) => (release = r)) : { status: 200 }) })
  const started = h.session.start({ offer: 'v=0', modalities: ['Audio'], to: [{ id: PEER }] })
  h.session.setMuted(true)
  await new Promise((r) => setImmediate(r))
  assert.equal(h.named('updateEndpointState').length, 0)
  release(START_REPLY)
  await started
  assert.equal(h.named('updateEndpointState')[0]?.body.endpointState.state.isMuted, true)
})

test('Keepalive der Unterhaltung: nennt die Rückrufe erneut an notificationLinks, nach 410 aus, der Anruf läuft weiter', async () => {
  const h = await outgoing()
  // random 0 → 2 700 s × 0,9
  const every = Math.floor(CALL_TIMEOUTS.conversationKeepAlive * 0.9)
  h.fire(every)
  await settle()
  const [ka] = h.named('updateConversationLinks')
  assert.equal(ka.url, CONV_LINKS.notificationLinks)
  assert.ok(ka.body.links.conversationUpdate.startsWith(`${SURL}callAgent/${h.session.sessionId}/`))
  assert.ok(h.active(every), 'neu geplant')
  h.opts.reply = () => ({ status: 410 })
  h.fire(every)
  await settle()
  assert.equal(h.ended(), undefined)
  assert.equal(h.session.convLinks.notificationLinks, undefined)
  assert.equal(h.active(every), false)
})

// ---------- Neuverhandlung ----------

test('Eigenes neues Angebot: Antwort kommt als mediaAnswer, Bestätigung an mediaAcknowledgement', async () => {
  const h = await connectedOutgoing()
  const p = h.session.renegotiate('v=0 mit kamera', ['Audio', 'Video'])
  await new Promise((r) => setImmediate(r))
  const [reneg] = h.named('renegotiate')
  assert.equal(reneg.url, CALL_LINKS.mediaRenegotiation)
  assert.equal(reneg.body.mediaNegotiation.mediaContent.blob, 'v=0 mit kamera')
  await assert.rejects(h.session.renegotiate('v=0 noch eins', ['Audio']), /renegotiation-busy/)
  h.session.handle(cb('/call/mediaAnswer/'), { mediaAnswer: { mediaContent: { blob: 'v=0 antwort kamera' }, links: { mediaAcknowledgement: `${API}/ack` } } }, 'ma')
  assert.equal(await p, 'v=0 antwort kamera')
  await settle()
  assert.equal(h.named('mediaAcknowledgement')[0]?.url, `${API}/ack`)
  assert.equal(h.active(CALL_TIMEOUTS.mediaAnswer), false)
})

test('Eigenes neues Angebot: Zeitüberschreitung, Ablehnung und HTTP-Fehler', async () => {
  const h = await connectedOutgoing()
  const p1 = h.session.renegotiate('v=0 a', ['Audio'])
  await new Promise((r) => setImmediate(r))
  h.fire(CALL_TIMEOUTS.mediaAnswer)
  await assert.rejects(p1, /renegotiation-timeout/)
  const p2 = h.session.renegotiate('v=0 b', ['Audio'])
  h.session.handle(cb('/call/rejection/'), { mediaNegotiationFailure: { code: 488 } }, 'rej')
  await assert.rejects(p2, /renegotiation-rejected-488/)
  h.opts.reply = () => ({ status: 500 })
  await assert.rejects(h.session.renegotiate('v=0 c', ['Audio']), /renegotiation-http-500/)
  await assert.rejects(harness('outgoing').session.renegotiate('v=0', ['Audio']), /no-link:mediaRenegotiation/)
})

// Wechsel zum Gruppenanruf: Der Dienst schickt ein ganz neues Angebot, das eine neue Verbindung braucht
test('Neues Angebot der Gegenseite: Antwort an links.mediaAnswer, beim Wechsel zum Gruppenanruf auf neuer Verbindung', async () => {
  const h = await connectedOutgoing()
  const links = { mediaAnswer: `${API}/answer`, rejection: `${API}/reject` }
  h.session.handle(cb('/call/mediaRenegotiation/'), { mediaNegotiation: { mediaContent: { blob: 'v=0 kamera' }, links } }, 'mn-1')
  await settle()
  const [ans] = h.named('renegotiationAnswer')
  assert.equal(ans.url, `${API}/answer`)
  assert.equal(ans.body.mediaAnswer.mediaContent.blob, 'v=0 eigene-antwort')
  h.session.handle(cb('/call/mediaRenegotiation/'), { mediaNegotiation: { mediaContent: { blob: 'v=0 gruppe', newOffer: true, isTwoPartyToMultiPartyEscalation: true }, links } }, 'mn-2')
  await settle()
  assert.deepEqual(h.offers, ['v=0 kamera', 'v=0 gruppe'])
  assert.deepEqual(h.fresh, [
    { fresh: false, escalation: false },
    { fresh: true, escalation: true }
  ])
  assert.equal(h.named('renegotiationAnswer').length, 2)
  assert.ok(h.logs.includes('Anruf: neues Angebot (Wechsel zum Gruppenanruf), neue Verbindung'))
})

test('Umzug auf den Medienserver: Code 0 heißt geklappt, alles andere gescheitert', async () => {
  const h = await connectedOutgoing()
  h.session.handle(cb('/call/retargetCompletion/'), { retargetCompleted: { code: 0 } }, 'rt-1')
  h.session.handle(cb('/call/retargetCompletion/'), { retargetCompleted: { code: 480, subCode: 10 } }, 'rt-2')
  h.session.handle(cb('/call/retargetCompletion/'), { retargetCompleted: {} }, 'rt-3')
  await settle()
  assert.deepEqual(
    h.events.filter((e) => e.type === 'retarget'),
    [
      { type: 'retarget', ok: true },
      { type: 'retarget', ok: false },
      { type: 'retarget', ok: false }
    ]
  )
  assert.ok(h.logs.includes('Anruf: Umleitung auf den Medienserver abgeschlossen'))
  assert.ok(h.logs.includes('Anruf: Umleitung auf den Medienserver gescheitert (Code 480)'))
  assert.ok(h.logs.includes('Anruf: Umleitung auf den Medienserver gescheitert (Code ?)'))
})

test('Neues Angebot der Gegenseite ohne Antwort der Medien: Ablehnung 488', async () => {
  const h = harness('outgoing', { reply: startReply, answerOffer: async () => null })
  await h.session.start({ offer: 'v=0', modalities: ['Audio'], to: [{ id: PEER }] })
  h.session.handle(cb('/call/acceptance/'), { callAcceptance: { links: CALL_LINKS } }, 'acc')
  h.session.handle(cb('/call/mediaRenegotiation/'), { mediaNegotiation: { mediaContent: { blob: 'v=0 x' }, links: { mediaAnswer: `${API}/answer`, rejection: `${API}/reject` } } }, 'mn')
  await settle()
  const [rej] = h.named('rejectRenegotiation')
  assert.equal(rej.url, `${API}/reject`)
  assert.equal(rej.body.mediaNegotiationFailure.code, 488)
})

test('Gleichzeitige Angebote: das der Gegenseite wird mit 491 abgelehnt', async () => {
  const h = await connectedOutgoing()
  const own = h.session.renegotiate('v=0 eigenes', ['Audio', 'Video'])
  h.session.handle(cb('/call/mediaRenegotiation/'), { mediaNegotiation: { mediaContent: { blob: 'v=0 fremd' }, links: { mediaAnswer: `${API}/answer`, rejection: `${API}/reject` } } }, 'mn')
  await settle()
  assert.equal(h.named('rejectRenegotiation')[0]?.body.mediaNegotiationFailure.code, 491)
  assert.deepEqual(h.offers, [])
  await h.session.hangup()
  await assert.rejects(own, /renegotiation-ended/)
})

// ---------- eingehend ----------

const INVITE: IncomingInvite = {
  callId: 'call-incoming-1',
  callerId: PEER,
  callerName: 'Max Muster',
  ownParticipantId: 'leg-0001',
  attachUrl: `${API}/attach`,
  conversationController: `${API}/controller`,
  multiParty: false,
  offer: 'v=0 angebot-push',
  video: false,
  meeting: false,
  ringFor: 30_000
}

const ATTACH_REPLY = {
  status: 200,
  json: {
    callInvitation: { links: { progress: `${API}/progress`, mediaAnswer: `${API}/mediaAnswer`, acceptance: `${API}/acceptance`, callLeg: `${API}/callLeg`, fremd: `${API}/x` } },
    additionalActionResponses: [{ output: { conversationController: `${API}/controller`, sequenceNumber: 2, links: CONV_LINKS } }]
  }
}

function incomingReply(extra: Record<string, HttpReply> = {}): Responder {
  return (s) => extra[s.name] ?? (s.name === 'attach' ? ATTACH_REPLY : { status: 200 })
}

async function ringing(invite: IncomingInvite = INVITE, reply: Responder = incomingReply()) {
  const h = harness('incoming', { reply })
  h.session.setInvite(invite)
  const offer = await h.session.attach()
  await settle()
  return { ...h, offer }
}

test('Eingehend: attach mit Angebot aus dem Push, Adressen übernehmen, progress melden', async () => {
  const h = await ringing()
  assert.equal(h.session.phase, 'incoming')
  assert.equal(h.session.callId, 'call-incoming-1')
  assert.equal(h.offer, 'v=0 angebot-push')
  const [attach] = h.named('attach')
  assert.equal(attach.url, `${API}/attach`)
  assert.equal(attach.callId, 'call-incoming-1')
  assert.equal(attach.body.attach.requireMediaContent, false)
  assert.equal(attach.body.additionalActions[0].url, `${API}/controller`)
  assert.equal(h.session.callLinks.acceptance, `${API}/acceptance`)
  assert.equal(h.session.callLinks.fremd, undefined)
  assert.equal(h.session.convLinks.leave, CONV_LINKS.leave)
  const [progress] = h.named('progress')
  assert.equal(progress.url, `${API}/progress`)
  assert.equal(progress.body.callProgress.status, 'ringing')
})

test('Eingehend ohne Angebot im Push: attach fordert es an und liefert es aus der Antwort', async () => {
  const reply = incomingReply({ attach: { status: 200, json: { callInvitation: { links: ATTACH_REPLY.json.callInvitation.links, mediaContent: { blob: 'v=0 angebot-attach' } } } } })
  const h = await ringing({ ...INVITE, offer: undefined }, reply)
  assert.equal(h.named('attach')[0].body.attach.requireMediaContent, true)
  assert.equal(h.offer, 'v=0 angebot-attach')
})

test('attach abgelehnt: Ende failed', async () => {
  const h = harness('incoming', { reply: () => ({ status: 410 }) })
  h.session.setInvite(INVITE)
  await assert.rejects(h.session.attach(), /attach-410/)
  assert.equal(h.ended()?.reason, 'failed')
})

test('Annehmen: Antwort an links.acceptance, Bestätigung in der Antwort verbindet und startet den Keepalive', async () => {
  const reply = incomingReply({ accept: { status: 200, json: { callAcceptanceAcknowledgement: { links: { callLeg: `${API}/callLeg2`, mediaRenegotiation: `${API}/reneg` }, callKeepAliveInterval: 30 } } } })
  const h = await ringing(INVITE, reply)
  await h.session.accept('v=0 eigene-antwort', ['Audio'])
  const [acc] = h.named('accept')
  assert.equal(acc.url, `${API}/acceptance`)
  assert.equal(acc.body.callAcceptance.mediaContent.blob, 'v=0 eigene-antwort')
  assert.equal(h.session.phase, 'connected')
  assert.equal(h.session.callLinks.callLeg, `${API}/callLeg2`)
  assert.ok(h.active(27_000))
  assert.deepEqual(h.phases(), ['incoming', 'accepting', 'connected'])
})

test('Annehmen: Bestätigung kommt erst als Rückruf', async () => {
  const h = await ringing()
  await h.session.accept('v=0 eigene-antwort', ['Audio'])
  assert.equal(h.session.phase, 'accepting')
  h.session.handle(cb('/call/acceptance/'), { callAcceptanceAcknowledgement: { links: { mediaRenegotiation: `${API}/reneg` } } }, 'ack')
  await settle()
  assert.equal(h.session.phase, 'connected')
  assert.equal(h.session.callLinks.mediaRenegotiation, `${API}/reneg`)
})

test('Annehmen ohne acceptance-Adresse beendet die Sitzung statt in accepting zu hängen', async () => {
  const h = harness('incoming', { reply: () => ({ status: 200, json: { callInvitation: { links: {} } } }) })
  h.session.setInvite(INVITE)
  await h.session.attach()
  await assert.rejects(h.session.accept('v=0', ['Audio']), /no-link:accept/)
  assert.equal(h.session.ended, true)
})

test('Annehmen abgelehnt (schon vorbei): Ende failed', async () => {
  const h = await ringing(INVITE, incomingReply({ accept: { status: 404 } }))
  await assert.rejects(h.session.accept('v=0', ['Audio']), /accept-404/)
  assert.equal(h.ended()?.reason, 'failed')
  await assert.rejects(h.session.accept('v=0', ['Audio']), /not-incoming/)
})

test('Ablehnen: DELETE an callLeg mit Code 603, auch über hangup beim Klingeln', async () => {
  const h = await ringing()
  await h.session.hangup()
  const [rej] = h.named('reject')
  assert.equal(rej.method, 'DELETE')
  assert.equal(rej.url, `${API}/callLeg`)
  assert.equal(rej.body.callEnd.code, 603)
  assert.equal(h.ended()?.reason, 'declined')
  await h.session.decline()
  assert.equal(h.named('reject').length, 1)
})

test('Anrufer legt auf oder anderes Gerät nimmt an', async () => {
  const a = await ringing()
  a.session.handle(cb('/call/end/'), { callEnd: { code: 487 } }, 'e1')
  await settle()
  assert.equal(a.ended()?.reason, 'missed')
  const b = await ringing()
  b.session.handle(cb('/call/end/'), { callEnd: { code: 0, acceptedElsewhereBy: { id: SELF.id } } }, 'e2')
  await settle()
  assert.equal(b.ended()?.reason, 'answered-elsewhere')
  assert.equal(b.ended()?.end.acceptedElsewhere, true)
})

test('Klingeln endet nach der Klingeldauer des Dienstes plus 5 s als verpasst', async () => {
  const h = await ringing()
  h.fire(35_000)
  assert.equal(h.ended()?.reason, 'missed')
  assert.equal(h.ended()?.end.code, 408)
  const long = await ringing({ ...INVITE, ringFor: 600_000 })
  assert.ok(long.active(120_000))
  const none = await ringing({ ...INVITE, ringFor: undefined })
  assert.ok(none.active(CALL_TIMEOUTS.incomingSetup))
})

test('Im Gespräch auflegen (eingehend): leave mit Code 0', async () => {
  const reply = incomingReply({ accept: { status: 200, json: { callAcceptanceAcknowledgement: { links: {} } } } })
  const h = await ringing(INVITE, reply)
  await h.session.accept('v=0', ['Audio'])
  await h.session.hangup()
  const [leave] = h.named('leave')
  assert.equal(leave.url, CONV_LINKS.leave)
  assert.equal(leave.body.callTransactionEnd.code, 0)
})

// ---------- Personen einladen ----------

const ADD_LINKS = { ...CONV_LINKS, addParticipant: `${API}/addParticipant`, addParticipantAndModality: `${API}/addParticipantAndModality` }

function addReply(s: Sent): HttpReply {
  return s.name === 'startCall' || s.name === 'join' ? { ...START_REPLY, json: { ...START_REPLY.json, links: ADD_LINKS } } : { status: 202 }
}

function assertAddLinks(body: any, session: string): void {
  assert.match(body.links.addParticipantSuccess, new RegExp(`^${SURL}callAgent/${session}/[0-9a-f]{8}/conversation/addParticipantSuccess/$`))
  assert.match(body.links.addParticipantFailure, new RegExp(`^${SURL}callAgent/${session}/[0-9a-f]{8}/conversation/addParticipantFailure/$`))
}

test('Einladen im 1:1-Anruf: addParticipant mit Rückruf-Links, ohne Chat', async () => {
  const h = harness('outgoing', { reply: addReply })
  await h.session.start({ offer: 'v=0 angebot', modalities: ['Audio'], to: [{ id: PEER }] })
  assert.equal(h.session.canAddParticipants(), true)
  const res = await h.session.addParticipants([{ id: '28:bot', displayName: 'Bot' }])
  assert.equal(res.status, 202)
  const [add] = h.named('addParticipant')
  assert.equal(add.url, ADD_LINKS.addParticipant)
  assert.deepEqual(add.body.participants.to, [{ id: '28:bot', displayName: 'Bot' }])
  assert.equal(add.body.participants.from.id, SELF.id)
  assert.equal(add.body.groupChat, undefined)
  assertAddLinks(add.body, h.session.sessionId)
})

test('Einladen im Meeting: addParticipantAndModality mit dem Chat', async () => {
  const h = harness('meeting', { reply: addReply })
  const groupChat = { threadId: '19:meeting_test@thread.v2', messageId: '0' }
  await h.session.start({ offer: 'v=0 angebot', modalities: ['Audio'], groupChat, join: true })
  await h.session.addParticipants([{ id: '28:bot' }])
  const [add] = h.named('addParticipantAndModality')
  assert.equal(add.url, ADD_LINKS.addParticipantAndModality)
  assert.deepEqual(add.body.groupChat, groupChat)
  assert.equal(add.body.groupContext, null)
  assert.deepEqual(add.body.participants.to, [{ id: '28:bot' }])
  assertAddLinks(add.body, h.session.sessionId)
})

test('ohne Einladungs-Link kein Einladen', async () => {
  const h = await outgoing()
  assert.equal(h.session.canAddParticipants(), false)
  await assert.rejects(h.session.addParticipants([{ id: '28:bot' }]), /no-link:addParticipant/)
})
