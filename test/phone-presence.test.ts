import assert from 'node:assert/strict'
import { test, mock } from 'node:test'
import { HEARTBEAT_MS } from '../convex/mcpRelayLib.ts'
import { PHONE_API_VERSION } from '../src/shared/phone/api.ts'
import { DevicePresence } from '../src/main/phone/presence.ts'
import type { RemoteConnection } from '../src/main/mcp/remote.ts'
import { FakeClient, tick } from './fake-convex.ts'

function setup(opts: { headless?: boolean } = {}) {
  const client = new FakeClient()
  let answers = true
  let keys = ['icloud:a@example.com', 'ms:a@example.com']
  const presence = new DevicePresence({
    headless: !!opts.headless,
    answers: () => answers,
    accounts: () => keys,
    log: { info: () => undefined, warn: () => undefined }
  })
  const conn: RemoteConnection = { client: client as never, deviceId: 'dev-1', userId: 'user-1' }
  return { client, presence, conn, setAnswers: (on: boolean) => (answers = on), setKeys: (k: string[]) => (keys = k) }
}

const announced = (client: FakeClient) => client.named('phone:announce').map((c) => c.args)

test('Lebenszeichen: angemeldet und Schalter an, mit Version und angemeldeten Konten', async () => {
  const { client, presence, conn } = setup({ headless: true })
  presence.attach(conn)
  await tick()
  assert.deepEqual(announced(client), [{ deviceId: 'dev-1', answers: true, headless: true, api: PHONE_API_VERSION, accounts: ['icloud:a@example.com', 'ms:a@example.com'] }])
  assert.equal(presence.active, true)
  await presence.stop()
})

test('Lebenszeichen: ohne Plenum Sync nichts', async () => {
  const { client, presence } = setup()
  presence.attach(null)
  presence.refresh()
  await tick()
  assert.equal(client.calls.length, 0)
  assert.equal(presence.active, false)
})

test('Lebenszeichen: jede Minute, auch ohne MCP-Adresse', () => {
  mock.timers.enable({ apis: ['setInterval'] })
  try {
    const { client, presence, conn } = setup()
    presence.attach(conn)
    assert.equal(announced(client).length, 1)
    mock.timers.tick(HEARTBEAT_MS)
    mock.timers.tick(HEARTBEAT_MS)
    assert.equal(announced(client).length, 3)
    // Das alte mcpRelay:announce schickt niemand mehr daneben
    assert.equal(client.named('mcpRelay:announce').length, 0)
    void presence.stop()
  } finally {
    mock.timers.reset()
  }
})

test('Lebenszeichen: neue Konten gleich melden, unveränderte nicht', async () => {
  const { client, presence, conn, setKeys } = setup()
  presence.attach(conn)
  await tick()
  presence.refresh()
  await tick()
  assert.equal(announced(client).length, 1)
  setKeys(['ms:a@example.com'])
  presence.refresh()
  await tick()
  assert.equal(announced(client).length, 2)
  assert.deepEqual(announced(client)[1].accounts, ['ms:a@example.com'])
  await presence.stop()
})

test('Lebenszeichen: nach einem Verbindungsabbruch sofort wieder', async () => {
  const { client, presence, conn, setAnswers } = setup()
  presence.attach(conn)
  await tick()
  client.reconnect()
  await tick()
  assert.equal(announced(client).length, 2)
  assert.equal(announced(client)[1].answers, true)
  setAnswers(false)
  presence.refresh()
  await tick()
  const after = announced(client).length
  client.reconnect()
  await tick()
  assert.equal(announced(client).length, after)
})

test('Lebenszeichen: Schalter aus meldet ab, an wieder an', async () => {
  const { client, presence, conn, setAnswers } = setup()
  presence.attach(conn)
  setAnswers(false)
  presence.refresh()
  await tick()
  assert.deepEqual(announced(client).at(-1), { deviceId: 'dev-1', answers: false, headless: false, api: PHONE_API_VERSION, accounts: [] })
  assert.equal(presence.active, false)
  setAnswers(true)
  presence.refresh()
  await tick()
  assert.equal(announced(client).at(-1)?.answers, true)
  await presence.stop()
})

test('Lebenszeichen: Beenden und Abmelden melden ab, danach nichts mehr', async () => {
  const { client, presence, conn } = setup()
  presence.attach(conn)
  await presence.stop()
  assert.equal(announced(client).at(-1)?.answers, false)
  const n = client.calls.length
  client.reconnect()
  presence.refresh()
  await tick()
  assert.equal(client.calls.length, n)
})

test('Lebenszeichen: älterer Server ohne iPhone-App bekommt mcpRelay:announce', async () => {
  const { client, presence, conn } = setup()
  client.answers['phone:announce'] = () => {
    throw new Error("[CONVEX M(phone:announce)] Could not find public function for 'phone:announce'")
  }
  presence.attach(conn)
  await tick()
  assert.deepEqual(client.named('mcpRelay:announce').map((c) => c.args), [{ deviceId: 'dev-1', answers: true, headless: false }])
  // Danach gleich das alte, ohne erst das neue zu versuchen
  client.reconnect()
  await tick()
  assert.equal(client.named('phone:announce').length, 1)
  assert.equal(client.named('mcpRelay:announce').length, 2)
  await presence.stop()
  assert.equal(client.named('mcpRelay:announce').at(-1)?.args.answers, false)
})

test('Lebenszeichen: Server ohne jede Vermittlung, dann still', async () => {
  const { client, presence, conn } = setup()
  const gone = (name: string) => () => {
    throw new Error(`Could not find public function for '${name}'`)
  }
  client.answers['phone:announce'] = gone('phone:announce')
  client.answers['mcpRelay:announce'] = gone('mcpRelay:announce')
  presence.attach(conn)
  await tick()
  presence.refresh()
  client.reconnect()
  await tick()
  assert.equal(client.calls.length, 2)
  assert.equal(presence.active, false)
})
