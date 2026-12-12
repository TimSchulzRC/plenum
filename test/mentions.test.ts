import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mapChatsvcMessage } from '../src/main/engine/parse.ts'
import { editProperties, mentionMembersThread, outgoingMentions, threadMemberMris } from '../src/main/engine/mentions.ts'
import { editableMentions, matchMentions } from '../src/renderer/src/lib/mentions.ts'

const raw = (props: Record<string, unknown>) => ({
  id: '1700000000000',
  messagetype: 'RichText/Html',
  from: 'https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8:orgid:b',
  content: '<p><span itemscope="" itemtype="http://schema.skype.com/Mention" itemid="0">Anna</span> hallo</p>',
  properties: props
})

test('properties.mentions ordnet itemid der MRI zu', () => {
  const mentions = JSON.stringify([
    { '@type': 'http://schema.skype.com/Mention', itemid: '0', mri: '8:orgid:a', mentionType: 'person', displayName: 'Anna' },
    { '@type': 'http://schema.skype.com/Mention', itemid: '1', mri: '8:orgid:c', mentionType: 'person', displayName: 'Carl' }
  ])
  const m = mapChatsvcMessage(raw({ mentions }), '8:orgid:me', () => '')
  assert.deepEqual(m.mentions, [
    { id: '0', mri: '8:orgid:a', type: 'person' },
    { id: '1', mri: '8:orgid:c', type: 'person' }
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
    '<p>Hallo <span itemtype="http://schema.skype.com/Mention" itemscope="" itemid="0">Anna Berg</span>&nbsp;und ' +
      '<span itemtype="http://schema.skype.com/Mention" itemscope="" itemid="1">Diehl, Carl &amp; Co</span>&nbsp;!</p>'
  )
  assert.deepEqual(out.entries, [
    { '@type': 'http://schema.skype.com/Mention', itemid: '0', mri: '8:orgid:a', mentionType: 'person', displayName: 'Anna Berg' },
    { '@type': 'http://schema.skype.com/Mention', itemid: '1', mri: '8:orgid:c', mentionType: 'person', displayName: 'Diehl, Carl & Co' }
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

test('Bearbeiten: vorhandene Erwähnungen kommen ins Eingabefeld und gehen neu nummeriert zurück', () => {
  const html =
    '<p><span itemtype="http://schema.skype.com/Mention" itemscope="" itemid="0">Projektteam</span>&nbsp;und ' +
    '<span itemtype="http://schema.skype.com/Mention" itemscope="" itemid="1">Anna</span>, ' +
    '<span itemtype="http://schema.skype.com/Mention" itemscope="" itemid="7">Unbekannt</span></p>'
  const editable = editableMentions(html, [
    { id: '0', mri: '19:abc@thread.tacv2', type: 'team' },
    { id: '1', mri: '8:orgid:a', type: 'person' }
  ])
  assert.equal(
    editable,
    '<p><span class="mention" contenteditable="false" data-mri="19:abc@thread.tacv2" data-type="team">Projektteam</span>&nbsp;und ' +
      '<span class="mention" contenteditable="false" data-mri="8:orgid:a">Anna</span>, ' +
      '<span itemtype="http://schema.skype.com/Mention" itemscope="" itemid="7">Unbekannt</span></p>'
  )
  // Neue Erwähnung vorn, die übernommenen bekommen die folgenden itemids
  const out = outgoingMentions('<p><span class="mention" contenteditable="false" data-mri="8:orgid:c">Carl</span>&nbsp;' + editable.slice(3))
  assert.deepEqual(
    out.entries.map((e) => [e.itemid, e.mri, e.mentionType]),
    [
      ['0', '8:orgid:c', 'person'],
      ['1', '19:abc@thread.tacv2', 'team'],
      ['2', '8:orgid:a', 'person']
    ]
  )
})

test('Bearbeiten schickt Wichtigkeit, Betreff und Dateien wieder mit, nicht aber Reaktionen', () => {
  const props = { importance: 'high', subject: 'Betreff', files: '[{"id":"f"}]', links: '[]', emotions: '[]', edittime: '1700000000000', mentions: '[]' }
  assert.deepEqual(editProperties(props), { importance: 'high', subject: 'Betreff', files: '[{"id":"f"}]', links: '[]' })
  assert.deepEqual(editProperties(undefined), {})
})

test('Bearbeiten einer weitergeleiteten Nachricht behält Absender und Zeit des Originals', () => {
  const ctx = { originalSender: '8:orgid:a', originalSentTime: '2026-12-10T09:30:00.000Z', messageId: 1 }
  const props = { forwardTemplateId: 'basic_forward_message_template', originalMessageContext: ctx, languageStamp: 'x' }
  assert.deepEqual(editProperties(props), { forwardTemplateId: 'basic_forward_message_template', originalMessageContext: ctx })
})

test('Kanal: Erwähnbare kommen aus dem Team, bei privaten und geteilten Kanälen aus dem Kanal', () => {
  const ch = (membershipType?: 'standard' | 'private' | 'shared') => ({ id: '19:ch@thread.tacv2', teamId: '19:team@thread.tacv2', displayName: 'X', isGeneral: false, unread: false, membershipType })
  assert.equal(mentionMembersThread('19:team@thread.tacv2', '19:ch@thread.tacv2', ch('standard')), '19:team@thread.tacv2')
  assert.equal(mentionMembersThread('19:team@thread.tacv2', '19:ch@thread.tacv2', undefined), '19:team@thread.tacv2')
  assert.equal(mentionMembersThread('19:team@thread.tacv2', '19:ch@thread.tacv2', ch('private')), '19:ch@thread.tacv2')
  assert.equal(mentionMembersThread('19:team@thread.tacv2', '19:ch@thread.tacv2', ch('shared')), '19:ch@thread.tacv2')
})

test('Mitglieder einer Seite ohne mich und ohne Bots', () => {
  const page = { members: [{ id: '8:orgid:me' }, { id: '8:orgid:a' }, { id: '28:bot' }, { id: '8:orgid:b' }, {}], nextLink: 'x' }
  assert.deepEqual(threadMemberMris(page, '8:orgid:me'), ['8:orgid:a', '8:orgid:b'])
  assert.deepEqual(threadMemberMris(undefined, '8:orgid:me'), [])
})

test('Erwähnen: ohne Suchtext alle, sonst Anfang des Namens oder eines Worts', () => {
  const people = [
    { mri: 'a', displayName: 'Anna Beispiel' },
    { mri: 'b', displayName: 'Probe, Ben' },
    { mri: 'c', displayName: '' }
  ]
  assert.deepEqual(matchMentions(people, '').map((p) => p.mri), ['a', 'b'])
  assert.deepEqual(matchMentions(people, 'bei').map((p) => p.mri), ['a'])
  assert.deepEqual(matchMentions(people, ' ben').map((p) => p.mri), ['b'])
  assert.deepEqual(matchMentions(people, 'nna').map((p) => p.mri), [])
})
