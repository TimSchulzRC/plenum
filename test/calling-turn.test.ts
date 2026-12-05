import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as turn from '../src/main/calling/turn.ts'

// Ausgedachte Zugangsdaten
const USER = 'turn-benutzer-platzhalter'
const PASS = 'turn-kennwort-platzhalter'

test('trap-Antwort: Zugang für den Realm rtcmedia, auch in Anführungszeichen', () => {
  const tok = turn.parseTrap({
    expires: 604_800,
    tokens: [
      { realm: 'other', username: 'falsch', password: 'falsch' },
      { realm: '"rtcmedia"', username: USER, password: PASS }
    ]
  })
  assert.deepEqual(tok, { username: USER, password: PASS, expires: 604_800 })
})

test('trap-Antwort: erster Zugang ohne rtcmedia, einzelnes Objekt, Laufzeit am Zugang', () => {
  assert.equal(turn.parseTrap({ expires: 10, tokens: [{ realm: 'x', username: 'a', password: 'b' }] })?.username, 'a')
  assert.deepEqual(turn.parseTrap({ realm: 'rtcmedia', username: USER, password: PASS, expires: 3_600 }), { username: USER, password: PASS, expires: 3_600 })
  assert.equal(turn.parseTrap({ tokens: [{ realm: 'rtcmedia', username: USER, password: PASS, expires: 120 }] })?.expires, 120)
})

test('trap-Antwort ohne brauchbaren Zugang: null', () => {
  assert.equal(turn.parseTrap(null), null)
  assert.equal(turn.parseTrap('text'), null)
  assert.equal(turn.parseTrap({ tokens: [] }), null)
  assert.equal(turn.parseTrap({ tokens: [{ realm: 'rtcmedia', username: USER }] }), null)
})

test('ICE-Server: UDP 3478, TCP 443 und TLS 443 am Relay von Teams', () => {
  assert.deepEqual(turn.iceServers({ username: USER, password: PASS, expires: 1 }), [
    {
      urls: [
        'turn:default.relay.teams.microsoft.com:3478?transport=udp',
        'turn:default.relay.teams.microsoft.com:443?transport=tcp',
        'turns:default.relay.teams.microsoft.com:443?transport=tcp'
      ],
      username: USER,
      credential: PASS
    }
  ])
  assert.deepEqual(turn.iceServers(null), [])
})

// Wie die Web-App: nach max(Laufzeit − 9720 min, 4 % der Laufzeit) neu holen, mindestens nach 1 min
test('Neu holen nach max(Laufzeit − 9720 min, 4 %), mindestens 1 min, ohne Laufzeit 30 min', () => {
  assert.equal(turn.refreshAfter(604_800), 24_192_000)
  assert.equal(turn.refreshAfter(1_209_600), (1_209_600 - 583_200) * 1000)
  assert.equal(turn.refreshAfter(600), 60_000)
  assert.equal(turn.refreshAfter(0), 30 * 60_000)
})

function credentials(replies: (() => Promise<{ status: number; json?: unknown }>)[]) {
  const logs: string[] = []
  const clock = { now: 1_800_000_000_000 }
  let calls = 0
  const creds = new turn.TurnCredentials(
    () => {
      const r = replies[Math.min(calls, replies.length - 1)]
      calls++
      return r()
    },
    (l) => logs.push(l),
    () => clock.now
  )
  return { creds, logs, clock, calls: () => calls }
}

const ok = (username = USER, expires = 604_800) => async () => ({ status: 200, json: { expires, tokens: [{ realm: 'rtcmedia', username, password: PASS }] } })

test('Zugang wird erst bei Bedarf geholt, gleichzeitige Anfragen teilen sich einen Abruf', async () => {
  const c = credentials([ok()])
  assert.equal(c.calls(), 0)
  const [a, b] = await Promise.all([c.creds.get(), c.creds.get()])
  assert.equal(c.calls(), 1)
  assert.deepEqual(a, b)
  assert.equal(a[0].username, USER)
})

test('Zugang bleibt bis kurz vor Ablauf im Speicher, danach neu geholt', async () => {
  const c = credentials([ok('erster'), ok('zweiter')])
  assert.equal((await c.creds.get())[0].username, 'erster')
  c.clock.now += 24_192_000 - 1
  assert.equal((await c.creds.get())[0].username, 'erster')
  assert.equal(c.calls(), 1)
  c.clock.now += 1
  assert.equal((await c.creds.get())[0].username, 'zweiter')
  assert.equal(c.calls(), 2)
})

test('trap scheitert: alter Zugang bleibt, ohne alten keine Server; nichts Geheimes im Log', async () => {
  const fail = async () => ({ status: 503 })
  const down = async () => {
    throw new Error('getaddrinfo ENOTFOUND')
  }
  const first = credentials([fail])
  assert.deepEqual(await first.creds.get(), [])
  assert.ok(first.logs.some((l) => l.includes('HTTP 503')))

  const c = credentials([ok(), fail, down])
  await c.creds.get()
  c.clock.now += 30 * 24 * 3600_000
  assert.equal((await c.creds.get())[0].username, USER)
  assert.equal((await c.creds.get())[0].username, USER)
  assert.equal(c.calls(), 3)
  assert.ok(c.logs.some((l) => l.includes('nicht erreichbar')))
  assert.ok(c.logs.every((l) => !l.includes(PASS) && !l.includes(USER)))
})

test('trap-Antwort ohne Zugang: keine Server', async () => {
  const c = credentials([async () => ({ status: 200, json: { tokens: [] } })])
  assert.deepEqual(await c.creds.get(), [])
  assert.ok(c.logs.some((l) => l.includes('ohne Zugang')))
})
