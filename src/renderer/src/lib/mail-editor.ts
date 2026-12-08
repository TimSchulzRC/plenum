import DOMPurify from 'dompurify'

// HTML für den Text einer Mail: was ins Feld eingefügt wird und was davon rausgeht. Erlaubt ist die
// Auszeichnung, die die Leiste auch setzen kann, dazu Überschriften, Zitate, Code und Tabellen, wie sie
// Chatbots liefern. Farben, Schriften und Klassen der Quelle fallen weg, der Text sieht aus wie getippt.

const TAGS = [
  'a', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'code', 'pre', 'br', 'div', 'p', 'span',
  'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'hr', 'sub', 'sup',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td'
]
const BLOCKS = new Set(['P', 'DIV', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR'])
// Nach diesen Blöcken kommt eine Leerzeile, wenn noch etwas folgt: Absätze sind im Editor Zeilen
const SPACED = new Set(['P', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'TABLE'])

const doc = () => document.implementation.createHTMLDocument('')

function wrap(el: Element, tag: string): void {
  const w = el.ownerDocument.createElement(tag)
  w.append(...el.childNodes)
  el.append(w)
}

function unwrap(el: Element): void {
  el.replaceWith(...el.childNodes)
}

function rename(el: Element, tag: string): Element {
  const n = el.ownerDocument.createElement(tag)
  n.append(...el.childNodes)
  el.replaceWith(n)
  return n
}

// Fett, kursiv und Co. aus Stilen als Tags: Google Docs und Word zeichnen so aus. Ein <b> mit
// font-weight: normal (Google Docs legt alles in eines) ist nicht fett.
function stylesToTags(root: Element): void {
  for (const el of [...root.querySelectorAll<HTMLElement>('[style]')].reverse()) {
    const s = el.style
    const weight = s.fontWeight
    const bold = weight === 'bold' || weight === 'bolder' || Number(weight) >= 600
    const normal = weight === 'normal' || (Number(weight) > 0 && Number(weight) < 600)
    const deco = `${s.textDecoration} ${s.textDecorationLine}`
    if (bold && !/^(B|STRONG|H\d|TH)$/.test(el.tagName)) wrap(el, 'b')
    if (s.fontStyle === 'italic' && el.tagName !== 'I' && el.tagName !== 'EM') wrap(el, 'i')
    if (/underline/.test(deco) && el.tagName !== 'U' && el.tagName !== 'A') wrap(el, 'u')
    if (/line-through/.test(deco) && !/^(S|STRIKE|DEL)$/.test(el.tagName)) wrap(el, 's')
    if (normal && (el.tagName === 'B' || el.tagName === 'STRONG')) unwrap(el)
  }
}

const blank = (n: Node | null) => !!n && n.nodeType === Node.TEXT_NODE && !n.textContent?.trim()

// Absätze als Zeilen mit Leerzeile danach, Leerraum zwischen Blöcken weg
function linesFromBlocks(root: Element): void {
  for (const el of [...root.querySelectorAll('*')]) {
    if (!BLOCKS.has(el.tagName) && el.tagName !== 'LI' && !/^(TABLE|THEAD|TBODY|TFOOT|TR)$/.test(el.tagName)) continue
    for (const c of [...el.childNodes]) {
      // Nur Leerraum, der Blöcke voneinander trennt (Zeilenumbrüche im Quelltext)
      if (blank(c) && (c.previousSibling === null || c.nextSibling === null || BLOCKS.has(c.previousSibling.nodeName) || BLOCKS.has(c.nextSibling.nodeName))) c.remove()
    }
  }
  for (const c of [...root.childNodes]) if (blank(c) && (BLOCKS.has(c.previousSibling?.nodeName ?? '') || BLOCKS.has(c.nextSibling?.nodeName ?? '') || !c.previousSibling || !c.nextSibling)) c.remove()
  for (const el of [...root.querySelectorAll('p,ul,ol,h1,h2,h3,h4,h5,h6,blockquote,pre,table')]) {
    // Nicht in Listen und Tabellen: Absätze in einem Listenpunkt bekommen keine Leerzeile
    const inner = !!el.parentElement?.closest('li,td,th')
    const line = el.tagName === 'P' ? rename(el, 'div') : el
    if (inner || !SPACED.has(el.tagName)) continue
    let next = line.nextSibling
    while (blank(next)) next = next!.nextSibling
    if (next && next.nodeName !== 'BR' && !(next.nodeName === 'DIV' && next.textContent === '' && next.firstChild?.nodeName === 'BR')) {
      const gap = line.ownerDocument.createElement('div')
      gap.append(line.ownerDocument.createElement('br'))
      line.after(gap)
    }
  }
}

// Eingefügtes HTML (aus dem Browser, Word, einem Chatbot oder einer Markdown-Umwandlung) für den Editor
export function pastedMailHtml(html: string): string {
  const div = doc().createElement('div')
  div.innerHTML = DOMPurify.sanitize(html, { ALLOWED_TAGS: TAGS, ALLOWED_ATTR: ['href', 'style', 'colspan', 'rowspan', 'start'] })
  stylesToTags(div)
  for (const el of div.querySelectorAll('[style]')) el.removeAttribute('style')
  for (const el of [...div.querySelectorAll('span')]) unwrap(el)
  // Links nur ins Netz und an Mailadressen. target und rel setzt ein globaler Hook von DOMPurify (lib/html.ts).
  for (const a of [...div.querySelectorAll('a')]) {
    if (!/^(https?:|mailto:)/i.test(a.getAttribute('href') ?? '')) unwrap(a)
    a.removeAttribute('target')
    a.removeAttribute('rel')
  }
  linesFromBlocks(div)
  // Leere Zeilen am Ende weg
  const trailing = (n: ChildNode | null) => !!n && (n.nodeName === 'BR' || blank(n) || (n.nodeName === 'DIV' && !n.textContent?.trim()))
  while (trailing(div.lastChild)) div.lastChild!.remove()
  return div.innerHTML
}

// Enthält das HTML Auszeichnung, die beim Einfügen zählt? Sonst ist der Klartext daneben die bessere Quelle.
export function hasFormatting(html: string): boolean {
  const div = doc().createElement('div')
  div.innerHTML = DOMPurify.sanitize(html, { ALLOWED_TAGS: TAGS, ALLOWED_ATTR: ['href', 'style'] })
  if (div.querySelector('b,strong,i,em,u,s,strike,del,code,pre,ul,ol,h1,h2,h3,h4,h5,h6,blockquote,table,a[href]')) return true
  return [...div.querySelectorAll<HTMLElement>('[style]')].some((el) => {
    const w = el.style.fontWeight
    return w === 'bold' || Number(w) >= 600 || el.style.fontStyle === 'italic' || /underline|line-through/.test(el.style.textDecoration)
  })
}

// Was der Editor beim Tippen erzeugt, für die Mail: ohne Stile, die Chromium beim Einfügen und Formatieren
// mitgibt (Schrift und Größe des Felds), aber mit festen Abständen für Listen, Überschriften und Tabellen,
// damit die Mail bei Outlook und Co. so aussieht wie im Feld.
export function mailHtmlForSend(html: string): string {
  const div = doc().createElement('div')
  div.innerHTML = DOMPurify.sanitize(html, { ALLOWED_TAGS: [...TAGS, 'font'], ALLOWED_ATTR: ['href', 'style', 'colspan', 'rowspan', 'start'] })
  for (const el of [...div.querySelectorAll<HTMLElement>('[style]')]) {
    // Einzug aus der Leiste: <blockquote style="margin: 0 0 0 40px; …">
    const indent = el.tagName === 'BLOCKQUOTE' && el.style.marginLeft ? el.style.marginLeft : ''
    el.removeAttribute('style')
    if (indent) el.setAttribute('style', `margin: 0 0 0 ${indent}; border: none; padding: 0`)
  }
  for (const el of [...div.querySelectorAll('span,font')]) unwrap(el)
  for (const a of div.querySelectorAll('a')) {
    a.removeAttribute('target')
    a.removeAttribute('rel')
  }
  const style = (sel: string, css: string) => {
    for (const el of div.querySelectorAll(sel)) if (!el.hasAttribute('style')) el.setAttribute('style', css)
  }
  style('ul,ol', 'margin-top: 0; margin-bottom: 0')
  style('p', 'margin: 0')
  style('h1', 'margin: 0; font-size: 16pt')
  style('h2', 'margin: 0; font-size: 14pt')
  style('h3', 'margin: 0; font-size: 12pt')
  style('h4,h5,h6', 'margin: 0; font-size: 11pt')
  style('blockquote', 'margin: 0 0 0 4px; padding-left: 10px; border-left: 3px solid #c8c8c8; color: #555')
  style('pre', 'margin: 0; padding: 8px; background: #f5f5f5; font-family: Consolas, Menlo, monospace; font-size: 10pt; white-space: pre-wrap')
  style('code', 'font-family: Consolas, Menlo, monospace; font-size: 10pt')
  style('table', 'border-collapse: collapse')
  style('th,td', 'border: 1px solid #c8c8c8; padding: 4px 8px; text-align: left; vertical-align: top')
  return div.innerHTML
}
