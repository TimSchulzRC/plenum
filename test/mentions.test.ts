import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mapChatsvcMessage } from '../src/main/engine/parse.ts'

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
