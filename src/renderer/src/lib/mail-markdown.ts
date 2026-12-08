import { Marked, type Token } from 'marked'

// Markdown, wie es Chatbots beim Kopieren als Text liefern, in das HTML des Mail-Editors: Zeilen als <div>,
// Leerzeilen als <div><br></div> (so schreibt auch Outlook im Web), dazu Listen, Überschriften, Tabellen.
// Bereinigt wird danach im Editor (pastedMailHtml), hier entsteht nur das Markup.

// Typische Zeichen, an denen man Markdown erkennt. Ohne sie bleibt eingefügter Text reiner Text,
// sonst würden etwa spitze Klammern oder Backslashes in normalen Mails umgedeutet.
const MARKERS = [
  /\*\*[^*\n]+\*\*/, // **fett**
  /__[^_\n]+__/, // __fett__
  /~~[^~\n]+~~/, // ~~durchgestrichen~~
  /(^|[^\w*])\*[^*\s][^*\n]*\*(?![\w*])/, // *kursiv*
  /(^|[^\w_])_[^_\s][^_\n]*_(?![\w_])/, // _kursiv_, nicht in Wörtern wie kim_beispiel
  /`[^`\n]+`/, // `Code`
  /\[[^\]\n]+\]\([^)\s]+\)/, // [Link](https://…)
  /^#{1,6}[ \t]+\S/m, // # Überschrift
  /^[ \t]*[-*+][ \t]+\S/m, // - Aufzählung
  /^[ \t]*\d{1,3}[.)][ \t]+\S/m, // 1. Nummerierung
  /^>[ \t]?\S/m, // > Zitat
  /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*\|/m, // Tabelle: |---|---|
  /^```/m // Codeblock
]

export function looksLikeMarkdown(text: string): boolean {
  return MARKERS.some((re) => re.test(text))
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const md = new Marked({
  gfm: true,
  // Einfache Zeilenumbrüche bleiben Umbrüche, wie in einer Mail
  breaks: true,
  renderer: {
    // Absätze als Zeilen wie im Editor, der Abstand kommt aus den Leerzeilen
    paragraph({ tokens }) {
      return `<div>${this.parser.parseInline(tokens)}</div>`
    },
    // HTML im Markdown bleibt Text
    html({ text }) {
      return escapeHtml(text)
    }
  }
})

export function markdownToMailHtml(text: string): string {
  const tokens = md.lexer(text.replace(/\r\n?/g, '\n').trim())
  return tokens
    .map((tok: Token) => {
      // Leerzeilen zwischen Blöcken: so viele leere Zeilen, wie im Text standen
      if (tok.type === 'space') return '<div><br></div>'.repeat(Math.max(1, (tok.raw.match(/\n/g)?.length ?? 2) - 1))
      return md.parser([tok]).trim()
    })
    .join('')
    // Zeilenumbrüche zwischen Tags (in Listen und Tabellen) wären im Editor nur leere Textknoten
    .replace(/>\n+</g, '><')
}
