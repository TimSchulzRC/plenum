import assert from 'node:assert/strict'
import { test } from 'node:test'
import { giphyRequest, parseGiphys } from '../src/main/engine/giphy.ts'
import { gifHtml } from '../src/renderer/src/lib/gif.ts'

const grid = (...items: unknown[]) => ({ result: [{ templateType: 'Grid', result: items }], commandId: 'giphy' })

const item = (composeValue: string, fields: Record<string, string>) => ({
  composeType: 'image',
  composeValue,
  fieldValues: Object.entries(fields).map(([fieldName, fieldValue]) => ({ fieldName, fieldValue }))
})

test('Anfrage wie der GIF-Knopf von Teams', () => {
  assert.deepEqual(giphyRequest('katze', 'de'), [
    { name: 'query', value: 'katze' },
    { name: 'rating', value: 'g' },
    { name: 'limit', value: '27' },
    { name: 'lang', value: 'de' }
  ])
})

test('Antwort wird zu GIFs mit Vorschau, Größe und Titel', () => {
  const gifs = parseGiphys(
    grid(
      item('https://media4.giphy.com/media/abc/giphy.gif', {
        title: 'Cat GIF',
        width: '480',
        height: '270',
        previewImage: 'https://media4.giphy.com/media/abc/giphy-preview.gif',
        previewImageFW: 'https://media4.giphy.com/media/abc/200w.gif'
      }),
      item('https://media1.giphy.com/media/def/giphy.gif', { width: '200', height: '200', title: '', previewImage: 'https://media1.giphy.com/media/def/giphy-preview.gif' })
    )
  )
  assert.deepEqual(gifs, [
    { url: 'https://media4.giphy.com/media/abc/giphy.gif', preview: 'https://media4.giphy.com/media/abc/200w.gif', width: 480, height: 270, title: 'Cat GIF' },
    { url: 'https://media1.giphy.com/media/def/giphy.gif', preview: 'https://media1.giphy.com/media/def/giphy-preview.gif', width: 200, height: 200, title: '' }
  ])
})

test('Nur Giphy über https, nur mit Größe', () => {
  const gifs = parseGiphys(
    grid(
      item('http://media.giphy.com/a.gif', { width: '1', height: '1' }),
      item('https://evil.example/giphy.com/a.gif', { width: '1', height: '1' }),
      item('https://giphy.com.evil.example/a.gif', { width: '1', height: '1' }),
      item('javascript:alert(1)', { width: '1', height: '1' }),
      item('https://media.giphy.com/ohne-groesse.gif', {}),
      // Fremde Vorschau fällt auf das GIF selbst zurück
      item('https://media.giphy.com/ok.gif', { width: '10', height: '20', previewImageFW: 'https://evil.example/x.gif' })
    )
  )
  assert.deepEqual(gifs, [{ url: 'https://media.giphy.com/ok.gif', preview: 'https://media.giphy.com/ok.gif', width: 10, height: 20, title: '' }])
  assert.deepEqual(parseGiphys(null), [])
  assert.deepEqual(parseGiphys({ result: 'x' }), [])
  assert.deepEqual(parseGiphys({ result: [] }), [])
})

test('Markup wie Teams: readonly mit Giphy-Typ, höchstens 250 hoch, Attribute maskiert', () => {
  const html = gifHtml({ url: 'https://media.giphy.com/a.gif?x=1&y=2', preview: '', width: 500, height: 500, title: '' }, 'Tom "&" Jerry <GIF>')
  assert.equal(
    html,
    '<readonly title="Tom &quot;&amp;&quot; Jerry &lt;GIF&gt;" aria-label="Tom &quot;&amp;&quot; Jerry &lt;GIF&gt;" contenteditable="false" itemtype="http://schema.skype.com/Giphy">' +
      '<img src="https://media.giphy.com/a.gif?x=1&amp;y=2" width="250" height="250" alt="Tom &quot;&amp;&quot; Jerry &lt;GIF&gt;"></readonly>'
  )
  assert.match(gifHtml({ url: 'https://media.giphy.com/b.gif', preview: '', width: 300, height: 100, title: '' }, 'GIF'), /width="300" height="100"/)
})
