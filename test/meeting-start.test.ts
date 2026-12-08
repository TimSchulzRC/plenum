import assert from 'node:assert/strict'
import { test } from 'node:test'
import { meetingStart } from '../src/main/engine/parse.ts'
import { LiveNotifications } from '../src/main/live-notifications.ts'

test('erkennt „Besprechung gestartet“ mit Kennung und Name aus dem Ereignis', () => {
  const raw = {
    messagetype: 'Event/Call',
    from: 'https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8:orgid:aaa',
    content: '<partlist type="started" alt =""><part identity="8:orgid:bbb"><name>Anna &amp; Co</name></part></partlist>'
  }
  assert.deepEqual(meetingStart(raw), { mri: '8:orgid:bbb', name: 'Anna & Co' })
})

test('ohne Teilnehmer gilt der Absender, Ende und andere Nachrichten zählen nicht', () => {
  const from = 'https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8:orgid:aaa'
  assert.deepEqual(meetingStart({ messagetype: 'Event/Call', from, imdisplayname: 'Anna', content: '<partlist type="started" alt=""></partlist>' }), {
    mri: '8:orgid:aaa',
    name: 'Anna'
  })
  assert.equal(meetingStart({ messagetype: 'Event/Call', from, content: '<partlist type="ended" alt=""><part identity="8:orgid:bbb"><duration>60</duration></part></partlist>' }), undefined)
  assert.equal(meetingStart({ messagetype: 'RichText/Html', from, content: '<partlist type="started">' }), undefined)
  assert.equal(meetingStart(undefined), undefined)
})

test('neue Mitteilung zu einem Termin schließt die ältere', () => {
  const closed: string[] = []
  const item = (name: string) => ({ close: () => closed.push(name) })
  const live = new LiveNotifications<{ close(): void }>()
  live.add(item('vorher'), { accountId: 'a', conversationId: 'termin', kind: 'event' })
  live.add(item('chat'), { accountId: 'a', conversationId: 'termin', kind: 'chat' })
  live.closeWhere((k) => k.kind === 'event' && k.conversationId === 'termin')
  assert.deepEqual(closed, ['vorher'])
  assert.equal(live.size, 1)
})
