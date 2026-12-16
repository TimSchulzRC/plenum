import assert from 'node:assert/strict'
import { test } from 'node:test'
import { callEvent, meetingEvent, notifyEvent, PushForwarder, PUSH_BATCH } from '../src/main/phone/push.ts'
import { DEFAULT_PREFS, type NotificationPrefs, type PushEvent } from '../src/shared/phone/push.ts'
import type { NotifyPayload } from '../src/main/teams-account.ts'
import type { RemoteConnection } from '../src/main/mcp/remote.ts'
import { FakeClient, tick } from './fake-convex.ts'

const NOW = 1_700_000_000_000
const base = { account: 'ms:a@example.com', time: NOW, badge: 4 }

const chat: NotifyPayload = { accountId: 'l1', conversationId: '19:abc@thread.v2', kind: 'chat', title: 'Ben', body: 'Hallo', senderMri: '8:orgid:ben', messageId: '1700000000123' }

test('Ereignisse: Schlüssel gleich auf allen Geräten, Ziel und Absender', () => {
  assert.deepEqual(notifyEvent(chat, base), {
    ...base,
    key: 'chat:ms:a@example.com:19:abc@thread.v2:1700000000123',
    kind: 'chat',
    title: 'Ben',
    body: 'Hallo',
    sender: '8:orgid:ben',
    conversationId: '19:abc@thread.v2',
    route: { screen: 'chat', account: 'ms:a@example.com', conversationId: '19:abc@thread.v2' }
  })
  assert.equal(notifyEvent({ ...chat, kind: 'channel' }, base)?.key, 'channel:ms:a@example.com:19:abc@thread.v2:1700000000123')
  // Ohne Nachricht kein verlässlicher Schlüssel
  assert.equal(notifyEvent({ ...chat, messageId: undefined }, base), null)

  const mail = notifyEvent({ accountId: 'l1', conversationId: 'AAMkMail=', kind: 'mail', title: 'Cara', body: 'Betreff', senderAddress: 'Cara@Example.com', mailThread: 'AAQkThread=' }, base)
  assert.equal(mail?.key, 'mail:ms:a@example.com:AAMkMail=')
  assert.equal(mail?.sender, 'cara@example.com')
  assert.equal(mail?.conversationId, 'AAQkThread=')
  assert.deepEqual(mail?.route, { screen: 'mail', account: 'ms:a@example.com', messageId: 'AAMkMail=' })

  const act = notifyEvent({ accountId: 'l1', conversationId: '', kind: 'activity', title: 'Ben hat dich erwähnt', body: '', activityId: '17' }, base)
  assert.equal(act?.key, 'activity:ms:a@example.com:17')
  assert.deepEqual(act?.route, { screen: 'activity', account: 'ms:a@example.com' })
  assert.equal(act?.conversationId, undefined)

  // Terminerinnerungen plant das iPhone selbst
  assert.equal(notifyEvent({ accountId: 'l1', conversationId: 'ev1', kind: 'event', title: 'Termin', body: '' }, base), null)
})

test('Ereignisse: gestartete Besprechung und Anruf', () => {
  const m = meetingEvent({ accountId: 'l1', conversationId: '19:meeting_x@thread.v2', topic: 'Planung', name: 'Ben', joinUrl: 'https://teams.microsoft.com/l/meetup-join/x', messageId: '55' }, base)
  assert.equal(m?.key, 'meeting:ms:a@example.com:19:meeting_x@thread.v2:55')
  assert.equal(m?.kind, 'meeting')
  assert.equal(m?.title, 'Planung')
  assert.deepEqual(m?.route, { screen: 'event', account: 'ms:a@example.com', joinUrl: 'https://teams.microsoft.com/l/meetup-join/x' })
  assert.equal(meetingEvent({ accountId: 'l1', conversationId: 'c' }, base), null)

  const c = callEvent({ accountId: 'l1', callId: 'call-guid', callerName: 'Ben', callerMri: '8:orgid:ben', video: true }, base)
  assert.equal(c.key, 'call:ms:a@example.com:call-guid')
  assert.equal(c.kind, 'call')
  assert.deepEqual(c.route, { screen: 'calls', account: 'ms:a@example.com' })
})

function setup(opts: { prefs?: Partial<NotificationPrefs>; active?: boolean } = {}) {
  const client = new FakeClient()
  const logs: string[] = []
  const active: boolean[] = []
  const push = new PushForwarder({
    keyOf: (id) => (id === 'l1' ? 'ms:a@example.com' : undefined),
    badge: () => 7,
    onActive: (on) => active.push(on),
    log: { info: () => undefined, warn: (...a: unknown[]) => logs.push(a.map(String).join(' ')) },
    now: () => NOW,
    debounceMs: 5
  })
  const conn: RemoteConnection = { client: client as never, deviceId: 'dev-1', userId: 'user-1' }
  push.attach(conn)
  client.push('push:config', { active: opts.active ?? true, prefs: { ...DEFAULT_PREFS, ...opts.prefs } })
  return { client, push, logs, active }
}

const sent = (client: FakeClient) => client.named('apns:notify').map((c) => c.args.events as PushEvent[])

test('Weitergeben: kurz sammeln, dann eine Meldung mit Gerät und Kennzeichen', async () => {
  const { client, push, active } = setup()
  assert.deepEqual(active, [true])
  push.notify(chat)
  push.notify({ ...chat, messageId: '2' })
  assert.equal(client.named('apns:notify').length, 0)
  await tick()
  const calls = client.named('apns:notify')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].args.deviceId, 'dev-1')
  assert.deepEqual(
    sent(client)[0].map((e) => [e.key, e.badge, e.time]),
    [
      ['chat:ms:a@example.com:19:abc@thread.v2:1700000000123', 7, NOW],
      ['chat:ms:a@example.com:19:abc@thread.v2:2', 7, NOW]
    ]
  )
  // Convex nimmt undefined nicht an
  push.notify({ accountId: 'l1', conversationId: '', kind: 'activity', title: 't', body: '', activityId: '9' })
  await tick()
  assert.ok(!Object.values(sent(client)[1][0]).includes(undefined))
  push.stop()
  assert.deepEqual(active, [true, false])
})

test('Weitergeben: höchstens 50 je Meldung', async () => {
  const { client, push } = setup()
  for (let i = 0; i < 120; i++) push.notify({ ...chat, messageId: String(i) })
  await tick()
  assert.deepEqual(
    sent(client).map((b) => b.length),
    [PUSH_BATCH, PUSH_BATCH, 20]
  )
})

test('Weitergeben: ohne iPhone oder ohne Plenum Sync geht nichts raus', async () => {
  const off = setup({ active: false })
  off.push.notify(chat)
  off.push.incomingCall({ accountId: 'l1', callId: 'c', callerName: 'Ben', video: false })
  await tick()
  assert.equal(off.client.named('apns:notify').length, 0)
  assert.deepEqual(off.active, [])

  const { client, push } = setup()
  push.attach(null)
  push.notify(chat)
  await tick()
  assert.equal(client.named('apns:notify').length, 0)
  assert.equal(push.active, false)
})

test('Weitergeben: schaltet das iPhone ab, verfällt Gesammeltes', async () => {
  const { client, push } = setup()
  push.notify(chat)
  client.push('push:config', { active: false, prefs: DEFAULT_PREFS })
  await tick()
  assert.equal(client.named('apns:notify').length, 0)
})

test('Weitergeben: Stummgeschaltetes verlässt das Gerät nicht', async () => {
  const { client, push } = setup({
    prefs: {
      kinds: { ...DEFAULT_PREFS.kinds, mail: false },
      mutedPeople: [{ id: '8:orgid:stumm', name: 'Stumm' }],
      mutedConversations: [{ account: 'ms:a@example.com', id: '19:still@thread.v2', title: 'Still' }]
    }
  })
  push.notify({ ...chat, senderMri: '8:orgid:STUMM' })
  push.notify({ ...chat, conversationId: '19:still@thread.v2' })
  push.notify({ accountId: 'l1', conversationId: 'm1', kind: 'mail', title: 'x', body: 'y' })
  // Konto ohne Schlüssel
  push.notify({ ...chat, accountId: 'unbekannt' })
  push.notify(chat)
  await tick()
  assert.deepEqual(
    sent(client).flat().map((e) => e.key),
    ['chat:ms:a@example.com:19:abc@thread.v2:1700000000123']
  )
})

test('Weitergeben: ohne Vorschau bleiben Name und Text auf dem Gerät', async () => {
  const { client, push } = setup({ prefs: { preview: false } })
  push.notify(chat)
  await tick()
  const [e] = sent(client)[0]
  assert.equal(e.title, '')
  assert.equal(e.body, '')
  assert.equal(e.key, 'chat:ms:a@example.com:19:abc@thread.v2:1700000000123')
})

test('Weitergeben: Vorschau kurz vor dem Senden ausgeschaltet, dann ohne Name und Text', async () => {
  const { client, push } = setup()
  push.notify(chat)
  client.push('push:config', { active: true, prefs: { ...DEFAULT_PREFS, preview: false } })
  await tick()
  const [e] = sent(client)[0]
  assert.equal(e.title, '')
  assert.equal(e.body, '')
})

test('Weitergeben: scheitert eine Meldung, ist sie weg, ohne neuen Versuch', async () => {
  const { client, push, logs } = setup()
  client.answers['apns:notify'] = () => {
    throw new Error('Server streikt')
  }
  push.notify(chat)
  await tick()
  await tick()
  assert.equal(client.named('apns:notify').length, 1)
  assert.ok(logs.some((l) => /1 Ereignisse nicht weitergegeben/.test(l)))
  // Kein Inhalt im Log
  assert.ok(logs.every((l) => !l.includes('Hallo')))
})

test('Weitergeben: älterer Server ohne Mitteilungen ist kein Fehler', () => {
  const client = new FakeClient()
  const logs: string[] = []
  const push = new PushForwarder({ keyOf: () => 'k', badge: () => 0, log: { info: () => undefined, warn: (m: unknown) => logs.push(String(m)) } })
  push.attach({ client: client as never, deviceId: 'd', userId: 'u' })
  for (const s of client.subs) if (s.name === 'push:config') s.err(new Error("Could not find public function for 'push:config'"))
  assert.equal(push.active, false)
  assert.deepEqual(logs, [])
})
