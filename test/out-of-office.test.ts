import assert from 'node:assert/strict'
import { test } from 'node:test'
import { automaticRepliesBody, outOfOfficeProblem, parseAutomaticReplies, parseDateTimeTimeZone } from '../src/main/engine/out-of-office.ts'
import { defaultRange, keepOrReplace, outOfOfficeState, replyHtml, replyText } from '../src/shared/out-of-office.ts'
import type { OutOfOffice } from '../src/shared/types.ts'

process.env.TZ = 'Europe/Berlin'

const base: OutOfOffice = { status: 'scheduled', start: Date.UTC(2026, 11, 9, 14), end: Date.UTC(2026, 11, 10, 7), internalMessage: '<div>Weg</div>', externalMessage: '', externalAudience: 'contactsOnly' }

test('Antwort von Graph und Outlook (camelCase) lesen', () => {
  const graph = parseAutomaticReplies({
    status: 'scheduled',
    externalAudience: 'all',
    scheduledStartDateTime: { dateTime: '2026-12-09T14:00:00.0000000', timeZone: 'UTC' },
    scheduledEndDateTime: { dateTime: '2026-12-10T07:00:00.0000000', timeZone: 'UTC' },
    internalReplyMessage: '<html><body><div>Weg</div></body></html>',
    externalReplyMessage: ''
  })
  assert.equal(graph.status, 'scheduled')
  assert.equal(graph.externalAudience, 'all')
  assert.equal(graph.start, Date.UTC(2026, 11, 9, 14))
  assert.equal(graph.end, Date.UTC(2026, 11, 10, 7))
  const outlook = parseAutomaticReplies({ status: 'AlwaysEnabled', externalAudience: 'ContactsOnly', internalReplyMessage: 'x' })
  assert.equal(outlook.status, 'alwaysEnabled')
  assert.equal(outlook.externalAudience, 'contactsOnly')
  assert.equal(parseAutomaticReplies(undefined).status, 'disabled')
})

test('Zeitzonen: UTC, Windows-Name, IANA, auch zur Sommerzeit', () => {
  assert.equal(parseDateTimeTimeZone({ dateTime: '2026-12-09T15:00:00', timeZone: 'W. Europe Standard Time' }), Date.UTC(2026, 11, 9, 14))
  assert.equal(parseDateTimeTimeZone({ dateTime: '2026-07-09T15:00:00', timeZone: 'Europe/Berlin' }), Date.UTC(2026, 6, 9, 13))
  assert.equal(parseDateTimeTimeZone({ dateTime: '2026-12-09T15:00:00', timeZone: 'Pacific Standard Time' }), Date.UTC(2026, 11, 9, 23))
  assert.equal(parseDateTimeTimeZone({ dateTime: '2026-12-09T15:00:00' }), Date.UTC(2026, 11, 9, 15))
  // Unbekannte Zone: Ortszeit
  assert.equal(parseDateTimeTimeZone({ dateTime: '2026-12-09T15:00:00', timeZone: 'Mars Standard Time' }), new Date(2026, 11, 9, 15).getTime())
  assert.equal(parseDateTimeTimeZone({}), undefined)
})

test('Anfrage: Graph klein, Outlook groß, Zeitraum in UTC nur bei scheduled', () => {
  const g = automaticRepliesBody(base, 'graph').automaticRepliesSetting as Record<string, unknown>
  assert.equal(g.status, 'scheduled')
  assert.equal(g.externalAudience, 'contactsOnly')
  assert.deepEqual(g.scheduledStartDateTime, { dateTime: '2026-12-09T14:00:00', timeZone: 'UTC' })
  const o = automaticRepliesBody(base, 'outlook').automaticRepliesSetting as Record<string, unknown>
  assert.equal(o.status, 'Scheduled')
  assert.equal(o.externalAudience, 'ContactsOnly')
  const off = automaticRepliesBody({ ...base, status: 'disabled' }, 'graph').automaticRepliesSetting as Record<string, unknown>
  assert.equal(off.scheduledStartDateTime, undefined)
})

test('Zustand und Prüfung des Zeitraums', () => {
  const now = Date.UTC(2026, 11, 9, 12)
  assert.equal(outOfOfficeState(base, now), 'planned')
  assert.equal(outOfOfficeState(base, Date.UTC(2026, 11, 9, 15)), 'on')
  assert.equal(outOfOfficeState(base, Date.UTC(2026, 11, 10, 8)), 'expired')
  assert.equal(outOfOfficeState({ ...base, status: 'alwaysEnabled' }, now), 'on')
  assert.equal(outOfOfficeState({ ...base, status: 'disabled' }, now), 'off')
  assert.equal(outOfOfficeProblem(base, now), undefined)
  assert.equal(outOfOfficeProblem({ ...base, end: base.start }, now), 'range')
  assert.equal(outOfOfficeProblem(base, Date.UTC(2026, 11, 11)), 'past')
  assert.equal(outOfOfficeProblem({ ...base, status: 'disabled', end: 0 }, now), undefined)
  // Ohne interne Antwort zeigt Teams den Status nicht
  assert.equal(outOfOfficeProblem({ ...base, status: 'alwaysEnabled', internalMessage: '<div><br></div>' }, now), 'message')
  assert.equal(outOfOfficeProblem({ ...base, status: 'disabled', internalMessage: '' }, now), undefined)
})

test('Nachricht: HTML aus Outlook als Text und zurück, unverändert bleibt das HTML', () => {
  const html = '<html><head><style>p{margin:0}</style></head><body><p>Ich bin im Urlaub &amp; ab&nbsp;Montag zur&uuml;ck.</p><p>In dringenden F&#228;llen: <b>Anna</b><br>Tel. 123</p></body></html>'
  const text = replyText(html)
  assert.equal(text, 'Ich bin im Urlaub & ab Montag zurück.\nIn dringenden Fällen: Anna\nTel. 123')
  assert.equal(keepOrReplace(html, text), html)
  assert.equal(keepOrReplace(html, `${text}\nGruß`), replyHtml(`${text}\nGruß`))
  assert.equal(replyHtml('A <b>\n\nB'), '<div>A &lt;b&gt;</div><div><br></div><div>B</div>')
  assert.equal(replyHtml('  '), '')
  assert.equal(replyText('Nur Text\r\n'), 'Nur Text')
})

test('Vorschlag: ab der nächsten vollen Stunde bis morgen 8 Uhr', () => {
  const r = defaultRange(new Date(2026, 11, 9, 14, 20).getTime())
  assert.equal(r.start, new Date(2026, 11, 9, 15).getTime())
  assert.equal(r.end, new Date(2026, 11, 10, 8).getTime())
})
