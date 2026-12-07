import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isActive, PresenceReporter, REPORT_EVERY } from '../src/main/presence-reporter.ts'

const EPID = '00000000-0000-4000-8000-0000000000c1'

function harness(statuses: Partial<Record<'PUT' | 'POST' | 'DELETE', number[]>> = {}) {
  const calls: { method: string; path: string; body?: any }[] = []
  const logs: string[] = []
  const clock = { now: 1_000_000 }
  const reporter = new PresenceReporter(
    EPID,
    async (method, path, body) => {
      calls.push({ method, path, body })
      return statuses[method]?.shift() ?? 200
    },
    (l) => logs.push(l),
    () => clock.now
  )
  return { reporter, calls, logs, clock }
}

test('Aktiv heißt: Eingabe in den letzten 5 min und Bildschirm nicht gesperrt', () => {
  assert.equal(isActive(0, false), true)
  assert.equal(isActive(299, false), true)
  assert.equal(isActive(300, false), false)
  assert.equal(isActive(0, true), false)
})

test('Erst Endpunkt anlegen, dann Aktivität melden; wieder nur beim Wechsel oder nach 120 s', async () => {
  const h = harness()
  await h.reporter.update(true)
  assert.deepEqual(h.calls, [
    { method: 'PUT', path: '/v1/me/endpoints/', body: { id: EPID, availability: 'Available', activity: 'Available', activityReporting: 'Direct', deviceType: 'Web' } },
    { method: 'POST', path: '/v1/me/reportmyactivity/', body: { endpointId: EPID, isActive: true } }
  ])
  assert.deepEqual(h.logs, ['Präsenz: Endpunkt angenommen (HTTP 200)'])
  h.clock.now += 30_000
  await h.reporter.update(true)
  assert.equal(h.calls.length, 2)
  await h.reporter.update(false)
  assert.deepEqual(h.calls.at(-1)?.body, { endpointId: EPID, isActive: false })
  h.clock.now += REPORT_EVERY
  await h.reporter.update(false)
  assert.equal(h.calls.length, 4)
  assert.equal(h.calls.filter((c) => c.method === 'PUT').length, 1)
})

test('404 auf die Meldung: Endpunkt beim nächsten Mal neu anlegen; jeder Fehlerstatus einmal im Log', async () => {
  const h = harness({ POST: [404, 500, 500] })
  await h.reporter.update(true)
  await h.reporter.update(true)
  assert.deepEqual(
    h.calls.map((c) => c.method),
    ['PUT', 'POST', 'PUT', 'POST']
  )
  await h.reporter.update(true)
  await h.reporter.update(true)
  assert.deepEqual(h.logs, [
    'Präsenz: Endpunkt angenommen (HTTP 200)',
    'Präsenz: Meldung abgelehnt (HTTP 404)',
    'Präsenz: Endpunkt angenommen (HTTP 200)',
    'Präsenz: Meldung abgelehnt (HTTP 500)',
    'Präsenz: Meldung angenommen (HTTP 200)'
  ])
})

test('Ohne Token (-1) still, kein Endpunkt; Stop meldet nur einen angelegten Endpunkt ab', async () => {
  const h = harness({ PUT: [-1] })
  await h.reporter.update(true)
  await h.reporter.stop()
  assert.deepEqual(
    h.calls.map((c) => c.method),
    ['PUT']
  )
  assert.deepEqual(h.logs, [])
  await h.reporter.update(true)
  await h.reporter.stop()
  assert.deepEqual(h.calls.at(-1), { method: 'DELETE', path: `/v1/me/endpoints/${EPID}`, body: undefined })
})
