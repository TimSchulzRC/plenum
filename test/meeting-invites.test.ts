import assert from 'node:assert/strict'
import { test } from 'node:test'
import { meetingSubject } from '../src/shared/attendees.ts'
import { isMeetingRequest, mailEventUrl } from '../src/main/engine/mail.ts'
import { mapActivity } from '../src/main/engine/parse.ts'
import { findMeetingEvent } from '../src/renderer/src/lib/calendar.ts'

process.env.TZ = 'Europe/Berlin'

test('Betreff ohne Vorsilbe für Absagen und Änderungen', () => {
  assert.equal(meetingSubject('Abgesagt: Status Themen'), 'Status Themen')
  assert.equal(meetingSubject('Canceled:  Kickoff'), 'Kickoff')
  assert.equal(meetingSubject('Jahresgespräch'), 'Jahresgespräch')
})

test('Einladungs-Mails erkennen', () => {
  assert.equal(isMeetingRequest({ '@odata.type': '#microsoft.graph.eventMessageRequest' }), true)
  // Absagen kommen als eventMessage, Antworten zeigen keine Karte
  assert.equal(isMeetingRequest({ '@odata.type': '#microsoft.graph.eventMessage' }), true)
  assert.equal(isMeetingRequest({ '@odata.type': '#microsoft.graph.eventMessageResponse' }), false)
  assert.equal(isMeetingRequest({ '@odata.type': '#Microsoft.OutlookServices.EventMessage' }), true)
  assert.equal(isMeetingRequest({ '@odata.type': '#microsoft.graph.message' }), false)
  assert.equal(isMeetingRequest({ subject: 'Hallo' }), false)
})

test('Termin zur Mail: über $expand auf das eventMessage', () => {
  assert.match(mailEventUrl('graph', 'A=B'), /\/me\/messages\/A%3DB\?\$select=id&\$expand=microsoft\.graph\.eventMessage\/event$/)
  assert.match(mailEventUrl('outlook', 'X'), /^https:\/\/outlook\.office\.com\/api\/v2\.0\/me\/messages\/X\?\$select=Id&\$expand=Microsoft\.OutlookServices\.EventMessage\/Event$/)
})

const feed = (sub: string, preview: string) => ({
  id: '1796',
  properties: {
    activity: JSON.stringify({
      activityType: 'msGraph',
      activitySubtype: sub,
      activityTimestamp: '2026-12-08T16:35:29Z',
      sourceUserImDisplayName: 'Example, Alex',
      messagePreview: preview,
      activityContext: { location: '<DateTimeRange><StartDateTime>2026-12-16T10:00:00Z</StartDateTime><EndDateTime>2026-12-16T11:00:00Z</EndDateTime></DateTimeRange>' }
    })
  }
})

test('Besprechungshinweis im Feed: Betreff, Zeitraum und Absage', () => {
  const it = mapActivity(feed('meetingUpdated', 'Jahresgespräch'), () => undefined)!
  assert.equal(it.type, 'meeting')
  assert.deepEqual(it.meeting, { subject: 'Jahresgespräch', start: Date.UTC(2026, 11, 16, 10), end: Date.UTC(2026, 11, 16, 11), cancelled: false })
  const gone = mapActivity(feed('meetingUpdated', 'Abgesagt: Status Themen'), () => undefined)!
  assert.equal(gone.meeting?.cancelled, true)
  assert.equal(gone.meeting?.subject, 'Status Themen')
  assert.equal(gone.title, 'hat eine Besprechung abgesagt')
  assert.equal(mapActivity(feed('meetingCancelled', 'Kickoff'), () => undefined)!.meeting?.cancelled, true)
  // Andere Graph-Hinweise (etwa Meeting Recaps) bleiben, wie sie sind
  assert.equal(mapActivity(feed('recap', 'KI-Notizen'), () => undefined)!.meeting, undefined)
})

test('Hinweis aus dem Feed findet den Termin im Kalender', () => {
  const at = Date.UTC(2026, 11, 16, 10)
  const events = [
    { id: 'a', subject: 'Blocker', start: at, end: at + 3_600_000 },
    { id: 'b', subject: 'Jahresgespräch', start: at, end: at + 3_600_000 },
    { id: 'c', subject: 'Später', start: at + 7_200_000, end: at + 9_000_000 }
  ]
  assert.equal(findMeetingEvent(events, { subject: 'Jahresgespräch', start: at, end: at + 3_600_000 })?.id, 'b')
  // Abgesagt im Kalender: Exchange setzt die Vorsilbe in den Betreff
  assert.equal(findMeetingEvent([{ id: 'd', subject: 'Abgesagt: Kickoff', start: at, end: at + 1 }, events[0]], { subject: 'Kickoff', start: at })?.id, 'd')
  // Nur die Zeit reicht nicht: sonst ginge die Antwort an einen anderen Termin im selben Zeitraum
  assert.equal(findMeetingEvent([events[0]], { subject: 'Jahresgespräch', start: at, end: at + 3_600_000 }), undefined)
  // Zwei passende Termine: keiner, statt zu raten
  assert.equal(findMeetingEvent([events[1], { ...events[1], id: 'e', start: at - 30_000 }], { subject: 'Jahresgespräch', start: at, end: at + 3_600_000 }), undefined)
  assert.equal(findMeetingEvent(events, { subject: 'Nichts', start: at + 60_000 * 30 }), undefined)
})
