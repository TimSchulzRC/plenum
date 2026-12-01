import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mapChatsvcMessage } from '../src/main/engine/parse.ts'
import { outgoingMentions } from '../src/main/engine/mentions.ts'

const raw = (props: Record<string, unknown>) => ({
  id: '1700000000000',
  messagetype: 'RichText/Html',
  from: 'https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8:orgid:b',
  content: '<p><span itemscope="" itemtype="http://schema.skype.com/Mention" itemid="0">Anna</span> hallo</p>',
  properties: props
})

test('properties.mentions ordnet itemid der MRI zu', () => {
  const mentions = JSON.stringify([
    { '@type': 'http://schema.skype.com/Mention', itemid: 0, mri: '8:orgid:a', mentionType: 'person', displayName: 'Anna' },
    { '@type': 'http://schema.skype.com/Mention', itemid: '1', mri: '8:orgid:c', mentionType: 'person', displayName: 'Carl' }
  ])
  const m = mapChatsvcMessage(raw({ mentions }), '8:orgid:me', () => '')
  assert.deepEqual(m.mentions, [
    { id: '0', mri: '8:orgid:a' },
    { id: '1', mri: '8:orgid:c' }
  ])
})

test('ohne properties.mentions bleibt das Feld leer', () => {
  assert.equal(mapChatsvcMessage(raw({}), '8:orgid:me', () => '').mentions, undefined)
  assert.equal(mapChatsvcMessage(raw({ mentions: 'kaputt' }), '8:orgid:me', () => '').mentions, undefined)
})

test('Erwähnungen aus dem Eingabefeld werden zum Teams-Format mit properties.mentions', () => {
  const html =
    '<p>Hallo <span class="mention" contenteditable="false" data-mri="8:orgid:a">Anna Berg</span>&nbsp;und ' +
    '<span class="mention" contenteditable="false" data-mri="8:orgid:c">Diehl, Carl &amp; Co</span>&nbsp;!</p>'
  const out = outgoingMentions(html)
  assert.equal(
    out.html,
    '<p>Hallo <span itemscope="" itemtype="http://schema.skype.com/Mention" itemid="0">Anna Berg</span>&nbsp;und ' +
      '<span itemscope="" itemtype="http://schema.skype.com/Mention" itemid="1">Diehl, Carl &amp; Co</span>&nbsp;!</p>'
  )
  assert.deepEqual(out.entries, [
    { '@type': 'http://schema.skype.com/Mention', itemid: 0, mri: '8:orgid:a', mentionType: 'person', displayName: 'Anna Berg' },
    { '@type': 'http://schema.skype.com/Mention', itemid: 1, mri: '8:orgid:c', mentionType: 'person', displayName: 'Diehl, Carl & Co' }
  ])
  assert.deepEqual(out.mentions, [
    { id: '0', mri: '8:orgid:a' },
    { id: '1', mri: '8:orgid:c' }
  ])
})

test('ohne Erwähnung bleibt das HTML unverändert', () => {
  const out = outgoingMentions('<p>Hallo @Anna</p>')
  assert.equal(out.html, '<p>Hallo @Anna</p>')
  assert.equal(out.entries.length, 0)
})
