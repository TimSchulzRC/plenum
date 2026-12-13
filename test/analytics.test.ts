import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { ExpectedError, SessionClock, Throttle, groupedByAccount, isExpectedError, networkErrorCode, sanitizeProps, scrubError, scrubText, settingsChanges, settingsSnapshot, updateEvents, uuidv7 } from '../src/shared/analytics.ts'
import type { AppSettings, UpdateState } from '../src/shared/types.ts'

test('Fehlertexte verlieren Mailadressen, Personen, Unterhaltungen und Tokens', () => {
  const raw = [
    'send failed for max.mustermann@firma.de in 19:abc123def@thread.v2',
    'member 8:orgid:2f1c9e7a-1111-4222-8333-944455556666 not found',
    'GET https://emea.ng.msg.teams.microsoft.com/v1/users/ME/conversations/19%3Ameeting_xyz%40thread.v2/messages?startTime=1&token=abc',
    'Authorization: Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl',
    'at load (/Users/tim/Projekte/plenum/out/main/index.js:12:34)'
  ].join('\n')
  const out = scrubText(raw)
  assert.doesNotMatch(out, /mustermann|firma\.de/)
  assert.doesNotMatch(out, /abc123def|meeting_xyz/)
  assert.doesNotMatch(out, /2f1c9e7a/)
  assert.doesNotMatch(out, /eyJhbGci|token=abc/)
  assert.doesNotMatch(out, /\/Users\/tim\//)
  assert.match(out, /<email>/)
  assert.match(out, /<conversation>/)
  assert.match(out, /<user>/)
  assert.match(out, /Bearer <token>/)
  // Zeile und Spalte im Stacktrace bleiben lesbar, sonst ist der Fehler nicht zu finden
  assert.match(out, /index\.js:12:34/)
  assert.match(out, /https:\/\/emea\.ng\.msg\.teams\.microsoft\.com\/v1\/users\/ME\/conversations\/<conversation>\/messages\?<query>/)
})

test('JSON.parse-Fehler verlieren die zitierte Eingabe', () => {
  for (const input of ['Hallo Max, wie geht es?', 'Hallo "Max"', 'Hallo "Max" \\', '<html><body>Max Mustermann hat geschrieben … sehr langer Text, der abgeschnitten wird']) {
    let message = ''
    try {
      JSON.parse(input)
    } catch (e) {
      message = (e as Error).message
    }
    const out = scrubText(message)
    assert.doesNotMatch(out, /Max/)
    assert.match(out, /"<text>"/)
  }
})

test('Zitierte Pfade aus fs-Fehlern fallen weg, Stackframes bleiben', () => {
  const out = scrubText("ENAMETOOLONG: name too long, open '/Users/max/Library/Application Support/Plenum/mcp/Angebot Müller GmbH.pdf'\n    at saveMcpFile (/Applications/Plenum.app/Contents/Resources/app.asar/out/main/index.js:120:7)")
  assert.doesNotMatch(out, /Angebot|Müller/)
  assert.match(out, /open '<path>'/)
  assert.match(out, /app\.asar\/out\/main\/index\.js:120:7/)
})

test('Pfade mit Anführungszeichen im Dateinamen verschwinden ganz', () => {
  for (const q of ["'", '"']) {
    const out = scrubText(`ENOENT: no such file or directory, open ${q}/Users/max/Downloads/O'Connor "Max" Angebot.pdf${q}`)
    assert.doesNotMatch(out, /Connor|Max|Angebot/)
    assert.match(out, new RegExp(`open ${q}<path>${q}$`))
  }
  const rename = scrubText("EXDEV: cross-device link not permitted, rename '/tmp/a/O'Connor.pdf' -> '/Users/max/O\"Brien.pdf'")
  assert.doesNotMatch(rename, /Connor|Brien/)
})

test('Fehler des Dateisystems: nur Code und Operation, Stackframes bleiben', async () => {
  for (const name of ["O'Connor Angebot.pdf", 'Max "Mustermann".pdf']) {
    let err: unknown
    try {
      await readFile(`/nicht/vorhanden/${name}`)
    } catch (e) {
      err = e
    }
    const out = scrubError(err)
    assert.equal(out.message, 'ENOENT (open)')
    assert.doesNotMatch(`${out.message}\n${out.stack}`, /Connor|Angebot|Mustermann|vorhanden/)
  }
  const plain = scrubError(new TypeError('Fehler bei max@firma.de'))
  assert.equal(plain.name, 'TypeError')
  assert.equal(plain.message, 'Fehler bei <email>')
  assert.match(plain.stack ?? '', /analytics\.test\.ts:\d+:\d+/)
})

test('Texte werden gekürzt', () => {
  assert.equal(scrubText('x'.repeat(10) + ' ' + 'y'.repeat(10), 5), 'xxxxx…')
})

test('Eigenschaften: nur einfache Werte, Texte bereinigt', () => {
  const out = sanitizeProps({ a: 'mail an a@b.de', n: 3, ok: true, none: null, skip: undefined, inf: Infinity, obj: { x: 1 } as never })
  assert.deepEqual(out, { a: 'mail an <email>', n: 3, ok: true, none: null, inf: null })
})

test('UUID v7 trägt die Zeit und die Version', () => {
  const id = uuidv7(Date.UTC(2026, 10, 25, 12, 0, 0))
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  const ms = parseInt(id.replace(/-/g, '').slice(0, 12), 16)
  assert.equal(ms, Date.UTC(2026, 10, 25, 12, 0, 0))
})

test('Sitzung endet nach 30 Minuten ohne Bedienung, Hintergrundereignisse verlängern sie nicht', () => {
  const clock = new SessionClock(30 * 60_000)
  const t0 = 1_000_000
  const a = clock.current(t0, true)
  assert.equal(clock.current(t0 + 10 * 60_000, false), a)
  assert.equal(clock.current(t0 + 29 * 60_000, true), a)
  // Hintergrund nach langer Pause: noch dieselbe Sitzung
  assert.equal(clock.current(t0 + 80 * 60_000, false), a)
  // Bedienung nach mehr als 30 Minuten: neue Sitzung
  const b = clock.current(t0 + 80 * 60_000, true)
  assert.notEqual(b, a)
})

test('Throttle lässt je Schlüssel ein Ereignis pro Zeitraum durch', () => {
  const th = new Throttle()
  assert.equal(th.allow('k', 1000, 0), true)
  assert.equal(th.allow('k', 1000, 500), false)
  assert.equal(th.allow('other', 1000, 500), true)
  assert.equal(th.allow('k', 1000, 1000), true)
})

const settings: AppSettings = { theme: 'system', notifications: true, notificationSound: true, showMessagePreview: true, runAllAccounts: true, compactChatList: false }

test('Einstellungen: Gerätenamen gehen nicht mit', () => {
  const events = settingsChanges(settings, { ...settings, theme: 'dark', notificationSound: false, preferredMic: 'AirPods von Max', activeAccountId: 'abc' })
  assert.deepEqual(events, [
    { event: 'setting_changed', props: { setting: 'theme', value: 'dark' } },
    { event: 'setting_changed', props: { setting: 'notificationSound', value: false } },
    { event: 'setting_changed', props: { setting: 'preferredMic', value: 'chosen' } }
  ])
  assert.doesNotMatch(JSON.stringify(events), /AirPods|abc/)
})

test('Einstellungen: Nutzungsdaten sind ohne Wert an, nur ein echter Wechsel zählt', () => {
  assert.deepEqual(settingsChanges(settings, { ...settings, usageData: true }), [])
  const off = { ...settings, usageData: false }
  assert.deepEqual(settingsChanges(settings, off), [{ event: 'setting_changed', props: { setting: 'usageData', value: false } }])
  assert.deepEqual(settingsChanges(off, { ...off, usageData: true }), [{ event: 'setting_changed', props: { setting: 'usageData', value: true } }])
})

test('Einstellungen: Akzentfarbe zählt mit ihrem Namen', () => {
  assert.deepEqual(settingsChanges(settings, { ...settings, orbisAccent: 'blue' }), [{ event: 'setting_changed', props: { setting: 'orbisAccent', value: 'blue' } }])
})

test('Einstellungen: Gruppieren nach Konto in Aktivität und Anrufen zählt je Ansicht', () => {
  const on = { ...settings, groupActivityByAccount: true }
  assert.deepEqual(settingsChanges(settings, on), [{ event: 'setting_changed', props: { setting: 'groupActivityByAccount', value: true } }])
  assert.deepEqual(settingsChanges(on, { ...on, groupActivityByAccount: false, groupCallsByAccount: true }), [
    { event: 'setting_changed', props: { setting: 'groupActivityByAccount', value: false } },
    { event: 'setting_changed', props: { setting: 'groupCallsByAccount', value: true } }
  ])
})

test('Stand der Einstellungen: fehlende Werte als Standard der App', () => {
  const snap = settingsSnapshot(settings, { mainAccountIds: ['acc-1'], mcpEnabled: false })
  assert.equal(snap.setting_language, 'system')
  assert.equal(snap.setting_timeFormat, 'auto')
  // An, solange niemand sie ausschaltet
  assert.equal(snap.setting_emojiShortcuts, true)
  assert.equal(snap.setting_groupMeetingChats, true)
  assert.equal(snap.setting_mailSignatureModel, true)
  assert.equal(snap.setting_chatPreviews, false)
  // Experimente sind aus, bis jemand sie einschaltet
  assert.equal(snap.setting_mailChatLab, false)
  assert.equal(snap.setting_orbisDesign, false)
  assert.equal(snap.setting_orbisAccent, 'amber')
  assert.equal(snap.setting_agentLab, false)
  assert.equal(snap.setting_mailSwipeLeft, 'archive')
  assert.equal(snap.setting_mailSwipeRight, 'delete')
  // Senden verzögern ist von Anfang an an, 30 Sekunden
  assert.equal(snap.setting_mailSendDelay, 30)
  assert.equal(snap.setting_callVideoFit, 'contain')
  assert.equal(snap.setting_eventReminder, 15)
  assert.equal(snap.setting_primaryAccount, 'default')
  assert.equal(snap.setting_mailSignature, false)
  assert.equal(snap.setting_mcp, false)
  for (const k of Object.keys(snap)) assert.match(k, /^setting_[a-zA-Z]+$/)
})

test('Stand der Einstellungen: ohne Gerätenamen, Konto-IDs und Signaturen', () => {
  const s: AppSettings = {
    ...settings,
    preferredMic: 'AirPods von Max',
    primaryAccountId: 'acc-2',
    eventReminders: { 'acc-1': false },
    mailSignatures: { 'acc-1': { list: [{ name: 'Max Mustermann', html: '<p>Max</p>', text: 'Max' }], newDefault: 'Max Mustermann' } }
  }
  const snap = settingsSnapshot(s, { mainAccountIds: ['acc-1'], mcpEnabled: true })
  assert.equal(snap.setting_preferredMic, 'chosen')
  assert.equal(snap.setting_preferredCamera, 'default')
  assert.equal(snap.setting_primaryAccount, 'chosen')
  assert.equal(snap.setting_eventReminder, 'off')
  assert.equal(snap.setting_mailSignature, true)
  assert.equal(snap.setting_mcp, true)
  assert.doesNotMatch(JSON.stringify(snap), /AirPods|Max|acc-/)
})

test('Stand der Einstellungen: Terminerinnerung über mehrere Hauptkonten', () => {
  const s: AppSettings = { ...settings, eventReminders: { a: 5, b: 5 } }
  assert.equal(settingsSnapshot(s, { mainAccountIds: ['a', 'b'], mcpEnabled: false }).setting_eventReminder, 5)
  assert.equal(settingsSnapshot({ ...s, eventReminders: { a: 5 } }, { mainAccountIds: ['a', 'b'], mcpEnabled: false }).setting_eventReminder, 'mixed')
  assert.equal(settingsSnapshot(s, { mainAccountIds: [], mcpEnabled: false }).setting_eventReminder, null)
})

test('Ansicht gruppiert: nur Aktivität und Anrufe, nur mit mehreren Konten', () => {
  const s = { groupActivityByAccount: true }
  assert.equal(groupedByAccount('activity', s, 2), true)
  assert.equal(groupedByAccount('calls', s, 2), false)
  assert.equal(groupedByAccount('activity', s, 1), undefined)
  assert.equal(groupedByAccount('chat', s, 3), undefined)
})

const update: UpdateState = {
  status: 'idle',
  currentVersion: '0.1.0',
  channel: 'nightly',
  availableVersion: null,
  downloadedVersion: null,
  releaseUrl: null,
  changes: [],
  downloadPercent: null,
  errorContext: null,
  message: null,
  lastChecked: null
}

test('Update-Ablauf: jeder Schritt einmal', () => {
  const checking = { ...update, status: 'checking' as const }
  const available = { ...update, status: 'available' as const, availableVersion: '0.1.1' }
  const downloading = { ...available, status: 'downloading' as const, downloadPercent: 10 }
  const downloading2 = { ...downloading, downloadPercent: 50 }
  const downloaded = { ...downloading2, status: 'downloaded' as const, downloadedVersion: '0.1.1' }
  const installing = { ...downloaded, status: 'installing' as const }
  const names = [
    ...updateEvents(update, checking),
    ...updateEvents(checking, available),
    ...updateEvents(available, available),
    ...updateEvents(available, downloading),
    ...updateEvents(downloading, downloading2),
    ...updateEvents(downloading2, downloaded),
    ...updateEvents(downloaded, installing)
  ].map((e) => e.event)
  assert.deepEqual(names, ['update_available', 'update_download_started', 'update_downloaded', 'update_install_started'])
})

test('Update-Fehler mit Schritt', () => {
  const failed = { ...update, status: 'error' as const, errorContext: 'download' as const, message: 'Download fehlgeschlagen: 404' }
  assert.deepEqual(updateEvents({ ...update, status: 'downloading' }, failed), [{ event: 'update_failed', props: { step: 'download', error: 'Download fehlgeschlagen: 404' } }])
  assert.deepEqual(updateEvents(failed, failed), [])
})

test('Wischaktionen der Mailliste zählen als geänderte Einstellung', () => {
  const base = { theme: 'system', notifications: true, notificationSound: true, showMessagePreview: true, runAllAccounts: false, compactChatList: false } as const
  assert.deepEqual(settingsChanges(base, { ...base, mailSwipeLeft: 'archive' }), [{ event: 'setting_changed', props: { setting: 'mailSwipeLeft', value: 'archive' } }])
  assert.deepEqual(settingsChanges({ ...base, mailSwipeRight: 'flag' }, base), [{ event: 'setting_changed', props: { setting: 'mailSwipeRight', value: 'default' } }])
})

test('Senden verzögern: Sekunden als geänderte Einstellung, der Standard zählt nicht als Änderung', () => {
  const base = { theme: 'system', notifications: true, notificationSound: true, showMessagePreview: true, runAllAccounts: false, compactChatList: false } as const
  assert.deepEqual(settingsChanges(base, { ...base, mailSendDelay: 0 }), [{ event: 'setting_changed', props: { setting: 'mailSendDelay', value: 0 } }])
  assert.deepEqual(settingsChanges(base, { ...base, mailSendDelay: 30 }), [])
  // Eigene Dauer über der Grenze zählt mit dem Wert, den die App nimmt
  assert.deepEqual(settingsChanges(base, { ...base, mailSendDelay: 5000 }), [{ event: 'setting_changed', props: { setting: 'mailSendDelay', value: 600 } }])
})

test('Netzwerkabbrüche von Chromium erkennt die App am Code, andere Fehler nicht', () => {
  assert.equal(networkErrorCode(new Error('net::ERR_NETWORK_CHANGED')), 'ERR_NETWORK_CHANGED')
  assert.equal(networkErrorCode(new Error('net::ERR_INTERNET_DISCONNECTED')), 'ERR_INTERNET_DISCONNECTED')
  assert.equal(networkErrorCode(new TypeError('net::ERR_TIMED_OUT at foo')), 'ERR_TIMED_OUT')
  assert.equal(networkErrorCode(new Error('chatsvc 404')), undefined)
  assert.equal(networkErrorCode(new Error('Fehler: net::ERR_FAILED')), undefined)
  assert.equal(networkErrorCode('net::ERR_NETWORK_CHANGED'), undefined)
  assert.equal(networkErrorCode(undefined), undefined)
})

test('Meldungen für die Person sind erwartete Fehler, auch nach dem Feld wie bei ToolError', () => {
  const e = new ExpectedError('Die Datei ist größer als 250 MB. Öffne sie im Browser.')
  assert.ok(e instanceof Error)
  assert.equal(e.message, 'Die Datei ist größer als 250 MB. Öffne sie im Browser.')
  assert.equal(isExpectedError(e), true)
  assert.equal(isExpectedError(Object.assign(new Error('x'), { expected: true })), true)
  assert.equal(isExpectedError(new Error('x')), false)
  assert.equal(isExpectedError(null), false)
})
