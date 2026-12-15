import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accountKey, knownAfterFailedUpload, localAccounts, reconcileAccounts, type ServerAccount } from '../src/shared/sync/accounts.ts'
import { setAccountPart } from '../src/shared/accounts.ts'
import { confirmSettings, localEntries, noteLocalSettings, reconcileSettings, type AccountKeys, type SettingRow, type SettingsSyncState } from '../src/shared/sync/settings.ts'
import type { AppSettings } from '../src/shared/types.ts'
import { ServerAuth, ServerAuthError, siteUrlFor } from '../src/main/sync/server-auth.ts'

const NOW = 1_000_000

// ---------- Konten ----------

test('Schlüssel: Adresse klein, Gastmandant mit Mandant, iCloud mit Apple-ID', () => {
  assert.equal(accountKey({ kind: 'microsoft', upn: ' Alex@Contoso.com ' }), 'ms:alex@contoso.com')
  assert.equal(accountKey({ kind: 'microsoft', upn: 'alex@contoso.com', tenantId: 'T-2', parentKey: 'ms:alex@contoso.com' }), 'ms:alex@contoso.com:t-2')
  assert.equal(accountKey({ kind: 'icloud', appleId: 'Me@iCloud.com' }), 'icloud:me@icloud.com')
})

test('Lokale Konten: ohne Adresse, verwaiste und doppelte Gastmandanten gehen nicht mit', () => {
  const list = localAccounts(
    [
      { id: 'a', upn: 'alex@contoso.com', tenantId: 'home', homeTenantId: 'home', displayName: 'Alex' },
      { id: 'new' },
      { id: 'g1', parentId: 'a', tenantId: 'guest-1', tenantName: 'Fabrikam' },
      { id: 'g2', parentId: 'a', tenantId: 'HOME' },
      { id: 'g3', parentId: 'gone', tenantId: 'guest-3' },
      { id: 'a2', upn: 'ALEX@contoso.com' }
    ],
    [{ id: 'i', appleId: 'me@icloud.com', displayName: '' }]
  )
  assert.deepEqual(
    list.map((a) => [a.localId, a.key]),
    [
      ['a', 'ms:alex@contoso.com'],
      ['g1', 'ms:alex@contoso.com:guest-1'],
      ['i', 'icloud:me@icloud.com']
    ]
  )
  // Leere Felder fehlen, Convex nimmt undefined nicht an
  assert.deepEqual(list[2].data, { kind: 'icloud', appleId: 'me@icloud.com' })
  assert.deepEqual(list[1].data, { kind: 'microsoft', upn: 'alex@contoso.com', tenantId: 'guest-1', tenantName: 'Fabrikam', displayName: 'Alex', parentKey: 'ms:alex@contoso.com' })
})

const ms = (upn: string) => ({ kind: 'microsoft' as const, upn })
const server = (key: string, deleted = false, data = ms(key.slice(3))): ServerAccount => ({ key, data, deleted, changedAt: 1 })

test('Erster Abgleich: beide Seiten kommen zusammen, nichts wird entfernt', () => {
  const plan = reconcileAccounts({
    local: [{ localId: 'a', key: 'ms:a@x.com', data: ms('a@x.com') }],
    server: [server('ms:b@x.com'), server('ms:c@x.com', true)],
    known: {},
    now: NOW
  })
  assert.deepEqual(plan.upload, [{ key: 'ms:a@x.com', data: ms('a@x.com'), deleted: false, changedAt: NOW }])
  assert.deepEqual(plan.add, [{ key: 'ms:b@x.com', data: ms('b@x.com') }])
  assert.deepEqual(plan.remove, [])
  assert.deepEqual(plan.known, { 'ms:a@x.com': { deleted: false }, 'ms:b@x.com': { deleted: false }, 'ms:c@x.com': { deleted: true } })
})

test('Auf einem anderen Gerät entfernt: hier auch entfernen', () => {
  const plan = reconcileAccounts({
    local: [{ localId: 'a', key: 'ms:a@x.com', data: ms('a@x.com') }],
    server: [server('ms:a@x.com', true)],
    known: { 'ms:a@x.com': { deleted: false } },
    now: NOW
  })
  assert.deepEqual(plan.remove, ['a'])
  assert.deepEqual(plan.upload, [])
})

test('Hier entfernt: Löschung hochladen statt das Konto zurückzuholen', () => {
  const plan = reconcileAccounts({ local: [], server: [server('ms:a@x.com')], known: { 'ms:a@x.com': { deleted: false } }, now: NOW })
  assert.deepEqual(plan.add, [])
  assert.deepEqual(plan.upload, [{ key: 'ms:a@x.com', data: ms('a@x.com'), deleted: true, changedAt: NOW }])
  assert.deepEqual(plan.known, { 'ms:a@x.com': { deleted: true } })
})

test('Nach dem Entfernen hier neu hinzugefügt: wieder hochladen', () => {
  const plan = reconcileAccounts({
    local: [{ localId: 'a', key: 'ms:a@x.com', data: ms('a@x.com') }],
    server: [server('ms:a@x.com', true)],
    known: { 'ms:a@x.com': { deleted: true } },
    now: NOW
  })
  assert.deepEqual(plan.remove, [])
  assert.equal(plan.upload[0].deleted, false)
})

test('Gastmandanten nur mit ihrem Hauptkonto, und nach ihm', () => {
  const guest = (parent: string, tenant: string): ServerAccount => ({
    key: `${parent}:${tenant}`,
    data: { kind: 'microsoft', upn: parent.slice(3), tenantId: tenant, parentKey: parent },
    deleted: false,
    changedAt: 1
  })
  const plan = reconcileAccounts({ local: [], server: [guest('ms:a@x.com', 't1'), server('ms:a@x.com'), guest('ms:b@x.com', 't2')], known: {}, now: NOW })
  assert.deepEqual(
    plan.add.map((a) => a.key),
    ['ms:a@x.com', 'ms:a@x.com:t1']
  )
  // Der verwaiste Gastmandant kommt beim nächsten Abgleich noch einmal dran
  assert.equal(plan.known['ms:b@x.com:t2'], undefined)
})

test('Hochladen gescheitert: für die hochgeladenen Konten gilt der alte Stand', () => {
  const plan = reconcileAccounts({ local: [], server: [server('ms:a@x.com'), server('ms:b@x.com')], known: { 'ms:a@x.com': { deleted: false } }, now: NOW })
  assert.deepEqual(knownAfterFailedUpload(plan, { 'ms:a@x.com': { deleted: false } }), { 'ms:a@x.com': { deleted: false }, 'ms:b@x.com': { deleted: false } })
})

// ---------- Einstellungen ----------

const base: AppSettings = { theme: 'system', notifications: true, notificationSound: true, showMessagePreview: true, compactChatList: false }
const keys = (map: Record<string, string>): AccountKeys => ({
  keyOf: (id) => map[id],
  localOf: (key) => Object.keys(map).find((id) => map[id] === key)
})
const empty: SettingsSyncState = { known: {}, pending: {} }
const row = (name: string, value: unknown, changedAt = 5, account = ''): SettingRow => ({ name, account, value, changedAt })
// Die übrigen gesetzten Einstellungen gehen beim ersten Mal auch hoch, hier zählt nur eine
const sent = (plan: { upload: SettingRow[] }, name: string) => plan.upload.filter((r) => r.name === name)

test('Erster Abgleich: der Server gilt, nur lokal Gesetztes geht hoch, Lokales bleibt hier', () => {
  const plan = reconcileSettings({
    settings: { ...base, theme: 'dark', mailSendDelay: 10, preferredMic: 'USB', usageData: false },
    keys: keys({}),
    server: [row('theme', 'light')],
    state: empty,
    now: NOW
  })
  assert.deepEqual(plan.patch, { theme: 'light' })
  const sent = Object.fromEntries(plan.upload.map((r) => [r.name, r.value]))
  assert.equal(sent.mailSendDelay, 10)
  assert.equal(sent.theme, undefined)
  assert.equal(sent.preferredMic, undefined)
  assert.equal(sent.usageData, undefined)
  assert.deepEqual(plan.state.pending.mailSendDelay, { at: NOW, json: '10' })
})

test('Jüngere Änderung gewinnt', () => {
  const state: SettingsSyncState = { known: { theme: { json: '"system"', changedAt: 1 } }, pending: { theme: { at: 10, json: '"dark"' } } }
  const older = reconcileSettings({ settings: { ...base, theme: 'dark' }, keys: keys({}), server: [row('theme', 'light', 5)], state, now: NOW })
  assert.deepEqual(older.patch, {})
  assert.deepEqual(sent(older, 'theme'), [row('theme', 'dark', 10)])

  const newer = reconcileSettings({ settings: { ...base, theme: 'dark' }, keys: keys({}), server: [row('theme', 'light', 20)], state, now: NOW })
  assert.deepEqual(newer.patch, { theme: 'light' })
  assert.deepEqual(sent(newer, 'theme'), [])
  assert.equal(newer.state.pending.theme, undefined)
})

test('Einstellungen je Konto wandern über den Konto-Schlüssel', () => {
  const plan = reconcileSettings({
    settings: { ...base, eventReminders: { local1: 5 } },
    keys: keys({ local1: 'ms:a@x.com', local2: 'ms:b@x.com' }),
    server: [row('eventReminders', 15, 5, 'ms:b@x.com'), row('eventReminders', 30, 5, 'ms:gone@x.com')],
    state: empty,
    now: NOW
  })
  assert.deepEqual(plan.patch, { eventReminders: { local1: 5, local2: 15 } })
  assert.deepEqual(sent(plan, 'eventReminders'), [row('eventReminders', 5, NOW, 'ms:a@x.com')])
  // Das fehlende Konto kommt später, bis dahin kein gemeinsamer Stand
  assert.equal(plan.state.known['eventReminders@ms:gone@x.com'], undefined)
})

test('Mail oder Kalender eines Kontos: Wiedereinschalten geht auch hoch', () => {
  const k = keys({ local1: 'ms:a@x.com' })
  const id = 'accountParts@ms:a@x.com'
  const state: SettingsSyncState = { known: { [id]: { json: '{"mail":false}', changedAt: 1 } }, pending: {} }
  const on = setAccountPart({ local1: { mail: false } }, 'local1', 'mail', true)
  const noted = noteLocalSettings(state, localEntries({ ...base, accountParts: on }, k), 42)
  assert.deepEqual(noted.pending[id], { at: 42, json: '{}' })
  const plan = reconcileSettings({ settings: { ...base, accountParts: on }, keys: k, server: [row('accountParts', { mail: false }, 1, 'ms:a@x.com')], state: noted, now: NOW })
  assert.deepEqual(sent(plan, 'accountParts'), [row('accountParts', {}, 42, 'ms:a@x.com')])
  // Vom Server: nur Teile, die aus sind
  const bad = reconcileSettings({ settings: base, keys: k, server: [row('accountParts', { mail: true }, 5, 'ms:a@x.com')], state: empty, now: NOW })
  assert.deepEqual(bad.patch, {})
})

test('Hauptkonto als Verweis über den Schlüssel', () => {
  const k = keys({ l1: 'ms:a@x.com', l2: 'ms:b@x.com' })
  assert.equal(localEntries({ ...base, primaryAccountId: 'l1' }, k).get('primaryAccountId')?.value, 'ms:a@x.com')
  const plan = reconcileSettings({ settings: { ...base, primaryAccountId: 'l1' }, keys: k, server: [row('primaryAccountId', 'ms:b@x.com')], state: empty, now: NOW })
  assert.deepEqual(plan.patch, { primaryAccountId: 'l2' })
})

test('Ungültiger Wert vom Server: der lokale gilt und geht hoch', () => {
  const plan = reconcileSettings({ settings: { ...base, theme: 'dark' }, keys: keys({}), server: [row('theme', 'purple')], state: empty, now: NOW })
  assert.deepEqual(plan.patch, {})
  assert.deepEqual(sent(plan, 'theme'), [row('theme', 'dark', NOW)])
})

test('Lokale Änderung merken und nach der Bestätigung vergessen', () => {
  const state: SettingsSyncState = { known: { theme: { json: '"system"', changedAt: 1 } }, pending: {} }
  const noted = noteLocalSettings(state, localEntries({ ...base, theme: 'dark' }, keys({})), 42)
  assert.deepEqual(noted.pending, { theme: { at: 42, json: '"dark"' } })
  // Später etwas anderes gespeichert: Die Änderung am Farbschema bleibt so alt, wie sie ist
  const later = noteLocalSettings(noted, localEntries({ ...base, theme: 'dark', preferredMic: 'USB' }, keys({})), 99)
  assert.deepEqual(later.pending, { theme: { at: 42, json: '"dark"' } })
  // Noch nie abgeglichen, aber schon unterwegs: eine weitere Änderung bekommt ihre eigene Zeit
  const first: SettingsSyncState = { known: {}, pending: { mailSendDelay: { at: 5, json: '10' } } }
  assert.deepEqual(noteLocalSettings(first, localEntries({ ...base, mailSendDelay: 20 }, keys({})), 50).pending.mailSendDelay, { at: 50, json: '20' })
  const confirmed = confirmSettings(noted, [row('theme', 'dark', 42)])
  assert.deepEqual(confirmed.pending, {})
  assert.deepEqual(confirmed.known.theme, { json: '"dark"', changedAt: 42 })
})

// ---------- Anmeldung ----------

test('Anmeldung: Code anfordern, einlösen, Fehler der Server-Antwort zuordnen', async () => {
  const calls: { url: string; init?: RequestInit }[] = []
  const replies: Response[] = [
    new Response('{"success":true}', { status: 200 }),
    new Response('{"code":"INVALID_OTP","message":"Invalid OTP"}', { status: 400 }),
    new Response('{"token":"session","user":{"id":"u1","email":"a@x.com"}}', { status: 200 }),
    new Response('', { status: 401 })
  ]
  const auth = new ServerAuth({ url: 'https://example.invalid', siteUrl: 'https://site.invalid' }, async (url, init) => {
    calls.push({ url, init })
    return replies.shift()!
  })
  await auth.requestCode('a@x.com')
  assert.equal(calls[0].url, 'https://site.invalid/api/auth/email-otp/send-verification-otp')
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { email: 'a@x.com', type: 'sign-in' })
  await assert.rejects(auth.verifyCode('a@x.com', '000000'), (e: unknown) => e instanceof ServerAuthError && e.kind === 'invalid-code')
  assert.deepEqual(await auth.verifyCode('a@x.com', '123456'), { token: 'session', userId: 'u1', email: 'a@x.com' })
  // Widerrufene Sitzung: kein Token statt Fehler
  assert.equal(await auth.convexToken('session'), null)
  assert.equal((calls[3].init?.headers as Record<string, string>).authorization, 'Bearer session')

  assert.equal(siteUrlFor('https://happy-otter-123.eu-west-1.convex.cloud'), 'https://happy-otter-123.eu-west-1.convex.site')
  assert.equal(siteUrlFor('https://convex.example.com'), undefined)
})
