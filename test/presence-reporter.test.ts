import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ACTIVITY_PATH,
  ENDPOINT_EVERY,
  endpointBody,
  endpointIdFor,
  ENDPOINTS_PATH,
  INACTIVE_AFTER,
  isActive,
  PresenceReporter,
  REPORT_EVERY,
  SUMMARY_EVERY
} from '../src/main/presence-reporter.ts'

const T0 = 1_800_000_000_000

interface Call {
  method: string
  path: string
  body: any
}

function setup(respond: (c: Call) => number = () => 200) {
  let now = T0
  const calls: Call[] = []
  const lines: string[] = []
  const r = new PresenceReporter({
    endpointId: 'ep-1',
    request: async (method, path, body) => {
      const c = { method, path, body }
      calls.push(c)
      return respond(c)
    },
    log: (l) => lines.push(l),
    now: () => now
  })
  return { r, calls, lines, tick: (ms: number) => (now += ms) }
}

test('Endpunkt-ID: je Konto gleich, als UUID', () => {
  assert.equal(endpointIdFor('a'), endpointIdFor('a'))
  assert.notEqual(endpointIdFor('a'), endpointIdFor('b'))
  assert.match(endpointIdFor('a'), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test('Aktiv bis INACTIVE_AFTER ohne Eingabe, gesperrt nie', () => {
  assert.equal(isActive(0), true)
  assert.equal(isActive(INACTIVE_AFTER - 1), true)
  assert.equal(isActive(INACTIVE_AFTER), false)
  assert.equal(isActive(0, true), false)
})

test('Erster Takt: Endpunkt anlegen, dann aktiv melden', async () => {
  const { r, calls, lines } = setup()
  await r.update(true)
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path}`),
    [`PUT ${ENDPOINTS_PATH}`, `POST ${ACTIVITY_PATH}`]
  )
  assert.deepEqual(calls[0].body, endpointBody('ep-1'))
  assert.equal(calls[0].body.activityReporting, 'Transport')
  assert.deepEqual(calls[1].body, { endpointId: 'ep-1', isActive: true })
  assert.equal(r.debug().registered, true)
  assert.equal(r.debug().accepted, 1)
  assert.match(lines[0], /aktiv, HTTP 200/)
})

test('Takt: alle REPORT_EVERY, beim Wechsel sofort, Endpunkt nach ENDPOINT_EVERY neu', async () => {
  const { r, calls, tick } = setup()
  await r.update(true)
  calls.length = 0
  tick(30_000)
  await r.update(true)
  assert.equal(calls.length, 0)
  tick(REPORT_EVERY)
  await r.update(true)
  assert.deepEqual(calls.map((c) => c.path), [ACTIVITY_PATH])
  // Wechsel auf inaktiv: sofort, ohne auf den Takt zu warten
  tick(30_000)
  await r.update(false)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].body.isActive, false)
  // Zurück auf aktiv: sofort
  tick(1000)
  await r.update(true)
  assert.equal(calls[2].body.isActive, true)
  calls.length = 0
  tick(ENDPOINT_EVERY)
  await r.update(true)
  assert.deepEqual(calls.map((c) => c.path), [ENDPOINTS_PATH, ACTIVITY_PATH])
})

test('404 auf die Meldung: Endpunkt beim nächsten Takt neu anlegen', async () => {
  let gone = false
  const { r, calls, tick } = setup((c) => (gone && c.path === ACTIVITY_PATH ? 404 : 200))
  await r.update(true)
  gone = true
  tick(REPORT_EVERY)
  await r.update(true)
  assert.equal(r.debug().registered, false)
  gone = false
  calls.length = 0
  tick(30_000)
  await r.update(true)
  assert.deepEqual(calls.map((c) => c.path), [ENDPOINTS_PATH, ACTIVITY_PATH])
})

test('Abgelehnt: einmal ins Log, warten, dann neu versuchen', async () => {
  let status = 401
  const { r, calls, lines, tick } = setup(() => status)
  await r.update(true)
  assert.equal(calls.length, 1)
  assert.equal(lines.filter((l) => l.includes('abgelehnt')).length, 1)
  tick(30_000)
  await r.update(true)
  assert.equal(calls.length, 1)
  tick(30_000)
  await r.update(true)
  assert.equal(calls.length, 2)
  assert.equal(lines.filter((l) => l.includes('abgelehnt')).length, 1)
  status = 200
  tick(60_000)
  await r.update(true)
  assert.equal(r.debug().accepted, 1)
  assert.deepEqual(r.debug().statuses, { 200: 2, 401: 2 })
})

test('Ohne Präsenz-Token: nichts zählen, beim nächsten Takt wieder versuchen', async () => {
  let ready = false
  const { r, calls, tick } = setup(() => (ready ? 200 : -1))
  await r.update(true)
  assert.equal(r.debug().endpoints, 0)
  ready = true
  tick(30_000)
  await r.update(true)
  assert.equal(r.debug().accepted, 1)
  assert.equal(calls.length, 3)
})

test('Beenden: nach aktiv einmal inaktiv melden, danach nichts mehr', async () => {
  const { r, calls } = setup()
  await r.update(true)
  calls.length = 0
  await r.stop()
  assert.deepEqual(calls, [{ method: 'POST', path: ACTIVITY_PATH, body: { endpointId: 'ep-1', isActive: false } }])
  assert.equal(r.isRunning, false)
  await r.stop()
  assert.equal(calls.length, 1)
  // Schon inaktiv gemeldet: keine weitere Abmeldung
  const s = setup()
  await s.r.update(false)
  s.calls.length = 0
  await s.r.stop()
  assert.equal(s.calls.length, 0)
})

test('Nach dem Beenden startet ein neuer Takt mit frischem Endpunkt', async () => {
  const { r, calls } = setup()
  await r.update(true)
  await r.stop()
  calls.length = 0
  await r.update(true)
  assert.deepEqual(calls.map((c) => c.path), [ENDPOINTS_PATH, ACTIVITY_PATH])
})

test('Zusammenfassung alle 10 min, nur Zahlen', async () => {
  const { r, lines, tick } = setup()
  await r.update(true)
  for (let t = 0; t < SUMMARY_EVERY; t += REPORT_EVERY) {
    tick(REPORT_EVERY)
    await r.update(true)
  }
  const line = lines.find((l) => l.startsWith('Präsenz 10 min'))
  assert.ok(line, lines.join('\n'))
  assert.match(line, /Meldungen \d+ \(aktiv \d+, inaktiv 0\), angenommen \d+, Endpunkt 1\/1, HTTP 200 ×\d+/)
})
