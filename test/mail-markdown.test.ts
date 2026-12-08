import assert from 'node:assert/strict'
import { test } from 'node:test'
import { looksLikeMarkdown, markdownToMailHtml } from '../src/renderer/src/lib/mail-markdown.ts'

const CHATBOT = `Hi Kim,

**#38:** An dem Prozess liegt es nicht.
Ihr bekommt aber in jedem Fall eine Fehlermail.

Von den 8 Rechnungen sind auf Test noch 7 offen.

**#39:** Nehme ich auf.

Viele Grüße
Alex`

test('Antwort aus einem Chatbot: Fett wird Formatierung, Absätze werden Zeilen mit Leerzeile', () => {
  assert.equal(looksLikeMarkdown(CHATBOT), true)
  assert.equal(
    markdownToMailHtml(CHATBOT),
    '<div>Hi Kim,</div><div><br></div>' +
      '<div><strong>#38:</strong> An dem Prozess liegt es nicht.<br>Ihr bekommt aber in jedem Fall eine Fehlermail.</div><div><br></div>' +
      '<div>Von den 8 Rechnungen sind auf Test noch 7 offen.</div><div><br></div>' +
      '<div><strong>#39:</strong> Nehme ich auf.</div><div><br></div>' +
      '<div>Viele Grüße<br>Alex</div>'
  )
})

test('Listen, Überschriften, Links und Tabellen', () => {
  const html = markdownToMailHtml('## Stand\nOffen:\n- eins\n- *zwei*\n\n1. erst\n2. dann\n\n[Ticket](https://example.com/1)\n\n| A | B |\n|---|---|\n| 1 | 2 |')
  assert.match(html, /^<h2>Stand<\/h2><div>Offen:<\/div><ul><li>eins<\/li><li><em>zwei<\/em><\/li><\/ul>/)
  assert.match(html, /<ol><li>erst<\/li><li>dann<\/li><\/ol>/)
  assert.match(html, /<a href="https:\/\/example\.com\/1">Ticket<\/a>/)
  assert.match(html, /<table><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead><tbody><tr><td>1<\/td><td>2<\/td><\/tr><\/tbody><\/table>$/)
})

test('HTML im Markdown bleibt Text', () => {
  assert.equal(markdownToMailHtml('**Hinweis:** <img src=x onerror=alert(1)>'), '<div><strong>Hinweis:</strong> &lt;img src=x onerror=alert(1)&gt;</div>')
})

test('Mehrere Leerzeilen bleiben, Windows-Zeilenenden auch', () => {
  assert.equal(markdownToMailHtml('**a**\r\n\r\n\r\nb'), '<div><strong>a</strong></div><div><br></div><div><br></div><div>b</div>')
})

test('Normaler Text ist kein Markdown und bleibt beim Einfügen Text', () => {
  for (const text of [
    'Hallo Tim,\n\nkurze Frage: Passt 3*4 = 12? Schreib an kim_beispiel@example.com.\n\nGruß',
    'Preis: 5 * 3 Stück',
    'Siehe Anlage (Seite 2)',
    'Datei kim_beispiel_2.pdf und var_name',
    'Termin 1.12. um 10 Uhr'
  ]) {
    assert.equal(looksLikeMarkdown(text), false, text)
  }
  for (const text of ['- Punkt', '1. Punkt', '# Titel', 'a `code` b', '*kursiv*', '_kursiv_', '> Zitat', '~~weg~~', '[x](https://example.com)']) {
    assert.equal(looksLikeMarkdown(text), true, text)
  }
})
