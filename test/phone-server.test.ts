import assert from 'node:assert/strict'
import { test } from 'node:test'
import { generateKeyPairSync, sign, verify } from 'node:crypto'
import { REACHABLE_MS } from '../convex/mcpRelayLib.ts'
import { pickPhoneDevice, phoneReachable, type PhoneDeviceRow } from '../convex/phoneLib.ts'
import { apnsPayload, base64url, collapseId, freshEvent, jwtSigningInput, localeOf, tokenGone, MAX_EVENT_AGE_MS } from '../convex/pushLib.ts'
import { DEFAULT_PREFS, normalizePrefs, wantsPush, type NotificationPrefs, type PushEvent } from '../src/shared/phone/push.ts'
import { isPhoneMethod, PHONE_METHODS, type PhoneMethods } from '../src/shared/phone/api.ts'

const NOW = 2_000_000_000_000

const device = (id: string, extra: Partial<PhoneDeviceRow> = {}): PhoneDeviceRow => ({
  deviceId: id,
  name: id,
  mcpAnswers: true,
  mcpSeenAt: NOW - 1_000,
  phoneApi: 1,
  relayAccounts: ['ms:a@example.com'],
  ...extra
})

// ---------- Vermittlung ----------

test('erreichbar heißt: Schalter an, Lebenszeichen frisch, Schnittstelle neu genug', () => {
  assert.equal(phoneReachable(device('d'), NOW, 1), true)
  assert.equal(phoneReachable(device('d', { mcpAnswers: false }), NOW, 1), false)
  assert.equal(phoneReachable(device('d', { mcpSeenAt: NOW - REACHABLE_MS - 1 }), NOW, 1), false)
  assert.equal(phoneReachable(device('d', { phoneApi: undefined }), NOW, 1), false, 'ältere App ohne iPhone-Schnittstelle')
  assert.equal(phoneReachable(device('d'), NOW, 2), false)
})

test('Aufruf geht an ein Gerät mit dem Konto, Headless zuerst, dann das jüngste', () => {
  const mac = device('mac', { mcpSeenAt: NOW - 100 })
  const server = device('server', { headless: true, mcpSeenAt: NOW - 50_000 })
  const other = device('other', { relayAccounts: ['icloud:x@example.com'] })
  assert.equal(pickPhoneDevice([mac, server, other], NOW, 1, 'ms:a@example.com')?.deviceId, 'server')
  assert.equal(pickPhoneDevice([mac, server, other], NOW, 1, 'icloud:x@example.com')?.deviceId, 'other')
  assert.equal(pickPhoneDevice([mac, server, other], NOW, 1, 'ms:a@example.com', ['server'])?.deviceId, 'mac')
  assert.equal(pickPhoneDevice([mac, other], NOW, 1, 'ms:missing@example.com'), undefined)
})

test('ohne Konto (Kontenliste) gewinnt das Gerät mit den meisten Konten', () => {
  const few = device('few', { mcpSeenAt: NOW - 10 })
  const many = device('many', { relayAccounts: ['ms:a@example.com', 'icloud:x@example.com'], mcpSeenAt: NOW - 5_000 })
  assert.equal(pickPhoneDevice([few, many], NOW, 1)?.deviceId, 'many')
})

test('Methodennamen der Schnittstelle', () => {
  assert.equal(isPhoneMethod('calendar'), true)
  assert.equal(isPhoneMethod('debugRaw'), false)
  assert.equal(isPhoneMethod(42), false)
  // Jede Methode des Vertrags steht in der Liste, die der Server prüft
  const all: Record<keyof PhoneMethods, true> = {
    accounts: true,
    chats: true,
    messages: true,
    sendMessage: true,
    markRead: true,
    setReaction: true,
    activity: true,
    callHistory: true,
    searchPeople: true,
    photo: true,
    image: true,
    calendars: true,
    calendar: true,
    respondToEvent: true,
    mailFolders: true,
    mailList: true,
    mail: true,
    setMailRead: true,
    setMailFlag: true,
    archiveMail: true,
    deleteMail: true,
    sendMail: true
  }
  assert.deepEqual([...PHONE_METHODS].sort(), Object.keys(all).sort())
})

// ---------- Einstellungen ----------

const event = (extra: Partial<PushEvent> = {}): PushEvent => ({
  key: 'chat:ms:a@example.com:19:abc:1',
  account: 'ms:a@example.com',
  kind: 'chat',
  title: 'Alex Beispiel',
  body: 'Hallo',
  sender: '8:orgid:1111',
  conversationId: '19:abc',
  route: { screen: 'chat', account: 'ms:a@example.com', conversationId: '19:abc' },
  time: NOW,
  ...extra
})

const prefs = (extra: Partial<NotificationPrefs> = {}): NotificationPrefs => ({ ...normalizePrefs(null), ...extra })

test('Standard: alles an', () => {
  assert.equal(wantsPush(DEFAULT_PREFS, event()), true)
  assert.deepEqual(normalizePrefs({ kinds: { mail: false } as NotificationPrefs['kinds'] }).kinds, { ...DEFAULT_PREFS.kinds, mail: false })
})

test('Mitteilungen aus, Art aus, Konto stumm, Art nur im Konto aus', () => {
  assert.equal(wantsPush(prefs({ enabled: false }), event()), false)
  assert.equal(wantsPush(prefs({ kinds: { ...DEFAULT_PREFS.kinds, chat: false } }), event()), false)
  assert.equal(wantsPush(prefs({ accounts: { 'ms:a@example.com': { muted: true } } }), event()), false)
  assert.equal(wantsPush(prefs({ accounts: { 'ms:a@example.com': { kinds: { chat: false } } } }), event()), false)
  assert.equal(wantsPush(prefs({ accounts: { 'ms:a@example.com': { kinds: { chat: false } } } }), event({ kind: 'mail' })), true)
  assert.equal(wantsPush(prefs({ accounts: { 'ms:other@example.com': { muted: true } } }), event()), true)
})

test('Personen und Chats stummschalten, Absender ohne Rücksicht auf Groß- und Kleinschreibung', () => {
  assert.equal(wantsPush(prefs({ mutedPeople: [{ id: '8:orgid:1111', name: 'Alex' }] }), event()), false)
  assert.equal(wantsPush(prefs({ mutedPeople: [{ id: 'kim@example.com', name: 'Kim' }] }), event({ kind: 'mail', sender: 'Kim@Example.com' })), false)
  assert.equal(wantsPush(prefs({ mutedConversations: [{ account: 'ms:a@example.com', id: '19:abc', title: 'Team' }] }), event()), false)
  // Gleiche Chat-ID in einem anderen Konto ist ein anderer Chat
  assert.equal(wantsPush(prefs({ mutedConversations: [{ account: 'ms:other@example.com', id: '19:abc', title: 'Team' }] }), event()), true)
})

// ---------- APNs ----------

test('Inhalt mit Vorschau: Titel, Text, Gruppe je Chat, Ziel', () => {
  const p = apnsPayload(event({ badge: 3 }), { preview: true, locale: 'de-DE' }) as { aps: Record<string, unknown>; body: { plenum: Record<string, unknown> } }
  assert.deepEqual(p.aps.alert, { title: 'Alex Beispiel', body: 'Hallo' })
  assert.equal(p.aps['thread-id'], 'ms:a@example.com|19:abc')
  assert.equal(p.aps.badge, 3)
  assert.equal(p.aps['interruption-level'], 'active')
  // expo-notifications reicht bei Pushes nur body als content.data an die App weiter
  assert.deepEqual(p.body.plenum.route, event().route)
})

test('ohne Vorschau gehen weder Absender noch Text noch Chat-ID an Apple', () => {
  const p = apnsPayload(event(), { preview: false, locale: 'en-US', accountLabel: 'a@example.com' })
  const text = JSON.stringify(p)
  assert.ok(!text.includes('Alex'))
  assert.ok(!text.includes('Hallo'))
  assert.ok(!text.includes('19:abc"'), 'keine Kennung des Chats im Ziel')
  assert.deepEqual((p as { aps: { alert: unknown } }).aps.alert, { title: 'New message', body: 'a@example.com' })
  assert.equal(localeOf('de-AT'), 'de')
  assert.equal(localeOf('fr'), 'en')
})

test('Anrufe und Besprechungen dürfen den Fokus durchbrechen, lange Texte werden gekürzt', () => {
  const p = apnsPayload(event({ kind: 'call', body: 'x'.repeat(1000) }), { preview: true, locale: 'de' }) as { aps: Record<string, unknown> }
  assert.equal(p.aps['interruption-level'], 'time-sensitive')
  assert.ok(((p.aps.alert as { body: string }).body).length <= 400)
})

test('collapse-id ist stabil und höchstens 64 Bytes', () => {
  const long = `chat:${'x'.repeat(400)}`
  assert.equal(collapseId(long), collapseId(long))
  assert.notEqual(collapseId('a'), collapseId('b'))
  assert.ok(new TextEncoder().encode(collapseId(long)).length <= 64)
})

test('alte Ereignisse werden keine Mitteilung', () => {
  assert.equal(freshEvent({ time: NOW - 1000 }, NOW), true)
  assert.equal(freshEvent({ time: NOW - MAX_EVENT_AGE_MS - 1 }, NOW), false)
  assert.equal(freshEvent({ time: NOW + 60 * 60_000 }, NOW), false)
  assert.equal(freshEvent({ time: Number.NaN }, NOW), false)
})

test('ungültige Token erkennt der Server an der Antwort von APNs', () => {
  assert.equal(tokenGone(410), true)
  assert.equal(tokenGone(400, 'BadDeviceToken'), true)
  assert.equal(tokenGone(400, 'PayloadTooLarge'), false)
  assert.equal(tokenGone(429, 'TooManyRequests'), false)
})

test('Anmelde-Token für APNs: ES256 über Kopf und Inhalt, prüfbar mit dem öffentlichen Schlüssel', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const input = jwtSigningInput('KEY123', 'TEAM456', 1_700_000_000)
  const [head, body] = input.split('.')
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url').toString()), { alg: 'ES256', kid: 'KEY123' })
  assert.deepEqual(JSON.parse(Buffer.from(body, 'base64url').toString()), { iss: 'TEAM456', iat: 1_700_000_000 })
  const signature = sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' })
  assert.equal(signature.length, 64, 'JWS will r||s, nicht DER')
  assert.equal(verify('sha256', Buffer.from(input), { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature), true)
  assert.equal(base64url('ä?'), Buffer.from('ä?').toString('base64url'))
})
