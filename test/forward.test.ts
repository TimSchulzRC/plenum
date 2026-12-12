import assert from 'node:assert/strict'
import { test } from 'node:test'
import { forwardBody, forwardCommentHtml, forwardError, parseForwardContext } from '../src/main/engine/forward.ts'
import { mapChatsvcMessage } from '../src/main/engine/parse.ts'

test('Weiterleiten: Aufbau wie der MessageForwardJob der Teams-Web-App', () => {
  const body = forwardBody('19:ziel@thread.v2', '1796397469671', 'Schau mal\n<b>hier</b>', { clientMessageId: '123', displayName: 'Ich' })
  assert.deepEqual(body, {
    targetThreadIds: ['19:ziel@thread.v2'],
    messageIds: ['1796397469671'],
    additionalMessage: {
      content: '<p>Schau mal</p><p>&lt;b&gt;hier&lt;/b&gt;</p>',
      messagetype: 'RichText/Html',
      contenttype: 'text',
      clientmessageid: '123',
      imdisplayname: 'Ich',
      properties: { formatVariant: 'TEAMS' }
    },
    templateId: 'basic_forward_message_template'
  })
})

test('Weiterleiten ohne eigenen Text schickt leeren Inhalt', () => {
  assert.equal(forwardCommentHtml('  \n '), '')
  assert.equal(forwardCommentHtml('a\n\nb'), '<p>a</p><p>&nbsp;</p><p>b</p>')
})

test('Antwort des Chat-Service: Fehler je Ziel erkennen', () => {
  assert.equal(forwardError([{ statusCode: 201, messageId: '1', error: null }]), undefined)
  assert.equal(forwardError([{ statusCode: 403, error: { code: 'Forbidden' } }]), '403: Forbidden')
  assert.equal(forwardError([{ statusCode: 201, error: 'kaputt' }]), '201: kaputt')
  assert.equal(forwardError({}), '?')
})

test('originalMessageContext als Objekt oder JSON-Text', () => {
  const ctx = {
    originalSender: '8:orgid:a',
    originalSentTime: '2026-12-10T09:30:00.000Z',
    messageId: 1796397469671,
    originalThreadId: '19:quelle@thread.v2',
    threadType: 'chat',
    messageType: 'RichText/Html'
  }
  const want = { from: '8:orgid:a', time: Date.parse('2026-12-10T09:30:00.000Z'), messageId: '1796397469671', threadId: '19:quelle@thread.v2' }
  assert.deepEqual(parseForwardContext(ctx), want)
  assert.deepEqual(parseForwardContext(JSON.stringify(ctx)), want)
  assert.equal(parseForwardContext('kein json'), undefined)
  assert.equal(parseForwardContext({ messageId: 1 }), undefined)
})

test('Empfangene weitergeleitete Nachricht trägt Absender und Zeit des Originals', () => {
  const raw = {
    id: '1796400000000',
    messagetype: 'RichText/Html',
    from: 'https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8:orgid:b',
    imdisplayname: 'Bea',
    content: '<blockquote itemtype="http://schema.skype.com/Forward">\r\n<p>Hallo</p>\r\n</blockquote>',
    properties: {
      forwardTemplateId: 'basic_forward_message_template',
      originalMessageContext: { originalSender: '8:orgid:a', originalSentTime: '2026-12-10T09:30:00.000Z', messageId: 1796397469671, originalThreadId: '19:q@thread.v2' }
    },
    originalarrivaltime: '2026-12-11T10:00:00.000Z'
  }
  const msg = mapChatsvcMessage(raw, '8:orgid:me', (mri) => (mri === '8:orgid:a' ? 'Anna' : undefined))
  assert.deepEqual(msg.forwarded, { from: '8:orgid:a', fromName: 'Anna', time: Date.parse('2026-12-10T09:30:00.000Z') })
  assert.equal(msg.text.trim(), 'Hallo')
  const plain = mapChatsvcMessage({ ...raw, properties: {} }, '8:orgid:me', () => undefined)
  assert.equal(plain.forwarded, undefined)
})
