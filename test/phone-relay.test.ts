import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_RESULT_BYTES } from '../convex/mcpRelayLib.ts'
import { PhoneFailure } from '../src/main/phone/api.ts'
import { PhoneRelay } from '../src/main/phone/relay.ts'
import type { RemoteConnection } from '../src/main/mcp/remote.ts'
import { FakeClient, tick } from './fake-convex.ts'

type Run = (method: string, account: string | undefined, args: unknown) => Promise<unknown>

function setup(run: Run = async () => null) {
  const client = new FakeClient()
  let answers = true
  const logs: string[] = []
  const runs: { method: string; account: string | undefined; args: unknown }[] = []
  const relay = new PhoneRelay({
    api: {
      run: (method, account, args) => {
        runs.push({ method, account, args })
        return run(method, account, args)
      }
    },
    answers: () => answers,
    log: { info: (...a: unknown[]) => logs.push(a.map(String).join(' ')), warn: (...a: unknown[]) => logs.push(a.map(String).join(' ')) }
  })
  const conn: RemoteConnection = { client: client as never, deviceId: 'dev-1', userId: 'user-1' }
  return { client, relay, conn, runs, logs, setAnswers: (on: boolean) => (answers = on) }
}

const claim = (method: string, args: unknown, account?: string) => () => ({ method, account, args: JSON.stringify(args) })

test('iPhone: übernimmt den Aufruf, führt ihn aus und schreibt das Ergebnis als JSON zurück', async () => {
  const { client, relay, conn, runs } = setup(async () => [{ id: 'm1' }])
  client.answers['phone:claim'] = claim('messages', { account: 'ms:a@example.com', conversationId: 'c1' }, 'ms:a@example.com')
  relay.attach(conn)
  assert.equal(client.active('phone:pending'), true)
  client.push('phone:pending', ['call-1'])
  // Dasselbe Abo noch einmal, während der Aufruf läuft: nicht doppelt übernehmen
  client.push('phone:pending', ['call-1'])
  await tick()
  assert.equal(client.named('phone:claim').length, 1)
  assert.deepEqual(client.named('phone:claim')[0].args, { callId: 'call-1', deviceId: 'dev-1' })
  assert.deepEqual(runs, [{ method: 'messages', account: 'ms:a@example.com', args: { account: 'ms:a@example.com', conversationId: 'c1' } }])
  assert.deepEqual(client.named('phone:finish'), [{ name: 'phone:finish', args: { callId: 'call-1', deviceId: 'dev-1', result: '[{"id":"m1"}]' } }])
  relay.stop()
})

test('iPhone: null als Ergebnis bleibt null', async () => {
  const { client, relay, conn } = setup(async () => undefined)
  client.answers['phone:claim'] = claim('markRead', {})
  relay.attach(conn)
  client.push('phone:pending', ['call-1'])
  await tick()
  assert.equal(client.named('phone:finish')[0].args.result, 'null')
  relay.stop()
})

test('iPhone: Aufruf, den ein anderes Gerät übernommen hat, bleibt liegen', async () => {
  const { client, relay, conn, runs } = setup()
  relay.attach(conn)
  client.push('phone:pending', ['call-1'])
  await tick()
  assert.equal(runs.length, 0)
  assert.equal(client.named('phone:finish').length, 0)
  relay.stop()
})

test('iPhone: Fehler mit Code gehen an die App, das Log nennt nur Methode und Code', async () => {
  const { client, relay, conn, logs } = setup(async () => {
    throw new PhoneFailure('account-unavailable', 'Dieses Konto ist auf diesem Gerät nicht verbunden.')
  })
  client.answers['phone:claim'] = claim('mail', { account: 'ms:geheim@example.com', messageId: 'geheime-id' })
  relay.attach(conn)
  client.push('phone:pending', ['call-1'])
  await tick()
  assert.deepEqual(client.named('phone:finish')[0].args, {
    callId: 'call-1',
    deviceId: 'dev-1',
    error: { code: 'account-unavailable', message: 'Dieses Konto ist auf diesem Gerät nicht verbunden.' }
  })
  assert.ok(logs.some((l) => /\[phone\] mail fehlgeschlagen \(account-unavailable/.test(l)))
  assert.ok(logs.every((l) => !l.includes('geheim')))
  relay.stop()
})

test('iPhone: andere Fehler werden failed, kaputte Argumente invalid', async () => {
  const { client, relay, conn } = setup(async () => {
    throw new Error('Microsoft antwortet nicht')
  })
  client.answers['phone:claim'] = claim('chats', {})
  relay.attach(conn)
  client.push('phone:pending', ['call-1'])
  await tick()
  assert.deepEqual(client.named('phone:finish')[0].args.error, { code: 'failed', message: 'Microsoft antwortet nicht' })
  client.answers['phone:claim'] = () => ({ method: 'chats', args: '{kaputt' })
  client.push('phone:pending', ['call-2'])
  await tick()
  assert.equal((client.named('phone:finish')[1].args.error as { code: string }).code, 'invalid')
  relay.stop()
})

test('iPhone: zu große Ergebnisse gehen als too-large zurück', async () => {
  const { client, relay, conn } = setup(async () => 'x'.repeat(MAX_RESULT_BYTES + 10))
  client.answers['phone:claim'] = claim('mail', {})
  relay.attach(conn)
  client.push('phone:pending', ['call-1'])
  await tick()
  const args = client.named('phone:finish')[0].args
  assert.equal(args.result, undefined)
  assert.equal((args.error as { code: string }).code, 'too-large')
  assert.match((args.error as { message: string }).message, /zu groß/)
  relay.stop()
})

test('iPhone: bricht die Verbindung ab, hängt der Aufruf nicht, die neue übernimmt ihn', async () => {
  const { client, relay, conn, logs } = setup(async () => [])
  client.answers['phone:claim'] = () => new Promise(() => undefined)
  relay.attach(conn)
  client.push('phone:pending', ['call-1'])
  await tick()
  // Plenum Sync baut den Client neu, die Mutation auf dem alten bleibt für immer offen
  const fresh = new FakeClient()
  fresh.answers['phone:claim'] = claim('activity', {})
  relay.attach({ ...conn, client: fresh as never })
  await tick()
  assert.ok(logs.some((l) => /Antwort nicht zurückgeschrieben/.test(l)))
  assert.equal(client.active('phone:pending'), false)
  fresh.push('phone:pending', ['call-1'])
  await tick()
  assert.equal(fresh.named('phone:finish').length, 1)
  relay.stop()
})

test('iPhone: Schalter aus hört auf zu lauschen, an wieder', () => {
  const { client, relay, conn, setAnswers } = setup()
  relay.attach(conn)
  setAnswers(false)
  relay.refresh()
  assert.equal(client.active('phone:pending'), false)
  setAnswers(true)
  relay.refresh()
  assert.equal(client.active('phone:pending'), true)
  relay.attach(null)
  assert.equal(client.subs.filter((s) => s.name === 'phone:pending' && s.active).length, 0)
})

test('iPhone: älterer Server ohne die Funktionen ist kein Fehler', () => {
  const { client, relay, conn, logs } = setup()
  relay.attach(conn)
  for (const s of client.subs) if (s.name === 'phone:pending') s.err(new Error("[CONVEX Q(phone:pending)] Could not find public function for 'phone:pending'"))
  assert.equal(client.active('phone:pending'), false)
  relay.refresh()
  assert.equal(client.active('phone:pending'), false)
  assert.ok(logs.every((l) => !/fehlgeschlagen/.test(l)))
})
