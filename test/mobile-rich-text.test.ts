import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blocksText, decodeEntities, emojiOnly, parseRichText } from '../apps/mobile/src/logic/rich-text.ts'

test('Absätze mit fett, kursiv, Links und Erwähnungen', () => {
  const blocks = parseRichText('<p>Hallo <b>Welt</b> &amp; <a href="https://example.com">Link</a> <span itemtype="http://schema.skype.com/Mention" itemid="0">Erika</span></p><p><i>zwei</i></p>')
  assert.equal(blocks.length, 2)
  const first = blocks[0]
  assert.equal(first.kind, 'text')
  if (first.kind !== 'text') return
  assert.deepEqual(first.runs, [
    { text: 'Hallo ' },
    { text: 'Welt', b: true },
    { text: ' & ' },
    { text: 'Link', href: 'https://example.com' },
    { text: ' ' },
    { text: 'Erika', mention: '0' }
  ])
  assert.equal(blocksText(blocks), 'Hallo Welt & Link Erika\nzwei')
})

test('Listen, Zitate, Bilder und Emojis; Skripte und javascript:-Links fallen weg', () => {
  const blocks = parseRichText(
    '<blockquote><p>alt</p></blockquote><ul><li><p>eins</p></li><li>zwei</li></ul><ol><li>a</li></ol><img src="https://img/1.png" width="200" height="100"><img itemtype="http://schema.skype.com/Emoji" alt="😀"><script>alert(1)</script><a href="javascript:alert(1)">x</a>'
  )
  const view = blocks.map((b) => (b.kind === 'image' ? `img:${b.src}:${b.width}x${b.height}` : `${b.quote ? '>' : ''}${b.bullet ?? ''}${b.runs.map((r) => `${r.text}${r.href ? '[link]' : ''}`).join('')}`))
  assert.deepEqual(view, ['>alt', '•eins', '•zwei', '1.a', 'img:https://img/1.png:200x100', '😀x'])
})

test('Entitäten und Emoji-Nachrichten', () => {
  assert.equal(decodeEntities('&lt;b&gt; &#228; &#x1F600; &nbsp;'), '<b> ä 😀 \u00a0')
  assert.equal(emojiOnly('😀👍'), true)
  assert.equal(emojiOnly('👍🏻'), true)
  assert.equal(emojiOnly('ok 👍'), false)
  assert.equal(emojiOnly('😀😀😀😀'), false)
})
