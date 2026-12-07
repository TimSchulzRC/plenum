import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eventBodyText, htmlToText } from '../src/shared/event-body.ts'
import { advanceHorizon, isActivityRead } from '../src/shared/activity-read.ts'

test('Einladung aus Graph: HTML wird Klartext, Links bleiben erhalten', () => {
  const html =
    '<html><head><style>p{margin:0}</style></head><body><div>Hallo Sebastian,</div>\n<div><br></div>' +
    '<p>Zoom-Meeting beitreten<br>\n<a href="https://us02web.zoom.us/j/8123?pwd=abc&amp;x=1">https://us02web.zoom.us/j/8123?pwd=abc&amp;x=1</a></p>' +
    '<p><a href="https://teams.microsoft.com/l/meetup-join/19%3a">Klicken Sie hier, um teilzunehmen</a></p>' +
    '<p>Meeting-ID: 812&nbsp;3</p><p>________________________________</p></body></html>'
  const text = eventBodyText({ body: { contentType: 'html', content: html } })
  assert.equal(
    text,
    'Hallo Sebastian,\n\nZoom-Meeting beitreten\nhttps://us02web.zoom.us/j/8123?pwd=abc&x=1\n\n' +
      'Klicken Sie hier, um teilzunehmen (https://teams.microsoft.com/l/meetup-join/19%3a)\n\nMeeting-ID: 812 3'
  )
})

test('Einladungstext aus Outlook, als Text oder fehlend', () => {
  assert.equal(eventBodyText({ Body: { ContentType: 'Text', Content: 'Link: https://meet.google.com/abc\r\n\r\n\r\n\r\nBis dann' } }), 'Link: https://meet.google.com/abc\n\nBis dann')
  assert.equal(eventBodyText({ body: '' }), undefined)
  assert.equal(eventBodyText({ bodyPreview: 'Kurz' }), 'Kurz')
  assert.equal(eventBodyText(undefined), undefined)
})

test('Links ohne http und Sonderzeichen im HTML', () => {
  assert.equal(htmlToText('<a href="mailto:a@b.de">Mail</a> &auml;&#252;&#x00DF;'), 'Mail äüß')
})

test('Aktivität: einzeln gelesen, Horizont rückt nur über lückenlos Gelesenes', () => {
  const ids = ['105', '101', '103', '102']
  const read = new Set<string>(['102'])
  assert.equal(isActivityRead('100', 100, read), true)
  assert.equal(isActivityRead('102', 100, read), true)
  assert.equal(isActivityRead('101', 100, read), false)
  // 101 ist noch ungelesen: Der Horizont bleibt
  assert.equal(advanceHorizon(ids, 100, read), 100)
  read.add('101')
  assert.equal(advanceHorizon(ids, 100, read), 102)
  read.add('105')
  assert.equal(advanceHorizon(ids, 100, read), 102)
  read.add('103')
  assert.equal(advanceHorizon(ids, 100, read), 105)
})
