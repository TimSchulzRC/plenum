import assert from 'node:assert/strict'
import { test } from 'node:test'
import { darkenHtml, hasRemoteContent, inlineImages, mailDocument, sanitizeHtml, textToHtml } from '../apps/mobile/src/logic/mail-html.ts'

test('Skripte, Formulare, Ereignisse und javascript: fallen weg', () => {
  const out = sanitizeHtml('<p onclick="x()">Hi<script>alert(1)</script></p><iframe src="https://x"></iframe><a href="javascript:alert(1)">a</a><form><input></form><img src="https://img" onerror="x()"><div style="width:expression(alert(1))">d</div>')
  assert.doesNotMatch(out, /script|iframe|onclick|onerror|javascript:|expression|<form|<input/i)
  assert.match(out, /<p>Hi<\/p>/)
  assert.match(out, /<img src="https:\/\/img" ?\/?>/)
})

test('Klartext mit Links, eingebettete Bilder', () => {
  assert.equal(textToHtml('a < b\nhttps://example.com/x.'), '<div class="plain">a &lt; b\n<a href="https://example.com/x">https://example.com/x</a>.</div>')
  assert.equal(inlineImages('<img src="cid:img1@x">', { 'img1@x': 'data:image/png;base64,AA' }), '<img src="data:image/png;base64,AA">')
  assert.equal(inlineImages('<img src="cid:none">', {}), '<img src="cid:none">')
})

test('Dokument ohne Skripte, nur der Inhalt von body, dunkel mit umgekehrten Farben', () => {
  const doc = mailDocument({ body: '<html><head><style>p{color:#000000}</style></head><body><p style="color:#000000">Hi</p></body></html>', bodyType: 'html', inlineImages: {} }, { dark: true })
  assert.match(doc, /script-src 'none'/)
  assert.match(doc, /<body><p style="[^"]*">Hi<\/p><\/body>/)
  assert.doesNotMatch(doc, /<p style="color:#000000">/)
  const light = mailDocument({ body: 'Zeile', bodyType: 'text', inlineImages: {} }, { dark: false })
  assert.match(light, /<div class="plain">Zeile<\/div>/)
})

test('Dunkler Modus: eigene Dunkel-Regeln der Mail greifen nicht, sonst kehrt die Umrechnung sie wieder um', () => {
  const out = darkenHtml('<style>@media (prefers-color-scheme: dark) { .b { background: #101030 } }</style>')
  assert.doesNotMatch(out, /prefers-color-scheme:\s*dark/)
  assert.match(out, /prefers-color-scheme: none/)
})

test('Bilder aus dem Netz erst nach Erlaubnis, eingebettete immer', () => {
  assert.ok(hasRemoteContent('<img src="https://tracker.example/p.gif">'))
  assert.ok(hasRemoteContent('<td background=//cdn.example/bg.png>'))
  assert.ok(hasRemoteContent('<div style="background:url( \'http://x.example/a.png\')">'))
  assert.ok(!hasRemoteContent('<img src="cid:logo"><img src="data:image/png;base64,AAAA">'))
  const mail = { body: '<img src="https://tracker.example/p.gif">', bodyType: 'html' as const, inlineImages: {} }
  assert.match(mailDocument(mail, { dark: false }), /img-src data: cid:;/)
  assert.match(mailDocument(mail, { dark: false, remote: true }), /img-src data: cid: https: http:;/)
})

test('srcset: jede Angabe zählt, Daten-URLs nicht', () => {
  assert.ok(hasRemoteContent('<img srcset=https://cdn.example/a.png>'))
  assert.ok(hasRemoteContent('<img srcset="data:image/png;base64,AA 1x, https://cdn.example/a@2x.png 2x">'))
  assert.ok(!hasRemoteContent('<img srcset="data:image/png;base64,AB//CD 1x">'))
})

test('srcset: Kommas in Daten-URLs trennen keine Angaben', () => {
  assert.ok(!hasRemoteContent('<img srcset="data:image/svg+xml,<svg>,https://x.example</svg> 1x">'))
  assert.ok(hasRemoteContent('<img srcset="data:image/png;base64,AA 1x,//cdn.example/b.png 2x">'))
})

test('srcset: Zeichenreferenzen zählen wie die Zeichen', () => {
  assert.ok(hasRemoteContent('<img srcset="data:image/png;base64,AA&#32;1x,&#32;https://cdn.example/b.png 2x">'))
})
