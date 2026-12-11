import DOMPurify from 'dompurify'
import { t, tn } from '@shared/i18n'
import type { MailFile, MailMessage, MailThreadFiles } from '@shared/types'
import { splitLinks } from '@shared/meeting-links'
import { darkColor, darkCss, lightColor, lightCss } from './mail-dark'
import { bodyStart, findHeaders, findSignatures, isMe, parseMailDate, partStarts, shortDate, threadParts, type OpenPart, type Person, type SigLine, type SigRange, type ThreadPart } from './mail-signature'
import { matchThreadFiles, type QuotedPart } from './thread-files'

export interface MailDoc {
  html: string
  blocked: number
  // Gefundene Signaturen (Regeln und, falls übergeben, Modell)
  signatures: number
  // Kopfzeilen zitierter Nachrichten („Von / Gesendet / An / Betreff“)
  headers: number
  // Teile des Verlaufs ohne Regel-Treffer, für das Sprachmodell
  unresolved: OpenPart[]
  // Nachrichten im Verlauf
  messages: number
}

// Verlauf als Chat: jede Nachricht eine Sprechblase, eigene rechts, andere links. Signatur und Kopf
// stehen nicht in der Blase, sondern im Pop-up über Name und Uhrzeit.
export interface ChatOptions {
  // eigene Konten: Name und Adresse
  me: Person[]
  // oberste Nachricht: Uhrzeit zur Anzeige und ihr Kopf fürs Pop-up, aus den Angaben der Mail
  topTime: string
  topHeader: string[]
  // Zeitpunkt aus einem zitierten Kopf wie topTime beschriften
  formatTime: (ms: number) => string
  // Eigene Antworten aus dem Verlauf, die nach dieser Mail kamen, älteste zuerst (laterReplies). Sie
  // stehen nicht in der Mail und kommen als eigene Blasen unter den Verlauf, Signatur im Pop-up.
  replies?: ChatReply[]
  // In dieser Sitzung gesendete Antworten, die der Verlauf vom Server noch nicht kennt, älteste zuerst.
  // Sie kommen nach replies.
  // forward: Weiterleitung an diese Empfänger (zur Anzeige)
  sent?: { name: string; text: string; html?: string; time: string; header: string[]; files: number; signature?: string; forward?: string }[]
  // Anhänge je Nachricht: top kam mit dieser Mail, thread mit den übrigen Mails des Verlaufs. Die
  // zitierten Nachrichten bekommen sie über Absender und Sendezeit (matchThreadFiles).
  files?: { top: ChatFile[]; thread: { mail: MailThreadFiles; files: ChatFile[] }[] }
}

// Eigene Antwort aus dem Verlauf: ihr neuer Teil als Mail, Uhrzeit und Kopf fürs Pop-up, Anhänge
export interface ChatReply {
  message: MailInput
  time: string
  header: string[]
  files: ChatFile[]
  // Weiterleitung an diese Empfänger (zur Anzeige)
  forward?: string
}

// Anhang an einer Blase. href öffnet ihn über die Oberfläche (MAIL_FILE_LINK), size ist schon lesbar.
export interface ChatFile {
  name: string
  size: string
  href: string
  image: boolean
}

export interface SignatureOptions {
  // Signaturen einklappen
  hide: boolean
  // Kopfzeilen zitierter Nachrichten einklappen
  hideHeaders?: boolean
  // Vom Sprachmodell gefundene Signaturen (Zeilen wie in unresolved)
  extra?: SigRange[]
  // Als Chat zeigen statt als Mail. hide und hideHeaders gelten dann nicht.
  chat?: ChatOptions
}

// Block-Elemente trennen Zeilen, <br> auch
const BLOCK = new Set(
  'ADDRESS ARTICLE ASIDE BLOCKQUOTE CENTER DD DETAILS DIV DL DT FIELDSET FIGCAPTION FIGURE FOOTER H1 H2 H3 H4 H5 H6 HEADER HR LI MAIN NAV OL P PRE SECTION TABLE TBODY TD TFOOT TH THEAD TR UL'.split(' ')
)

// Signatur, wie Outlook (Web, Mobile), Gmail, Apple Mail und Thunderbird sie markieren
function signatureMarker(el: Element): boolean {
  const id = el.id || ''
  const cls = typeof el.className === 'string' ? el.className : ''
  return (
    /^(?:x_)*(?:signature|applemailsignature|ms-outlook-mobile-signature)$/i.test(id) ||
    /(?:^|\s)(?:x_)*(?:gmail_signature|moz-signature|signature)(?:\s|$)/i.test(cls) ||
    el.getAttribute('data-smartmail') === 'gmail_signature'
  )
}

// Beginn eines zitierten Teils, wie die Clients ihn markieren. Kopfzeilen ohne Markierung
// erkennt partStarts() am Text.
// Outlooks „appendonsend“ steht vor dem Kopf des Zitats, nicht um ihn: Signatur-Dienste auf dem Server
// setzen dort ihre Signatur hinein, sie gehört zur neuen Nachricht. Der Container der zitierten
// Nachricht aus Outlook mobil („mail-editor-reference-message-container“) zählt nur, wenn darin kein
// Kopf steht: Auch dort steht die Signatur eines solchen Dienstes oft über dem Kopf.
const HEADER_TEXT = /\b(?:von|from|de|da)\s*:[\s\S]{1,600}?\b(?:gesendet|sent|datum|date)\s*:/i
function quoteMarker(el: Element): boolean {
  const id = el.id || ''
  const cls = typeof el.className === 'string' ? el.className : ''
  if (/^(?:x_)*mail-editor-reference-message-container$/i.test(id))
    return !el.querySelector('[id$="divrplyfwdmsg" i]') && !HEADER_TEXT.test(el.textContent ?? '')
  return (
    /^(?:x_)*divrplyfwdmsg$/i.test(id) ||
    /(?:^|\s)(?:x_)*(?:gmail_quote|gmail_attr|moz-cite-prefix|yahoo_quoted)(?:\s|$)/i.test(cls) ||
    (el.tagName === 'BLOCKQUOTE' && el.getAttribute('type') === 'cite')
  )
}

type DomLine = SigLine & { first: Node }

// Sichtbare Zeilen der Mail in Reihenfolge, je mit dem ersten Knoten für die Range
function collectLines(root: Element): DomLine[] {
  const out: DomLine[] = []
  let text = ''
  let first: Node | undefined
  let image = false
  // Nummer des äußersten markierten Signatur-Elements, in dem wir gerade sind
  const markers: number[] = []
  let markerSeq = 0
  let boundary = false
  const flush = () => {
    // Unsichtbare Zeichen (Zero-Width-Space, weiches Trennzeichen) zählen nicht als Text: Eine Zeile
    // nur daraus ist leer und unterbricht keinen Signaturblock
    const t = text.replace(/[\u200b-\u200d\ufeff\u00ad]/g, '').replace(/[\u2010\u2011]/g, '-').replace(/\s+/g, ' ').trim()
    if (first && (t || image)) {
      // „-- “ mit Leerzeichen am Ende ist der Signaturtrenner, das Leerzeichen fällt beim Trimmen weg
      const sep = /^[ \t\r\n]*--[ \u00a0]$/.test(text.replace(/[\r\n]+$/, '')) || undefined
      out.push({ text: t, image: image || undefined, first, marker: markers[0], sep, boundary: boundary || undefined })
      boundary = false
    }
    text = ''
    first = undefined
    image = false
  }
  const visit = (node: Node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (!first && child.textContent?.trim()) first = child
        text += child.textContent ?? ''
        continue
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue
      const el = child as Element
      if (el.tagName === 'BR') {
        flush()
        continue
      }
      if (el.tagName === 'IMG') {
        first ??= el
        image = true
        continue
      }
      if (el.tagName === 'STYLE') continue
      const sig = signatureMarker(el)
      const quote = quoteMarker(el)
      const split = BLOCK.has(el.tagName) || sig || quote
      if (split) flush()
      if (quote) boundary = true
      if (sig) markers.push(++markerSeq)
      const before = out.length
      visit(el)
      // Erst die letzte Zeile des Elements abschließen, dann die Markierung beenden
      if (split) flush()
      if (sig) markers.pop()
      // Leere Zitat-Markierung (z. B. ein leeres appendonsend): kein neuer Teil bei der nächsten Zeile
      if (quote && out.length === before) boundary = false
    }
  }
  visit(root)
  flush()
  return out
}

const INLINE = new Set(['A', 'SPAN', 'FONT', 'B', 'STRONG', 'I', 'EM', 'U', 'SMALL', 'BIG', 'SUB', 'SUP'])

// child ist der erste Inhalt von parent (davor höchstens Leerraum)
function startsWith(parent: Node, child: Node): boolean {
  for (let n = parent.firstChild; n && n !== child; n = n.nextSibling) {
    if (n.nodeType === Node.TEXT_NODE && !n.textContent?.trim()) continue
    if (n.nodeType === Node.COMMENT_NODE) continue
    return false
  }
  return true
}

const TABLE_PARTS = new Set(['TR', 'TD', 'TH', 'TBODY', 'THEAD', 'TFOOT', 'CAPTION', 'COLGROUP', 'COL'])

// Schneidet die Signatur durch eine Tabelle (ganze Mail in einer Layout-Tabelle), liegen im
// herausgelösten Stück Zeilen oder Zellen ohne Tabelle. Im iframe würde der Parser sie aus <details>
// herausschieben, die Signatur bliebe sichtbar. Deshalb kommen sie in eine eigene Tabelle.
function wrapTableParts(frag: DocumentFragment): void {
  const doc = frag.ownerDocument
  const kids = [...frag.childNodes]
  const isPart = (n: Node) => n.nodeType === Node.ELEMENT_NODE && TABLE_PARTS.has((n as Element).tagName)
  const blank = (n: Node) => n.nodeType === Node.TEXT_NODE && !n.textContent?.trim()
  let i = 0
  while (i < kids.length) {
    if (!isPart(kids[i])) {
      i++
      continue
    }
    const table = doc.createElement('table')
    let tbody: Element | null = null
    let tr: Element | null = null
    while (i < kids.length && (isPart(kids[i]) || blank(kids[i]))) {
      const el = kids[i++] as Element
      if (!isPart(el)) continue
      if (el.tagName === 'TD' || el.tagName === 'TH') {
        tbody ??= table.appendChild(doc.createElement('tbody'))
        tr ??= tbody.appendChild(doc.createElement('tr'))
        tr.appendChild(el)
      } else if (el.tagName === 'TR') {
        tbody ??= table.appendChild(doc.createElement('tbody'))
        tbody.appendChild(el)
        tr = null
      } else {
        table.appendChild(el)
        tbody = null
        tr = null
      }
    }
    frag.insertBefore(table, kids[i] ?? null)
  }
}

interface Fold {
  start: number
  end: number
  label: string
  // Text der aufgeklappten Zeile, sonst bleibt label
  openLabel?: string
  cls: 'plenum-sig' | 'plenum-head'
}

// Bereiche in <details> packen: zugeklappt, ein Klick auf die Zeile zeigt sie (ohne Skript).
// Von oben nach unten: Das Ende eines Bereichs ist oft der Anfang des nächsten, der dann noch an
// seinem Platz stehen muss.
function wrapFolds(root: Element, lines: DomLine[], folds: Fold[]): void {
  const doc = root.ownerDocument
  for (const r of [...folds].sort((a, b) => a.start - b.start)) {
    // Platzhalter an der Stelle der ersten Zeile, sonst läge der Anfang nach dem Herauslösen eine Ebene
    // höher (bei Tabellen direkt in <tbody>). Beginnt die Zeile ein Inline-Element wie <a>, kommt er davor:
    // <details> in einem <a> setzt der Parser im iframe auseinander. Nur wenn die Zeile das Element beginnt,
    // sonst geriete Text davor mit in den Bereich.
    let first: Node = lines[r.start].first
    while (first.parentNode && first.parentNode !== root && INLINE.has(first.parentNode.nodeName) && startsWith(first.parentNode, first)) first = first.parentNode
    const mark = doc.createElement('span')
    first.parentNode!.insertBefore(mark, first)
    const range = doc.createRange()
    range.setStartAfter(mark)
    if (r.end < lines.length) range.setEndBefore(lines[r.end].first)
    else range.setEnd(root, root.childNodes.length)
    const frag = range.extractContents()
    wrapTableParts(frag)
    const details = doc.createElement('details')
    details.className = r.cls
    const summary = doc.createElement('summary')
    if (r.openLabel) {
      const shown = doc.createElement('span')
      shown.className = 'plenum-closed'
      shown.textContent = r.label
      const open = doc.createElement('span')
      open.className = 'plenum-open'
      open.textContent = r.openLabel
      summary.append(shown, open)
    } else summary.textContent = r.label
    details.append(summary, frag)
    mark.replaceWith(details)
  }
}

// Erster Knoten einer Zeile für eine Schnittstelle: Beginnt die Zeile mit einem Link oder einer
// Formatierung, liegt die Schnittstelle davor (siehe wrapFolds)
function cutBefore(root: Element, line: DomLine): Node {
  let first: Node = line.first
  while (first.parentNode && first.parentNode !== root && INLINE.has(first.parentNode.nodeName) && startsWith(first.parentNode, first)) first = first.parentNode
  return first
}

const BLANK_CHARS = /[\s\u00a0\u200b-\u200d\ufeff]/g
// Eine Tabelle ohne Text und Bild ist leer: Nach dem Herausschneiden der Signatur bleibt oft ihr Gerüst
const KEEP = 'img,video,picture'
// Leerer Absatz, <br>, Trennlinie: am Anfang und Ende einer Blase überflüssig
function blank(n: Node): boolean {
  if (n.nodeType === Node.COMMENT_NODE) return true
  if (n.nodeType === Node.TEXT_NODE) return !n.textContent?.replace(BLANK_CHARS, '')
  if (n.nodeType !== Node.ELEMENT_NODE) return false
  const el = n as Element
  if (el.matches(KEEP) || el.querySelector(KEEP)) return false
  return !el.textContent?.replace(BLANK_CHARS, '')
}
const DIGS = new Set(['DIV', 'P', 'SPAN', 'FONT', 'BLOCKQUOTE', 'SECTION', 'ARTICLE', 'CENTER'])
function trimBlank(node: Node): void {
  while (node.lastChild && blank(node.lastChild)) node.removeChild(node.lastChild)
  while (node.firstChild && blank(node.firstChild)) node.removeChild(node.firstChild)
  // Leere Absätze stecken oft eine Ebene tiefer („<div><p>Text</p><p>&nbsp;</p></div>“)
  const last = node.lastChild
  if (last && DIGS.has(last.nodeName)) trimBlank(last)
  const first = node.firstChild
  if (first && first !== last && DIGS.has(first.nodeName)) trimBlank(first)
}

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// Zeilen eines Kopfes („Von: …“) mit fettem Feldnamen
const headLines = (texts: string[]) =>
  texts.map((t) => {
    const m = t.match(/^([^:]{1,24}):\s*(.*)$/)
    return `<div class="hl">${m ? `<b>${esc(m[1])}:</b> ${esc(m[2])}` : esc(t)}</div>`
  })

// Name oder Uhrzeit mit Pop-up. Das Pop-up hängt per CSS-Ankerpositionierung an seinem Auslöser und
// öffnet nach unten oder oben, je nachdem, wo im iframe mehr Platz ist. Jeder Auslöser braucht dafür
// einen eigenen Ankernamen.
let popSeq = 0
function popTrigger(cls: string, label: string, card: string): string {
  if (!card) return `<div class="${cls}">${label}</div>`
  const id = `--p${++popSeq}`
  return `<div class="${cls} has-pop" tabindex="0" style="anchor-name:${id}">${label}<div class="pop" style="position-anchor:${id}"><div class="card">${card}</div></div></div>`
}

// Eigene Mail ohne eigenen Text (meist eine Weiterleitung ohne Notiz): statt einer leeren Blase eine
// schmale Zeile in der Mitte, Kopf im Pop-up, Anhänge darunter
function noteLine(label: string, header: string[], files: string): string {
  return `<div class="msg note"><div class="meta">${popTrigger('when', esc(label), headLines(header).join(''))}</div>${files}</div>`
}

// Zerlegte Mail für den Chat: Zeilen und Nachrichten (threadParts)
interface ChatSource {
  root: Element
  lines: DomLine[]
  parts: ThreadPart[]
}

// Oberste Nachricht einer Mail: Uhrzeit und Kopf aus den Angaben der Mail, Anhänge
interface ChatTop {
  time: string
  header: string[]
  files: ChatFile[]
}

// Mail in Nachrichten zerschneiden und als Blasen aufbauen, neueste zuerst. Jede Grenze bekommt eine
// Markierung, dann wird zwischen je zwei Markierungen herausgelöst. Kopf und Signatur landen in Pop-ups.
// only: nur die obersten Nachrichten (eigene Antwort: der Rest wäre ein Zitat). mine: immer rechts, ohne
// eigenen Text als schmale Zeile. forward: Weiterleitung an diese Empfänger.
function bubbles(
  { root, lines, parts }: ChatSource,
  chat: ChatOptions,
  top: ChatTop,
  opts: { only?: number; mine?: boolean; forward?: string; thread?: { mail: MailThreadFiles; files: ChatFile[] }[] } = {}
): string[] {
  const doc = root.ownerDocument
  // Der Signaturtrenner „--“ über dem Namen bleibt in der Blase sonst allein stehen
  for (const p of parts) {
    if (!p.signature) continue
    for (let i = Math.max(p.body + 1, p.signature.start - 2); i < p.signature.start; i++) {
      const first = lines[i].first
      if (/^--$/.test(lines[i].text) && first.nodeType === Node.TEXT_NODE && first.textContent?.trim() === '--') first.textContent = ''
    }
  }
  const bounds = new Set<number>()
  for (const p of parts) {
    bounds.add(p.start).add(p.body).add(p.end)
    if (p.signature) bounds.add(p.signature.start).add(p.signature.end)
  }
  const sorted = [...bounds].filter((i) => i > 0 && i < lines.length).sort((a, b) => a - b)
  const cuts = new Map(sorted.map((i) => [i, cutBefore(root, lines[i])]))
  const marks = new Map<number, Element>()
  for (const [i, node] of cuts) {
    const mark = doc.createElement('span')
    node.parentNode!.insertBefore(mark, node)
    marks.set(i, mark)
  }
  // Inhalt der Zeilen [a, b) als eigenes Stück
  const cut = (a: number, b: number): DocumentFragment => {
    // Ohne Zeilen (leere Mail) gehört alles in die eine Blase
    if (lines.length && a >= b) return doc.createDocumentFragment()
    const range = doc.createRange()
    if (a <= 0) range.setStart(root, 0)
    else range.setStartAfter(marks.get(a)!)
    if (b >= lines.length) range.setEnd(root, root.childNodes.length)
    else range.setEndBefore(marks.get(b)!)
    const frag = range.extractContents()
    wrapTableParts(frag)
    return frag
  }
  const html = (frag: DocumentFragment) => {
    const div = doc.createElement('div')
    div.append(frag)
    trimBlank(div)
    return div.innerHTML
  }

  // Anhänge der zitierten Nachrichten aus den übrigen Mails des Verlaufs
  const quoted = parts.map((p, k): QuotedPart | undefined => (k === 0 ? undefined : { sender: p.sender, at: p.date ? parseMailDate(p.date) : undefined }))
  const matched = opts.thread ? matchThreadFiles(quoted, opts.thread.map((x) => x.mail)) : []
  const filesOf = (k: number) => (k === 0 ? top.files : opts.thread?.find((x) => x.mail === matched[k])?.files) ?? []

  const out: string[] = []
  // Eigene Mail ohne eigenen Text als schmale Zeile, Weiterleitung mit Empfängern
  const note = (time: string, header: string[], files: string) =>
    noteLine(opts.forward ? t('Weitergeleitet an {to}, {time}', { to: opts.forward, time }) : t('Du hast geantwortet, {time}', { time }), header, files)
  parts.slice(0, opts.only ?? parts.length).forEach((p, k) => {
    // Eigene Mail, die gleich mit einem zitierten Kopf beginnt: Weiterleitung ohne Notiz. Die Nachricht
    // darunter ist die weitergeleitete, nicht meine.
    if (opts.mine && k === 0 && p.body > p.start) {
      out.push(note(top.time, top.header, filesHtml(top.files)))
      return
    }
    // Alles vor der ersten Zeile gehört zur obersten Nachricht
    const from = k === 0 ? 0 : p.start
    const to = k === parts.length - 1 ? lines.length : p.end
    const sig = p.signature
    let body = ''
    let signature = ''
    const head = lines.slice(p.start, p.body).map((l) => l.text)
    if (p.body > from) cut(from, p.body)
    if (sig) {
      body = html(cut(p.body, sig.start))
      signature = html(cut(sig.start, sig.end))
      // Ein P.S. unter einer markierten Signatur bleibt in der Blase
      const after = html(cut(sig.end, to))
      if (after) body += after
    } else body = html(cut(p.body, to))

    const mine = opts.mine || isMe(p.sender, chat.me)
    const name = p.sender?.name || p.sender?.address || (k === 0 ? '' : t('Zitat'))
    const ms = p.date ? parseMailDate(p.date) : undefined
    const time = k === 0 && p.body === p.start ? top.time : ms !== undefined ? chat.formatTime(ms) : p.date ? shortDate(p.date) : ''
    const header = k === 0 && p.body === p.start ? top.header : head
    const files = filesHtml(filesOf(k))
    const forward = k === 0 ? opts.forward : undefined
    if (opts.mine && !body && (forward || !files)) {
      out.push(note(time, header, files))
      return
    }
    const who = [p.sender?.name && p.sender.address ? `<div class="addr">${esc(p.sender.address)}</div>` : '', signature ? `<div class="sig">${signature}</div>` : ''].join('')
    const when = forward ? t('{time} · weitergeleitet an {to}', { time, to: forward }) : time || t('Details')
    const meta = [name ? popTrigger('who', esc(name), who) : '', time || header.length ? popTrigger('when', esc(when), headLines(header).join('')) : ''].join('')
    // Eigene Mail ohne Text, aber mit Anhang: nur der Anhang, keine leere Blase
    const bubble = body ? `<div class="bubble">${body}</div>` : opts.mine && files ? '' : `<div class="bubble"><span class="empty">${esc(t('(ohne Text)'))}</span></div>`
    out.push(`<div class="msg ${mine ? 'mine' : 'other'}">${meta ? `<div class="meta">${meta}</div>` : ''}${bubble}${files}</div>`)
  })
  return out
}

// Verlauf als Chat: die Nachrichten der Mail, darunter eigene Antworten aus dem Verlauf und in dieser
// Sitzung gesendete
function chatBody(mail: ChatSource, replies: ChatSource[], chat: ChatOptions): string {
  // Ankernamen je Dokument ab 1: Dieselbe Mail ergibt dasselbe HTML, sonst lüde das iframe bei jeder
  // Neuberechnung neu und spränge an den Anfang
  popSeq = 0
  const out = bubbles(mail, chat, { time: chat.topTime, header: chat.topHeader, files: chat.files?.top ?? [] }, { thread: chat.files?.thread })
  const later = replies.flatMap((x, i) => {
    const r = chat.replies![i]
    return bubbles(x, chat, { time: r.time, header: r.header, files: r.files }, { only: 1, mine: true, forward: r.forward })
  })
  // Gesendete Antworten: mit Formatierung, wie sie rausgingen, sonst Klartext mit Zeilenumbrüchen
  const sent = (chat.sent ?? []).map((x) => {
    const text = !x.text.trim() ? '' : x.html ? DOMPurify.sanitize(x.html, { FORBID_TAGS: ['style', 'img'], FORBID_ATTR: ['id', 'class', 'style'] }) : esc(x.text.trim()).replace(/\r?\n/g, '<br>')
    const files = x.files ? `<div class="files">${esc(tn(x.files, '{n} Anhang', '{n} Anhänge'))}</div>` : ''
    if (!text && (x.forward || !files)) {
      return noteLine(x.forward ? t('Weitergeleitet an {to}, {time}', { to: x.forward, time: x.time }) : t('Du hast geantwortet, {time}', { time: x.time }), x.header, files)
    }
    const when = x.forward ? t('{time} · weitergeleitet an {to}', { time: x.time, to: x.forward }) : t('{time} · gesendet', { time: x.time })
    // Ohne Text nur die Zahl der Anhänge, keine leere Blase
    return `<div class="msg mine sent"><div class="meta">${popTrigger('who', esc(x.name), x.signature ? `<div class="sig">${x.signature}</div>` : '')}${popTrigger('when', esc(when), headLines(x.header).join(''))}</div>${text ? `<div class="bubble">${text}${files}</div>` : files}</div>`
  })
  // Älteste oben, neueste unten
  return `<div class="thread">${[...out.reverse(), ...later, ...sent].join('')}</div>`
}

// Symbole für die Anhänge, inline: Das Dokument lädt nichts von außen
const svg = (size: number, body: string, box = 16, stroke = 1.1) =>
  `<svg viewBox="0 0 ${box} ${box}" width="${size}" height="${size}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`
const CLIP_ICON = svg(13, '<path d="m21.4 11-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>', 24, 2)
const FILE_ICON = svg(15, '<path d="M4.5 1.5h4.75L12.5 4.75v9.25a.5.5 0 0 1-.5.5H4.5a.5.5 0 0 1-.5-.5V2a.5.5 0 0 1 .5-.5Z"/><path d="M9 1.5v3.5h3.5"/>')
const IMAGE_ICON = svg(15, '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="m3 12 3.5-3.5L9 11l1.5-1.5L13 12"/><circle cx="10.5" cy="6.2" r=".9"/>')
// Pfeil und Diskette wie in der Liste über der Mail (Fluent ArrowDownload16Regular, Save16Regular)
const fluent = (d: string) => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="currentColor"><path d="${d}"/></svg>`
const DOWNLOAD_ICON = fluent('M3.5 13h9a.5.5 0 0 1 .09 1H3.5a.5.5 0 0 1-.09-1zh9zM7.91 1H8a.5.5 0 0 1 .5.41v8.89l2.68-2.69a.5.5 0 0 1 .64-.06l.07.06c.17.17.2.44.06.64l-.06.07-3.54 3.53a.5.5 0 0 1-.63.06l-.07-.06L4.1 8.32a.5.5 0 0 1 .64-.77l.07.06L7.5 10.3V1.5a.5.5 0 0 1 .41-.5H8z')
const SAVE_ICON = fluent('M4 3a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1V9.5C4 8.67 4.67 8 5.5 8h5c.83 0 1.5.67 1.5 1.5V13a1 1 0 0 0 1-1V5.62a1 1 0 0 0-.3-.7L11.1 3.28a1 1 0 0 0-.71-.29H10v1.5C10 5.33 9.33 6 8.5 6h-2A1.5 1.5 0 0 1 5 4.5V3zm2 0v1.5c0 .28.22.5.5.5h2a.5.5 0 0 0 .5-.5V3zm5 10V9.5a.5.5 0 0 0-.5-.5h-5a.5.5 0 0 0-.5.5V13zM2 4c0-1.1.9-2 2-2h6.38a2 2 0 0 1 1.41.59l1.62 1.62A2 2 0 0 1 14 5.62V12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z')

// Anhänge unter einer Blase: zugeklappt nur ein kleiner Knopf mit der Zahl, aufgeklappt die Dateien.
// Knöpfe und Verhalten wie in der Liste oben: Klick auf den Namen öffnet, der Pfeil speichert in
// Downloads, die Diskette fragt nach dem Ort. Alles läuft über MAIL_FILE_LINK und die Oberfläche.
function filesHtml(files: ChatFile[]): string {
  if (!files.length) return ''
  const link = (href: string, cls: string, label: string, body: string, tip = false) =>
    `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener noreferrer" ${tip ? `aria-label="${esc(label)}" data-tip="${esc(label)}"` : `title="${esc(label)}"`}>${body}</a>`
  const list = files
    .map(
      (f) =>
        `<div class="file">${link(f.href, 'open', t('{name} öffnen', { name: f.name }), `${f.image ? IMAGE_ICON : FILE_ICON}<span class="name">${esc(f.name)}</span><span class="size">${esc(f.size)}</span>`)}${link(`${f.href}/download`, 'act', t('In Downloads speichern'), DOWNLOAD_ICON, true)}${link(`${f.href}/saveAs`, 'act', t('Speichern unter …'), SAVE_ICON, true)}</div>`
    )
    .join('')
  return `<details class="att"><summary>${CLIP_ICON}<span>${esc(tn(files.length, '{n} Anhang', '{n} Anhänge'))}</span></summary><div class="list">${list}</div></details>`
}

// Chat-Ansicht: Hintergrund, Blasen, Name und Uhrzeit mit Pop-up beim Überfahren (ohne Skript)
const chatCss = (dark: boolean) => {
  const c = dark
    ? { bg: '#1f1f1f', other: '#292929', mine: '#2b2b40', fg: '#dbdbdb', name: '#d6d6d6', meta: '#999999', card: '#2e2e2e', line: '#3d3d3d', shadow: 'rgba(0,0,0,.5)', hover: 'rgba(255,255,255,.07)' }
    : { bg: '#f5f5f5', other: '#ffffff', mine: '#e8ebfa', fg: '#242424', name: '#424242', meta: '#707070', card: '#ffffff', line: '#e0e0e0', shadow: 'rgba(0,0,0,.16)', hover: 'rgba(0,0,0,.05)' }
  // html ohne overflow gäbe das overflow von body ans Fenster weiter. Dann wüchse der Verlauf nach
  // oben aus dem Bild (umgekehrte Spalte), und dorthin scrollt kein Fenster.
  return `html{height:100%;overflow:hidden;background:${c.bg}}body.chat{height:100%;margin:0;display:flex;flex-direction:column-reverse;overflow-y:auto;overflow-x:hidden}.thread{margin-bottom:auto;padding:18px 24px 22px;display:flex;flex-direction:column;gap:18px}.msg{display:flex;flex-direction:column;align-items:flex-start;max-width:min(86%,780px);min-width:0}.msg.mine{align-self:flex-end;align-items:flex-end}.meta{position:relative;display:flex;gap:8px;align-items:baseline;margin:0 4px 4px;font-size:11.5px;color:${c.meta};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,sans-serif}.who{font-weight:600;font-size:12.5px;color:${c.name}}.has-pop{cursor:default;outline:none}.has-pop:hover,.has-pop:focus{text-decoration:underline dotted;text-underline-offset:3px}.pop{display:none;position:fixed;z-index:10;position-area:block-end span-inline-end;position-try:most-height flip-block,flip-inline,flip-block flip-inline;max-height:100%;max-width:100%;padding:6px 0;box-sizing:border-box;flex-direction:column;font-weight:400;cursor:auto}.mine .pop{position-area:block-end span-inline-start}.has-pop:hover>.pop,.has-pop:focus-within>.pop{display:flex}.card{box-sizing:border-box;max-width:440px;max-height:380px;min-height:0;flex:0 1 auto;overflow:auto;overflow-wrap:anywhere;padding:10px 12px;border-radius:10px;background:${c.card};color:${c.fg};border:1px solid ${c.line};box-shadow:0 8px 24px ${c.shadow};font-size:12.5px;line-height:1.45;text-decoration:none}.card .addr{color:${c.meta};margin-bottom:6px}.card .addr:last-child{margin-bottom:0}.card .sig{border-top:1px solid ${c.line};padding-top:8px}.card .addr+.sig{margin-top:2px}.card .sig:first-child{border-top:0;padding-top:0}.card .hl{margin:1px 0}.bubble{min-width:0;max-width:100%;overflow-x:auto;padding:8px 13px 9px;border-radius:16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,sans-serif;font-size:14px;line-height:20px;background:${c.other};color:${c.fg}}.mine .bubble{background:${c.mine}}.card{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,sans-serif}.bubble :not(pre,code,pre *,code *,tt,kbd,samp),.card :not(pre,code,pre *,code *,tt,kbd,samp){font-family:inherit!important}.bubble>:first-child,.bubble>:first-child>:first-child{margin-top:0}.bubble>:last-child,.bubble>:last-child>:last-child{margin-bottom:0}.bubble .files{margin-top:6px;font-size:12px;color:${c.meta}}.bubble .empty{color:${c.meta};font-style:italic}.msg.note{align-self:center;align-items:center;max-width:90%}.note .meta{margin:0}.note .when{text-align:center}.msg>.files{margin:0 4px;font-size:12px;color:${c.meta}}.att{margin:3px 2px 0;max-width:100%;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,sans-serif;font-size:12px;line-height:16px}.att>summary{display:inline-flex;align-items:center;gap:4px;list-style:none;cursor:pointer;color:${c.meta};padding:2px 7px;border-radius:10px;user-select:none}.att>summary::-webkit-details-marker{display:none}.att>summary:hover,.att[open]>summary{background:${c.hover};color:${c.fg}}.att .list{display:flex;flex-direction:column;align-items:flex-start;gap:3px;margin-top:4px}.mine .att .list{align-items:flex-end}.att .file{display:flex;align-items:center;max-width:min(380px,100%);box-sizing:border-box;padding-right:2px;border-radius:8px;background:${c.other};border:1px solid ${c.line}}.att .file:has(.open:hover){background:${c.card};border-color:${c.meta}}.att .open{display:flex;align-items:center;gap:7px;min-width:0;padding:5px 4px 5px 10px;color:${c.fg};text-decoration:none}.att .act{position:relative;flex-shrink:0;width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;border-radius:6px;color:${c.meta};text-decoration:none}.att .act:hover{background:${c.hover};color:${c.fg}}.att .act:hover svg{color:${c.fg}}.att .act::after{content:attr(data-tip);position:absolute;z-index:5;bottom:calc(100% + 6px);right:-2px;white-space:nowrap;padding:4px 10px 5px;border-radius:4px;background:${c.card};color:${c.fg};border:1px solid ${c.line};box-shadow:0 4px 12px ${c.shadow};font-size:12px;line-height:16px;opacity:0;pointer-events:none;transition:opacity .1s}.att .act:hover::after{opacity:1;transition-delay:.25s}.att svg{flex-shrink:0;color:${c.meta}}.att .name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.att .size{flex-shrink:0;color:${c.meta}}.bubble blockquote[type=cite],.bubble .gmail_quote,.bubble blockquote.gmail_quote{margin:0!important;padding:0!important;border:0!important}.sent .bubble :is(p,ul,ol,h1,h2,h3,h4,h5,h6,pre){margin-top:0;margin-bottom:0}.sent .bubble :is(th,td){border:1px solid ${c.line};padding:3px 7px}.sent .bubble table{border-collapse:collapse}`
}

// „Signatur anzeigen“ und die Kurzform der Kopfzeilen im Dokument, hell oder dunkel
const foldCss = (dark: boolean) => {
  const fg = dark ? '#adadad' : '#707070'
  const line = dark ? '#4a4a4a' : '#e0e0e0'
  return `details.plenum-sig{margin:4px 0 10px}details.plenum-sig>summary{display:inline-block;list-style:none;cursor:pointer;font-size:12px;color:${fg};padding:1px 9px;border:1px solid ${line};border-radius:10px;user-select:none}details.plenum-sig>summary::-webkit-details-marker,details.plenum-head>summary::-webkit-details-marker{display:none}details>summary .plenum-open,details[open]>summary .plenum-closed{display:none}details[open]>summary .plenum-open{display:inline}details.plenum-sig[open]>summary{margin-bottom:6px}details.plenum-head{margin:12px 0 6px}details.plenum-head>summary{list-style:none;cursor:pointer;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,sans-serif;font-size:12px;font-weight:600;color:${fg};user-select:none}details.plenum-head>summary::before{content:"▸ "}details.plenum-head[open]>summary::before{content:"▾ "}details.plenum-head[open]>summary{margin-bottom:4px}`
}

// Adressen, die nur als Text in der Mail stehen (Textmails, viele Signaturen), klickbar machen wie Outlook
function linkify(root: HTMLElement): void {
  const doc = root.ownerDocument
  const walk = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const found: Text[] = []
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (/https?:\/\//.test((n as Text).data) && !n.parentElement?.closest('a[href]')) found.push(n as Text)
  }
  for (const node of found) {
    const parts = splitLinks(node.data)
    if (!parts.some((p) => p.url)) continue
    node.replaceWith(
      ...parts.map(({ text, url }) => {
        if (!url) return text
        const a = doc.createElement('a')
        a.setAttribute('href', url)
        a.textContent = text
        return a
      })
    )
  }
}

// Bereinigtes DOM der Mail: Bilder aufgelöst oder blockiert, Links in neuem Fenster, Farben fürs dunkle
// Theme umgerechnet. head: <style>-Blöcke der Mail.
export type MailInput = Pick<MailMessage, 'body' | 'bodyType' | 'inlineImages'> & Partial<Pick<MailMessage, 'from' | 'accountId' | 'id'>>
function mailRoot(m: MailInput, remote: boolean, dark: boolean): { root: HTMLElement; head: string; blocked: number } {
  let head = ''
  let root: HTMLElement
  let blocked = 0
  if (m.bodyType === 'text') {
    // Klartext zeilenweise, damit die Signatursuche Zeilen sieht. Leerzeichen bleiben (pre-wrap).
    const doc = document.implementation.createHTMLDocument('')
    root = doc.body
    const div = doc.createElement('div')
    div.setAttribute('style', 'white-space: pre-wrap')
    m.body.split(/\r?\n/).forEach((line, i) => {
      if (i) div.appendChild(doc.createElement('br'))
      div.appendChild(doc.createTextNode(line))
    })
    root.appendChild(div)
  } else {
    const html = DOMPurify.sanitize(m.body, {
      WHOLE_DOCUMENT: true,
      RETURN_DOM: true,
      FORBID_TAGS: ['script', 'iframe', 'frame', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'meta', 'link', 'base', 'svg', 'math'],
      FORBID_ATTR: ['srcset', 'ping'],
      ADD_ATTR: ['target']
    }) as HTMLElement
    for (const img of html.querySelectorAll('img')) {
      const src = img.getAttribute('src') ?? ''
      // App-eigene Adressen setzt nur die App, nicht der Absender
      if (/^\s*tmimg:/i.test(src)) {
        img.removeAttribute('src')
        continue
      }
      const cid = /^cid:/i.test(src) ? src.slice(4).replace(/^<|>$/g, '') : undefined
      if (cid) {
        // Schon geladen (eigene Signatur) als data:, sonst lädt das Dokument das Bild selbst nach,
        // sobald es da ist: Das Dokument ändert sich dabei nicht, Scrollen und Pop-ups bleiben
        const data = m.inlineImages[cid]
        if (data) img.setAttribute('src', data)
        else if (m.accountId && m.id) img.setAttribute('src', `tmimg://mailcid/${encodeURIComponent(m.accountId)}/${encodeURIComponent(cid)}?m=${encodeURIComponent(m.id)}`)
        else img.removeAttribute('src')
      } else if (/^https?:/i.test(src) && !remote) {
        // Statt kaputtem Bildsymbol nur der Alternativtext, Zählpixel ohne Text fallen weg
        const alt = img.getAttribute('alt')?.trim()
        if (alt) {
          const span = img.ownerDocument.createElement('span')
          span.setAttribute('style', 'color:#707070;font-size:12px')
          span.textContent = `[${alt}]`
          img.replaceWith(span)
        } else img.remove()
        blocked++
      }
    }
    if (!remote) {
      for (const el of html.querySelectorAll('[background]')) {
        el.removeAttribute('background')
        blocked++
      }
    }
    if (dark) {
      for (const el of html.querySelectorAll('[style]')) el.setAttribute('style', darkCss(el.getAttribute('style') ?? ''))
      for (const el of html.querySelectorAll('style')) el.textContent = darkCss(el.textContent ?? '')
      for (const [sel, attr] of [['[bgcolor]', 'bgcolor'], ['font[color]', 'color']]) {
        for (const el of html.querySelectorAll(sel)) {
          const c = darkColor(el.getAttribute(attr) ?? '')
          if (c) el.setAttribute(attr, c)
        }
      }
    }
    head = [...html.querySelectorAll('style')].map((s) => s.outerHTML).join('')
    html.querySelectorAll('style').forEach((s) => s.remove())
    root = html.querySelector('body') ?? html
  }
  linkify(root)
  for (const a of root.querySelectorAll('a[href]')) {
    a.setAttribute('target', '_blank')
    a.setAttribute('rel', 'noopener noreferrer')
  }
  return { root, head, blocked }
}

// Absender für die Regel „Block mit dem Namen des Absenders“: Anzeigename, sonst der Teil vor dem @
const senderText = (m: MailInput) => (m.from ? `${m.from.name ?? ''} ${m.from.address.split('@')[0].replace(/[._-]+/g, ' ')}` : undefined)

// Dokument für das iframe im Lesebereich. Drei Schichten Schutz:
// 1. DOMPurify entfernt Skripte, Formulare, eingebettete Frames und Event-Attribute.
// 2. Das iframe läuft mit sandbox ohne allow-scripts und ohne allow-same-origin.
// 3. Eine eigene Content-Security-Policy lässt externe Bilder, Schriften und CSS-URLs nur zu, wenn
//    remote true ist. Sonst lädt die Mail nichts nach (Tracking-Pixel), auch nicht über CSS.
// dark: Farben der Mail für dunklen Hintergrund umrechnen (siehe mail-dark.ts)
// Signaturen und Kopfzeilen sucht mail-signature.ts, das Einklappen braucht kein Skript (<details>).
export function mailDocument(
  m: MailInput,
  remote: boolean,
  dark = false,
  sig: SignatureOptions = { hide: false }
): MailDoc {
  const { root, head, blocked } = mailRoot(m, remote, dark)

  const lines = collectLines(root)
  const found = findSignatures(lines, senderText(m))
  const starts = partStarts(lines)
  const unresolved = starts
    .map((start, k) => ({ start, end: starts[k + 1] ?? lines.length }))
    .filter((p) => !found.some((r) => r.start >= p.start && r.start < p.end))
    .map((p): OpenPart => {
      const body = bodyStart(lines, p.start, p.end)
      return { body, end: p.end, lines: lines.slice(body, p.end).map(({ text, image }) => ({ text, image })) }
    })
  const extra = (sig.extra ?? []).filter((x) => x.start > 0 && x.end <= lines.length && !found.some((r) => r.start < x.end && x.start < r.end))
  const all = [...found, ...extra]
  const headers = findHeaders(lines)
  const top: Person | undefined = m.from ? { name: m.from.name, address: m.from.address } : undefined
  const parts = threadParts(lines, all, top)
  let body: string
  let blockedAll = blocked
  if (sig.chat) {
    // Eigene Signatur gesendeter Antworten: im dunklen Theme umgerechnet wie die Mail selbst
    const sent = dark ? sig.chat.sent?.map((x) => (x.signature ? { ...x, signature: darkSignature(x.signature) } : x)) : sig.chat.sent
    // Antworten aus dem Verlauf wie die Mail selbst bereinigen und zerlegen. Ihre Stylesheets bleiben
    // draußen, sie gälten sonst für das ganze Dokument.
    const replies = (sig.chat.replies ?? []).map((r): ChatSource => {
      const x = mailRoot(r.message, remote, dark)
      blockedAll += x.blocked
      const rl = collectLines(x.root)
      const from: Person | undefined = r.message.from ? { name: r.message.from.name, address: r.message.from.address } : undefined
      return { root: x.root, lines: rl, parts: threadParts(rl, findSignatures(rl, senderText(r.message)), from) }
    })
    body = chatBody({ root, lines, parts }, replies, { ...sig.chat, sent })
  } else {
    const folds: Fold[] = [
      ...(sig.hide ? all.map((r): Fold => ({ start: r.start, end: r.end, label: t('Signatur anzeigen'), openLabel: t('Signatur ausblenden'), cls: 'plenum-sig' })) : []),
      ...(sig.hideHeaders ? headers.map((r): Fold => ({ ...r, cls: 'plenum-head' })) : [])
    ]
    if (folds.length) wrapFolds(root, lines, folds)
    body = root.innerHTML
  }
  // tmimg://mailcid: eingebettete Bilder der Mail aus dem Hauptprozess, kein Netz. Nur dieser Host:
  // tmimg://proxy lädt externe Bilder und darf am Blocker nicht vorbei.
  const img = remote ? 'data: tmimg://mailcid https: http:' : 'data: tmimg://mailcid'
  const csp = `default-src 'none'; img-src ${img}; style-src 'unsafe-inline'${remote ? ' https:' : ''}; font-src data:${remote ? ' https:' : ''}`
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>html{${dark ? 'background:#292929;color:#dbdbdb;color-scheme:dark' : 'background:#fff;color:#242424'}}${dark ? 'a{color:#8ab4f8}' : ''}body{margin:20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,sans-serif;font-size:14px;line-height:1.45;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}blockquote{margin:0 0 0 8px;padding-left:12px;border-left:2px solid ${dark ? '#4a4a4a' : '#d1d1d1'}}${sig.chat ? chatCss(dark) : foldCss(dark)}</style>${head}</head><body${sig.chat ? ' class="chat"' : ''}>${body}</body></html>`
  const later = (sig.chat?.replies?.length ?? 0) + (sig.chat?.sent?.length ?? 0)
  return { html, blocked: blockedAll, signatures: all.length, headers: headers.length, unresolved, messages: parts.length + later }
}

// Signatur aus Outlook für den Entwurf und zum Senden: ohne Skripte, Formulare, Stylesheets und
// Kennungen, Bilder nur eingebettet (data:) oder über https. So zeigt der Entwurf genau die Bilder, die mit
// der Mail rausgehen. Ohne HTML der Text mit Zeilenumbrüchen.
export function cleanSignature(sig: { html: string; text: string }): string {
  const source = sig.html.trim() ? sig.html : esc(sig.text.trim()).replace(/\r?\n/g, '<br>')
  // Eigenes Dokument: Bilder lädt hier noch nichts
  const div = document.implementation.createHTMLDocument('').createElement('div')
  div.innerHTML = DOMPurify.sanitize(source, {
    FORBID_TAGS: ['style', 'link', 'meta', 'base', 'title', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed'],
    FORBID_ATTR: ['id', 'contenteditable']
  })
  const allowed = (url: string) => /^(?:data:image\/|https:)/i.test(url.trim())
  for (const img of div.querySelectorAll('img')) if (!allowed(img.getAttribute('src') ?? '')) img.remove()
  // Ebenso Bilder aus CSS: Der Stil wird aus dem Ergebnis des Browser-Parsers neu geschrieben, Eigenschaften
  // mit fremder Quelle, image-set() und Co. oder eigene Variablen fallen weg. Auch cssText muss die Prüfung
  // bestehen: Mit var() in einer Kurzform melden die Einzelwerte leer, der Text behält die Kurzform.
  const cssOk = (value: string) => {
    if (/(?:var|env|attr|image-set|cross-fade|element|paint)\(/i.test(value)) return false
    const urls = [...value.matchAll(/url\(\s*"((?:[^"\\]|\\.)*)"\s*\)/gi)].map((m) => m[1].replace(/\\(.)/g, '$1'))
    return urls.length === (value.match(/url\(/gi) ?? []).length && urls.every(allowed)
  }
  for (const el of div.querySelectorAll<HTMLElement>('[style]')) {
    const css = el.style
    for (const prop of [...css]) if (prop.startsWith('--') || !cssOk(css.getPropertyValue(prop))) css.removeProperty(prop)
    const text = css.cssText
    if (css.length && cssOk(text)) el.setAttribute('style', text)
    else el.removeAttribute('style')
  }
  for (const el of div.querySelectorAll('[background]')) if (!allowed(el.getAttribute('background') ?? '')) el.removeAttribute('background')
  // Markierungen des dunklen Entwurfs (darkSignature) gehen nie mit raus, auch alte mit data-te-
  for (const el of div.querySelectorAll('*')) for (const a of [...el.attributes]) if (/^data-(plenum|te)-/.test(a.name)) el.removeAttribute(a.name)
  trimBlank(div)
  return div.innerHTML.trim()
}

// Signatur im dunklen Theme: Farben wie im Lesebereich umgerechnet (siehe mail-dark.ts), Bilder bleiben.
// Die Originale stehen in data-plenum-*, lightSignature() macht daraus wieder die Fassung, die rausgeht.
const COLOR_ATTRS = ['color', 'bgcolor']
export function darkSignature(html: string): string {
  const div = document.implementation.createHTMLDocument('').createElement('div')
  div.innerHTML = html
  for (const el of div.querySelectorAll('*')) {
    const style = el.getAttribute('style')
    if (style && darkCss(style) !== style) {
      el.setAttribute('data-plenum-style', style)
      el.setAttribute('style', darkCss(style))
    }
    for (const a of COLOR_ATTRS) {
      const v = el.getAttribute(a)
      const d = v ? darkColor(v) : undefined
      if (v && d && d !== v) {
        el.setAttribute(`data-plenum-${a}`, v)
        el.setAttribute(a, d)
      }
    }
  }
  return div.innerHTML
}

// Aus dem dunklen Entwurf die helle Fassung: Originale zurück. Farben ohne Original hat der Browser beim
// Bearbeiten aus den dunklen Werten gesetzt (Zeilen zusammengeführt o. Ä.), die rechnet die App zurück.
export function lightSignature(html: string): string {
  const div = document.implementation.createHTMLDocument('').createElement('div')
  div.innerHTML = html
  for (const el of div.querySelectorAll('*')) {
    for (const a of ['style', ...COLOR_ATTRS]) {
      const orig = el.getAttribute(`data-plenum-${a}`)
      if (orig !== null) {
        el.setAttribute(a, orig)
        el.removeAttribute(`data-plenum-${a}`)
        continue
      }
      const v = el.getAttribute(a)
      if (!v) continue
      const light = a === 'style' ? lightCss(v) : (lightColor(v) ?? v)
      if (light !== v) el.setAttribute(a, light)
    }
  }
  return div.innerHTML
}

// Eingefügtes in die Signatur: bereinigt wie die Signatur selbst (Links, Bilder, einfache Auszeichnung),
// aber ohne Farben, Stile und Klassen. So übernimmt es die Formatierung der Zeile.
export function pastedSignatureHtml(html: string): string {
  const div = document.implementation.createHTMLDocument('').createElement('div')
  div.innerHTML = cleanSignature({ html, text: '' })
  for (const el of div.querySelectorAll('*')) for (const a of ['style', 'class', 'color', 'bgcolor', 'background']) el.removeAttribute(a)
  // Zeilen als <br>: Blöcke (div, p …) mitten in einem Absatz verschachtelte der Browser falsch, beim
  // nächsten Einlesen rutschte der Rest der Zeile aus ihrem Absatz. Innerste zuerst.
  for (const el of [...div.querySelectorAll('*')].reverse()) {
    if (!BLOCK.has(el.tagName)) continue
    el.replaceWith(...el.childNodes, el.ownerDocument.createElement('br'))
  }
  // Umbrüche und Leerraum am Ende weg
  const trailing = (n: ChildNode | null) => !!n && (n.nodeName === 'BR' || (n.nodeType === Node.TEXT_NODE && !n.textContent?.trim()))
  while (trailing(div.lastChild)) div.lastChild!.remove()
  return div.innerHTML
}

// Signatur zum Senden: Bilder als data: werden eingebettete Anhänge (cid:), wie Outlook es macht.
// Viele Mail-Programme zeigen data:-Bilder nicht an.
export function signatureForSend(html: string): { html: string; files: MailFile[] } {
  const doc = document.implementation.createHTMLDocument('')
  doc.body.innerHTML = html
  const files: MailFile[] = []
  // Aus dem Inhalt: Dieselbe Signatur gibt dieselben Content-IDs, so lädt ein Entwurf das Logo nur einmal hoch
  let h = 0x811c9dc5
  for (let i = 0; i < html.length; i++) h = Math.imul(h ^ html.charCodeAt(i), 0x01000193)
  const stamp = (h >>> 0).toString(36)
  for (const img of doc.body.querySelectorAll('img')) {
    const m = (img.getAttribute('src') ?? '').match(/^data:([\w.+-]+\/[\w.+-]+);base64,([A-Za-z0-9+/=\s]+)$/)
    if (!m) continue
    const n = files.length + 1
    const contentId = `signatur-${n}-${stamp}@te`
    // image/svg+xml → svg, image/jpeg → jpeg
    const ext = m[1].split('/')[1].split('+')[0].replace(/\W/g, '') || 'png'
    files.push({ name: `signatur-${n}.${ext}`, contentType: m[1], data: m[2].replace(/\s/g, ''), contentId })
    img.setAttribute('src', `cid:${contentId}`)
  }
  return { html: doc.body.innerHTML, files }
}
