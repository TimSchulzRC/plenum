import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { getFunctionName } from 'convex/server'
import {
  INLINE_RESULT_BYTES,
  MAX_RESULT_BYTES,
  REACHABLE_MS,
  isInitialize,
  nextDelay,
  pickDevice,
  requestIds,
  rpcErrors,
  secretFrom,
  secretId
} from '../convex/mcpRelayLib.ts'
import { RemoteMcp, type RemoteConnection, type StoredRemoteSecret } from '../src/main/mcp/remote.ts'
import { McpProtocol, type ToolDef } from '../src/main/mcp/protocol.ts'
import { mcpRemoteCommand, type McpRemoteInfo } from '../src/shared/mcp.ts'

const SECRET = 'a'.repeat(43)
const NOW = 1_000_000_000

// ---------- Server ----------

test('Geheimnis aus dem Pfad oder aus Authorization: Bearer', () => {
  assert.deepEqual(secretFrom(`/mcp/${SECRET}`, null), { secret: SECRET, form: 'path' })
  assert.deepEqual(secretFrom(`/mcp/${SECRET}/`, 'Bearer x'), { secret: SECRET, form: 'path' })
  assert.deepEqual(secretFrom('/mcp', `Bearer ${SECRET}`), { secret: SECRET, form: 'bearer' })
  assert.deepEqual(secretFrom('/mcp', `bearer   ${SECRET}`), { secret: SECRET, form: 'bearer' })
  // Zu kurz, fremde Zeichen, fehlt: abgewiesen, ohne Geheimnis im Pfad mit 401
  assert.deepEqual(secretFrom('/mcp/kurz', null), { secret: undefined, form: 'path' })
  assert.deepEqual(secretFrom(`/mcp/${SECRET.slice(1)}%2F`, null), { secret: undefined, form: 'path' })
  assert.deepEqual(secretFrom('/mcp', null), { secret: undefined, form: 'bearer' })
  assert.deepEqual(secretFrom('/mcp', `Basic ${SECRET}`), { secret: undefined, form: 'bearer' })
})

test('Anfragen mit Antwort, Benachrichtigungen ohne', () => {
  assert.deepEqual(requestIds({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), [1])
  assert.deepEqual(requestIds({ jsonrpc: '2.0', method: 'notifications/initialized' }), [])
  assert.deepEqual(requestIds([{ jsonrpc: '2.0', id: 'a', method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/cancelled' }, { jsonrpc: '2.0', id: 2, result: {} }]), ['a'])
  assert.equal(isInitialize({ jsonrpc: '2.0', id: 0, method: 'initialize' }), true)
  assert.equal(isInitialize([{ jsonrpc: '2.0', method: 'initialize' }]), false)
})

test('Fehler in derselben Form wie die Anfrage', () => {
  assert.deepEqual(rpcErrors({ jsonrpc: '2.0', id: 7, method: 'tools/call' }, -32000, 'weg'), { jsonrpc: '2.0', id: 7, error: { code: -32000, message: 'weg' } })
  assert.deepEqual(rpcErrors([{ jsonrpc: '2.0', id: 1, method: 'a' }, { jsonrpc: '2.0', method: 'n' }, { jsonrpc: '2.0', id: 2, method: 'b' }], -32000, 'weg'), [
    { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'weg' } },
    { jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'weg' } }
  ])
  assert.equal(rpcErrors({ jsonrpc: '2.0', method: 'n' }, -32000, 'weg'), null)
})

test('Wer antwortet: erreichbar mit Schalter, Headless zuerst, dann das jüngste Lebenszeichen', () => {
  const devices = [
    { deviceId: 'mac', name: 'Mac', mcpAnswers: true, mcpSeenAt: NOW - 1_000 },
    { deviceId: 'laptop', name: 'Laptop', mcpAnswers: true, mcpSeenAt: NOW - 5_000 },
    { deviceId: 'server', name: 'Server', mcpAnswers: true, mcpSeenAt: NOW - 60_000, headless: true },
    { deviceId: 'aus', name: 'Aus', mcpAnswers: false, mcpSeenAt: NOW, headless: true },
    { deviceId: 'still', name: 'Still', mcpAnswers: true, mcpSeenAt: NOW - REACHABLE_MS - 1, headless: true },
    { deviceId: 'alt', name: 'Alt' }
  ]
  assert.equal(pickDevice(devices, NOW)?.deviceId, 'server')
  assert.equal(pickDevice(devices, NOW, ['server'])?.deviceId, 'mac')
  assert.equal(pickDevice(devices, NOW, ['server', 'mac'])?.deviceId, 'laptop')
  assert.equal(pickDevice(devices, NOW, ['server', 'mac', 'laptop']), undefined)
  assert.equal(pickDevice([], NOW), undefined)
})

test('Warten: erst kurz, dann höchstens 500 ms, nach 10 s höchstens 1 s', () => {
  assert.equal(nextDelay(50, 0), 75)
  assert.equal(nextDelay(400, 3_000), 500)
  assert.equal(nextDelay(500, 3_000), 500)
  assert.equal(nextDelay(500, 11_000), 750)
  assert.equal(nextDelay(900, 20_000), 1_000)
})

test('Claude Code bekommt das Geheimnis in der Kopfzeile, nicht in der Adresse', () => {
  assert.equal(
    mcpRemoteCommand('plenum-remote', 'https://example.convex.site/mcp', SECRET),
    `claude mcp add --transport http --scope user plenum-remote 'https://example.convex.site/mcp' --header 'Authorization: Bearer ${SECRET}'`
  )
})

// ---------- Gerät ----------

type Sub = { name: string; args: unknown; cb: (v: unknown) => void; err: (e: Error) => void; active: boolean }

// Nachgebauter ConvexClient: merkt sich Abos, Mutationen und Aktionen
class FakeClient {
  subs: Sub[] = []
  calls: { name: string; args: Record<string, unknown> }[] = []
  answers: Record<string, (args: Record<string, unknown>) => unknown> = {}

  onUpdate(ref: unknown, args: unknown, cb: (v: unknown) => void, err: (e: Error) => void) {
    const sub = { name: getFunctionName(ref as never), args, cb, err, active: true }
    this.subs.push(sub)
    return () => {
      sub.active = false
    }
  }

  async mutation(ref: unknown, args: Record<string, unknown>) {
    return this.run(ref, args)
  }

  async action(ref: unknown, args: Record<string, unknown>) {
    return this.run(ref, args)
  }

  private run(ref: unknown, args: Record<string, unknown>) {
    const name = getFunctionName(ref as never)
    this.calls.push({ name, args })
    return this.answers[name]?.(args) ?? null
  }

  push(name: string, value: unknown) {
    for (const s of this.subs) if (s.name === name && s.active) s.cb(value)
  }

  active(name: string) {
    return this.subs.some((s) => s.name === name && s.active)
  }

  named(name: string) {
    return this.calls.filter((c) => c.name === name)
  }
}

const tick = () => new Promise((r) => setTimeout(r, 10))

function setup(opts: { answers?: boolean; stored?: StoredRemoteSecret; tools?: ToolDef[] } = {}) {
  const client = new FakeClient()
  let answers = opts.answers ?? true
  let stored = opts.stored
  const infos: McpRemoteInfo[] = []
  const tools: ToolDef[] = opts.tools ?? [
    { name: 'echo', title: 'Echo', description: '', inputSchema: { type: 'object' }, run: async (a) => ({ content: [{ type: 'text', text: String(a.text) }] }) }
  ]
  const protocol = new McpProtocol({ name: 'plenum', title: 'Plenum', version: '1', instructions: '' }, tools)
  const remote = new RemoteMcp({
    siteUrl: 'https://example.convex.site',
    protocol,
    headless: false,
    answers: () => answers,
    signedIn: () => true,
    loadSecret: () => stored,
    saveSecret: (s) => {
      stored = s
    },
    emit: (info) => infos.push(info),
    log: { info: () => undefined, warn: () => undefined },
    now: () => NOW
  })
  const conn: RemoteConnection = { client: client as never, deviceId: 'dev-1', userId: 'user-1' }
  return { client, remote, conn, infos, setAnswers: (on: boolean) => (answers = on), stored: () => stored }
}

test('Gerät: beantwortet erst, wenn die Adresse an ist, und meldet sich dabei an', async () => {
  const { client, remote, conn } = setup()
  remote.attach(conn)
  assert.equal(remote.info().status, 'connecting')
  client.push('mcpRelay:config', { enabled: false, secretId: null })
  assert.equal(client.active('mcpRelay:pending'), false)
  assert.equal(remote.info().status, 'ready')
  client.push('mcpRelay:config', { enabled: true, secretId: 'x' })
  assert.equal(client.active('mcpRelay:pending'), true)
  assert.deepEqual(client.named('mcpRelay:announce').at(-1)?.args, { deviceId: 'dev-1', answers: true, headless: false })
  assert.equal(remote.info().answering, true)
  await remote.stop()
})

test('Gerät: übernimmt den Aufruf, führt ihn aus und schreibt die Antwort zurück', async () => {
  const { client, remote, conn } = setup()
  client.answers['mcpRelay:claim'] = () => ({ body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hallo' } } }), client: { sessionId: 's' } })
  remote.attach(conn)
  client.push('mcpRelay:config', { enabled: true, secretId: 'x' })
  client.push('mcpRelay:pending', ['call-1'])
  // Dasselbe Abo noch einmal, während der Aufruf läuft: nicht doppelt übernehmen
  client.push('mcpRelay:pending', ['call-1'])
  await tick()
  assert.equal(client.named('mcpRelay:claim').length, 1)
  const finish = client.named('mcpRelay:finish')
  assert.equal(finish.length, 1)
  assert.deepEqual(JSON.parse(String(finish[0].args.body)), { jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text: 'hallo' }] } })
  assert.equal(finish[0].args.callId, 'call-1')
  assert.equal(finish[0].args.deviceId, 'dev-1')
  await remote.stop()
})

test('Gerät: Aufruf, den ein anderes Gerät übernommen hat, bleibt liegen', async () => {
  const { client, remote, conn } = setup()
  remote.attach(conn)
  client.push('mcpRelay:config', { enabled: true, secretId: 'x' })
  client.push('mcpRelay:pending', ['call-1'])
  await tick()
  assert.equal(client.named('mcpRelay:finish').length, 0)
  await remote.stop()
})

test('Gerät: nur Benachrichtigungen ergeben eine leere Antwort', async () => {
  const { client, remote, conn } = setup()
  client.answers['mcpRelay:claim'] = () => ({ body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), client: {} })
  remote.attach(conn)
  client.push('mcpRelay:config', { enabled: true, secretId: 'x' })
  client.push('mcpRelay:pending', ['call-1'])
  await tick()
  assert.deepEqual(client.named('mcpRelay:finish')[0].args, { callId: 'call-1', deviceId: 'dev-1', empty: true })
  await remote.stop()
})

test('Gerät: große Antworten in den Dateispeicher, zu große als Fehler', async () => {
  const big = (n: number): ToolDef => ({ name: `big${n}`, title: '', description: '', inputSchema: {}, run: async () => ({ content: [{ type: 'text', text: 'x'.repeat(n) }] }) })
  const { client, remote, conn } = setup({ tools: [big(INLINE_RESULT_BYTES + 10), big(MAX_RESULT_BYTES + 10)] })
  let next = 0
  const names = [`big${INLINE_RESULT_BYTES + 10}`, `big${MAX_RESULT_BYTES + 10}`]
  client.answers['mcpRelay:claim'] = () => ({ body: JSON.stringify({ jsonrpc: '2.0', id: next, method: 'tools/call', params: { name: names[next++] } }), client: {} })
  remote.attach(conn)
  client.push('mcpRelay:config', { enabled: true, secretId: 'x' })
  client.push('mcpRelay:pending', ['call-1'])
  await tick()
  const stored = client.named('mcpRelay:storeResult')
  assert.equal(stored.length, 1)
  assert.ok(String(stored[0].args.body).length > INLINE_RESULT_BYTES)
  client.push('mcpRelay:pending', ['call-2'])
  await tick()
  const finish = client.named('mcpRelay:finish')
  assert.equal(finish.length, 1)
  const answer = JSON.parse(String(finish[0].args.body))
  assert.equal(answer.id, 1)
  assert.equal(answer.error.code, -32000)
  assert.match(answer.error.message, /zu groß für den Fernzugriff/)
  await remote.stop()
})

test('Gerät: Schalter aus meldet sich ab und hört auf zu lauschen', async () => {
  const { client, remote, conn, setAnswers } = setup()
  remote.attach(conn)
  client.push('mcpRelay:config', { enabled: true, secretId: 'x' })
  setAnswers(false)
  remote.refresh()
  assert.equal(client.active('mcpRelay:pending'), false)
  assert.deepEqual(client.named('mcpRelay:announce').at(-1)?.args, { deviceId: 'dev-1', answers: false, headless: false })
  assert.equal(remote.info().answers, false)
  assert.equal(remote.info().answering, false)
})

test('Gerät: Beenden meldet sich beim Server ab', async () => {
  const { client, remote, conn } = setup()
  remote.attach(conn)
  client.push('mcpRelay:config', { enabled: true, secretId: 'x' })
  await remote.stop()
  assert.deepEqual(client.named('mcpRelay:announce').at(-1)?.args, { deviceId: 'dev-1', answers: false, headless: false })
  assert.equal(client.active('mcpRelay:pending'), false)
})

test('Adresse: Einschalten erzeugt ein Geheimnis, der Server bekommt nur den Hash', async () => {
  const { client, remote, conn, stored } = setup()
  client.answers['mcpRelay:setSecret'] = (a) => ({ secretId: String(a.hash).slice(0, 16) })
  remote.attach(conn)
  client.push('mcpRelay:config', { enabled: false, secretId: null })
  const info = await remote.enable()
  const secret = stored()?.secret ?? ''
  assert.match(secret, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(stored()?.userId, 'user-1')
  const hash = createHash('sha256').update(secret).digest('hex')
  assert.deepEqual(client.named('mcpRelay:setSecret')[0].args, { hash })
  assert.equal(info.url, `https://example.convex.site/mcp/${secret}`)
  assert.equal(info.endpoint, 'https://example.convex.site/mcp')
  assert.equal(info.secret, secret)
  assert.equal(info.foreign, false)
  // Das Abo bestätigt es später
  client.push('mcpRelay:config', { enabled: true, secretId: secretId(hash) })
  assert.equal(remote.info().url, info.url)
  await remote.stop()
})

test('Adresse: von einem anderen Gerät oder einem anderen Konto ist sie hier unbekannt', async () => {
  const secret = 'b'.repeat(43)
  const id = secretId(createHash('sha256').update(secret).digest('hex'))
  const own = setup({ stored: { userId: 'user-1', secret } })
  own.remote.attach(own.conn)
  own.client.push('mcpRelay:config', { enabled: true, secretId: id })
  assert.equal(own.remote.info().url, `https://example.convex.site/mcp/${secret}`)
  // Auf dem Server neu erzeugt (anderes Gerät)
  own.client.push('mcpRelay:config', { enabled: true, secretId: 'ffffffffffffffff' })
  assert.equal(own.remote.info().url, undefined)
  assert.equal(own.remote.info().foreign, true)
  await own.remote.stop()

  const other = setup({ stored: { userId: 'user-2', secret } })
  other.remote.attach(other.conn)
  other.client.push('mcpRelay:config', { enabled: true, secretId: id })
  assert.equal(other.remote.info().foreign, true)
  // Wieder einschalten nimmt das vorhandene Geheimnis, statt ein neues zu erzeugen
  other.client.push('mcpRelay:config', { enabled: false, secretId: id })
  await other.remote.enable()
  assert.deepEqual(other.client.named('mcpRelay:setEnabled')[0].args, { enabled: true })
  assert.equal(other.client.named('mcpRelay:setSecret').length, 0)
  await other.remote.stop()
})

test('Abmelden von Plenum Sync löscht das Geheimnis auf dem Gerät', async () => {
  const { client, remote, conn, stored } = setup({ stored: { userId: 'user-1', secret: SECRET } })
  remote.attach(conn)
  client.push('mcpRelay:config', { enabled: true, secretId: 'x' })
  await remote.signedOut()
  assert.equal(stored(), undefined)
  assert.equal(client.named('mcpRelay:announce').at(-1)?.args.answers, false)
})

test('Älterer Server ohne Fernzugriff: kein Fehler, nur der Hinweis', () => {
  const { client, remote, conn } = setup()
  remote.attach(conn)
  for (const s of client.subs) if (s.name === 'mcpRelay:config') s.err(new Error("[CONVEX Q(mcpRelay:config)] Could not find public function for 'mcpRelay:config'"))
  assert.equal(remote.info().status, 'unsupported')
  assert.equal(remote.info().error, undefined)
  assert.equal(client.active('mcpRelay:pending'), false)
})

test('Geräte: erreichbar nach Uhr des Geräts', () => {
  const { client, remote, conn } = setup()
  remote.attach(conn)
  client.push('mcpRelay:config', { enabled: true, secretId: 'x' })
  remote.watchDevices(true)
  client.push('mcpRelay:devices', [
    { deviceId: 'dev-1', name: 'Mac', platform: 'darwin', headless: false, answers: true, seenAt: NOW - 1_000 },
    { deviceId: 'srv', name: 'Server', platform: 'linux', headless: true, answers: true, seenAt: NOW - REACHABLE_MS - 1 }
  ])
  assert.deepEqual(
    remote.info().devices?.map((d) => [d.id, d.reachable, d.self]),
    [
      ['dev-1', true, true],
      ['srv', false, false]
    ]
  )
  remote.watchDevices(false)
  assert.equal(remote.info().devices, undefined)
  void remote.stop()
})

test('Log: Methoden und Werkzeuge, nie Argumente', async () => {
  const { describeCall } = await import('../src/main/mcp/remote.ts')
  assert.equal(describeCall({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_mail', arguments: { message_id: 'geheim' } } }), 'tools/call get_mail')
  assert.equal(describeCall([{ method: 'tools/list', id: 1 }, { method: 'tools/list', id: 2 }]), '2 Anfragen (tools/list)')
})
