import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MATCH_WINDOW, RealtimeCompare, summaryLine, type Source } from '../src/main/engine/realtime-compare.ts'
import { realtimeKeys } from '../src/main/engine/realtime.ts'

function setup(up: Record<Source, boolean> = { web: true, own: true }) {
  let now = 1_000_000
  const late: number[] = []
  const c = new RealtimeCompare((s) => up[s], { now: () => now, onLate: (_k, ms) => late.push(ms) })
  return { c, late, up, advance: (ms: number) => (now += ms) }
}

const k = (key: string) => [{ kind: 'new-message' as const, key }]

test('Dasselbe Ereignis über beide Quellen: einmal beide, Verzögerung eigen minus Web', () => {
  const { c, advance, late } = setup()
  c.add('web', k('a'))
  advance(120)
  c.add('own', k('a'))
  c.add('own', k('b'))
  advance(3000)
  c.add('web', k('b'))
  const s = c.take()
  assert.equal(s.web, 2)
  assert.equal(s.own, 2)
  assert.equal(s.both, 2)
  assert.deepEqual(s.delays, [120, -3000])
  assert.deepEqual(late, [-3000])
})

test('Nur bei einer Quelle: zählt erst nach dem Zeitfenster, mit Art', () => {
  const { c, advance } = setup()
  c.add('web', [{ kind: 'typing', key: 't1' }])
  advance(MATCH_WINDOW - 1)
  assert.deepEqual(c.expire(), [])
  advance(1)
  assert.deepEqual(c.expire(), [{ source: 'web', kind: 'typing' }])
  // Ein spätes Gegenstück zählt als doppelt, nicht als neues Ereignis
  c.add('own', [{ kind: 'typing', key: 't1' }])
  const s = c.take()
  assert.equal(s.onlyWeb, 1)
  assert.deepEqual(s.onlyWebKinds, { typing: 1 })
  assert.equal(s.duplicates, 1)
  assert.equal(c.totals.onlyWeb, 1)
})

test('Lief eine Quelle nicht, zählt das Fehlen nicht als Abweichung', () => {
  const { c, advance, up } = setup({ web: true, own: false })
  c.add('web', k('x'))
  up.own = true
  advance(MATCH_WINDOW)
  assert.deepEqual(c.expire(), [])
  assert.equal(c.take().skipped, 1)
})

test('Doppelte Zustellung über dieselbe Quelle zählt einmal', () => {
  const { c } = setup()
  c.add('web', k('d'))
  c.add('web', k('d'))
  const s = c.take()
  assert.equal(s.web, 1)
  assert.equal(s.duplicates, 1)
})

test('Zusammenfassung nur mit Zahlen', () => {
  const line = summaryLine(
    { web: 10, own: 9, both: 9, onlyWeb: 1, onlyOwn: 0, skipped: 2, duplicates: 0, delays: [100, 200, 300], onlyWebKinds: { typing: 1 }, onlyOwnKinds: {} },
    10
  )
  assert.match(line, /Web 10, eigen 9, beide 9, nur Web 1 \(typing 1\), nur eigen 0, Anteil nur eine Quelle 10\.0 %/)
  assert.match(line, /Mittel 200 ms, Median 200 ms, p90 300 ms/)
})

test('Schlüssel gleich für dasselbe Ereignis aus verschiedenen Verbindungen', () => {
  const body = {
    type: 'EventMessage',
    resourceType: 'NewMessage',
    time: '2026-12-04T10:00:00Z',
    resourceLink: 'https://h.example/v1/users/ME/conversations/19:a@thread.v2/messages/5',
    resource: { id: '5', version: '5', messagetype: 'Text', conversationLink: 'https://h.example/v1/users/ME/conversations/19:a@thread.v2' }
  }
  const viaWeb = `3:::${JSON.stringify({ id: 1, url: '/v4/f/web/messaging', body: JSON.stringify({ ...body, id: 1001 }) })}`
  const viaOwn = `3:::${JSON.stringify({ id: 77, url: '/v4/f/own/messaging', body: JSON.stringify({ ...body, id: 9 }) })}`
  assert.deepEqual(realtimeKeys(viaWeb), realtimeKeys(viaOwn))
  assert.equal(realtimeKeys(viaWeb).length, 1)
  assert.deepEqual(realtimeKeys('3:::{"id":1,"body":"{\\"presence\\":[]}"}'), [])
})
