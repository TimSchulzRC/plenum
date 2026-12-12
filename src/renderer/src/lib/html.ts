import DOMPurify from 'dompurify'
import { getLocale, msg, t, type Msg } from '@shared/i18n'
import type { MessageMention } from '@shared/types'
import { needsProxy, proxyUrl } from './media'
import { messageTime } from './format'
import catalog from './teams-emoji.json'

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noopener noreferrer')
  }
})

export interface MentionContext {
  myMri?: string
  myName?: string
  // itemid → MRI aus properties.mentions
  mentions?: MessageMention[]
  // Weitergeleitete Nachricht: ursprünglicher Absender und Zeit für den Kopf des Zitats
  forwarded?: { name: string; time?: number }
}

const MENTION_TYPE = 'http://schema.skype.com/Mention'

// Teams-HTML in sicheres, darstellbares HTML umwandeln.
export function renderMessageHtml(html: string, accountId: string, ctx: MentionContext = {}): string {
  if (!html) return ''
  let s = html
  // Ältere Erwähnungen <at id="…">Name</at> ins heutige Markup bringen, das Teams als
  // <span itemtype="http://schema.skype.com/Mention" itemid="0">Name</span> schickt
  s = s.replace(/<at\b([^>]*)>([\s\S]*?)<\/at>/gi, (_m, attrs: string, inner: string) => {
    const id = attrs.match(/\bid="([^"]*)"/i)?.[1] ?? ''
    return `<span itemscope itemtype="${MENTION_TYPE}" itemid="${id}">${inner}</span>`
  })
  // Neue Emoji-Syntax <emoji alt="👍">
  s = s.replace(/<emoji\b[^>]*\balt="([^"]*)"[^>]*>(?:<\/emoji>)?/gi, '$1')
  s = s.replace(/<codeblock\b[^>]*>/gi, '<pre>').replace(/<\/codeblock>/gi, '</pre>')
  // Emoticons: Bild durch Unicode-Alt-Text ersetzen, wenn vorhanden
  s = s.replace(/<span[^>]*class="animated-emoticon[^"]*"[^>]*>\s*<img[^>]*\balt="([^"]+)"[^>]*>\s*<\/span>/gi, '$1')

  const clean = DOMPurify.sanitize(s, {
    FORBID_TAGS: ['style', 'script', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select'],
    FORBID_ATTR: ['style', 'id', 'onerror', 'onload'],
    ADD_ATTR: ['target', 'itemtype', 'itemid', 'itemprop', 'itemscope'],
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true
  }) as DocumentFragment

  clean.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src') ?? ''
    if (isEmojiImage(img)) {
      img.classList.add('emoji')
      return
    }
    if (needsProxy(src)) img.setAttribute('src', proxyUrl(accountId, src))
    img.setAttribute('loading', 'lazy')
    fitImage(img, Number(img.getAttribute('width')), Number(img.getAttribute('height')))
    img.classList.add('msg-image')
  })
  // Nur eigene Klassen behalten
  const OWN = new Set(['mention', 'emoji', 'msg-image'])
  clean.querySelectorAll('[class]').forEach((el) => {
    const keep = [...el.classList].filter((c) => OWN.has(c))
    if (keep.length) el.setAttribute('class', keep.join(' '))
    else el.removeAttribute('class')
  })
  markMentions(clean, ctx)
  formatQuotes(clean)
  formatForwards(clean, ctx.forwarded)
  const wrapper = document.createElement('div')
  wrapper.appendChild(clean)
  return wrapper.innerHTML
}

// Erwähnungen hervorheben, die eigene zusätzlich als .me. Wer gemeint ist, steht in
// properties.mentions (itemid → MRI), bei <at id="8:…"> direkt im Markup. Ohne MRI bleibt
// nur der Vergleich mit dem eigenen Namen.
function markMentions(root: DocumentFragment, { myMri, myName, mentions }: MentionContext): void {
  const byId = new Map((mentions ?? []).map((m) => [m.id, m.mri]))
  const name = myName?.toLowerCase()
  const first = name?.split(/[\s,]+/)[0]
  const mriOf = (el: Element) => {
    const id = el.getAttribute('itemid') ?? ''
    return byId.get(id) ?? (id.includes(':') ? id : undefined)
  }
  root.querySelectorAll('[itemtype*="schema.skype.com/Mention"]').forEach((el) => {
    // schon in eine vorige Erwähnung übernommen
    if (!root.contains(el)) return
    const mri = mriOf(el)
    // Teams teilt „Vorname Nachname“ in zwei Erwähnungen derselben Person (itemid 0 und 1).
    // Zu einer zusammenfassen, sonst stehen zwei Markierungen nebeneinander.
    for (let gap = el.nextSibling; mri && gap?.nodeType === Node.TEXT_NODE && !gap.textContent?.trim(); gap = el.nextSibling) {
      const next = gap.nextSibling
      if (!(next instanceof Element) || !next.matches('[itemtype*="schema.skype.com/Mention"]') || mriOf(next) !== mri) break
      el.append(gap, ...next.childNodes)
      next.remove()
    }
    el.classList.add('mention')
    const text = (el.textContent ?? '').trim().toLowerCase()
    const mine = mri ? !!myMri && mri === myMri : !!name && !!text && (name.startsWith(text) || text === first)
    if (mine) el.classList.add('me')
  })
}

// Bilder im Chat höchstens 400 × 300. Die Größe steht als width/height am Bild, damit die
// Sprechblase sie kennt: Ein max-width in Prozent zählt für ihre Breite nicht, sie würde
// sonst so breit wie das Originalbild. Ohne Angabe setzt MessageBody sie nach dem Laden.
export function fitImage(img: HTMLImageElement, w: number, h: number): void {
  if (!(w > 0 && h > 0)) {
    img.removeAttribute('width')
    img.removeAttribute('height')
    return
  }
  const scale = Math.min(1, 400 / w, 300 / h)
  img.setAttribute('width', String(Math.max(1, Math.round(w * scale))))
  img.setAttribute('height', String(Math.max(1, Math.round(h * scale))))
}

function isEmojiImage(img: Element): boolean {
  const src = img.getAttribute('src') ?? ''
  return /Emoji/i.test(img.getAttribute('itemtype') ?? '') || /emoticon|personal-expressions|\/emoji/i.test(src)
}

// Nachricht besteht nur aus Bildern, ohne Text: Dann zeigt der Chat sie ohne Sprechblase.
export function isImageOnly(html: string): boolean {
  // <emoji alt="👍"> hat keinen Textinhalt, wird beim Anzeigen aber zu Text
  if (!/<img\b/i.test(html) || /<emoji\b/i.test(html)) return false
  const doc = new DOMParser().parseFromString(html, 'text/html')
  if ((doc.body.textContent ?? '').replace(/[\s\u00a0\u200b]/g, '') !== '') return false
  const imgs = [...doc.body.querySelectorAll('img')]
  return imgs.length > 0 && imgs.every((i) => !isEmojiImage(i))
}

// Zitate (Teams „Antworten“): Kopf mit Name und Zeit, Vorschautext, Sprungziel
function formatQuotes(root: DocumentFragment): void {
  root.querySelectorAll('blockquote[itemtype*="schema.skype.com/Reply"]').forEach((q) => {
    const id = q.getAttribute('itemid') ?? ''
    const nameEl = q.querySelector('[itemprop="mri"]')
    const timeEl = q.querySelector('[itemprop="time"]')
    const name = nameEl?.textContent?.trim() ?? ''
    const ts = Number(timeEl?.getAttribute('itemid') || id)
    nameEl?.remove()
    timeEl?.remove()
    const head = document.createElement('div')
    head.className = 'quote-head'
    const b = document.createElement('b')
    b.textContent = name
    head.appendChild(b)
    if (ts > 1e12) {
      const t = document.createElement('span')
      t.textContent = messageTime(ts)
      head.appendChild(t)
    }
    q.prepend(head)
    q.querySelectorAll('[itemprop="preview"]').forEach((p) => p.classList.add('quote-text'))
    q.classList.add('quote')
    if (/^\d+$/.test(id)) q.setAttribute('data-mid', id)
  })
}

// Weitergeleitete Nachricht (Teams „Weiterleiten“): Der Chat-Service legt das Original in ein
// <blockquote itemtype="http://schema.skype.com/Forward">. Absender und Zeit stehen nicht darin, sondern in
// properties.originalMessageContext, sie gelten für das erste Zitat.
function formatForwards(root: DocumentFragment, info?: { name: string; time?: number }): void {
  root.querySelectorAll('blockquote[itemtype*="schema.skype.com/Forward"]').forEach((q, i) => {
    q.classList.add('forward')
    const label = document.createElement('div')
    label.className = 'forward-label'
    label.textContent = t('Weitergeleitet')
    const head = document.createElement('div')
    head.className = 'quote-head'
    if (i === 0 && info?.name) {
      const b = document.createElement('b')
      b.textContent = info.name
      head.appendChild(b)
    }
    if (i === 0 && info?.time && info.time > 1e12) {
      const span = document.createElement('span')
      span.textContent = messageTime(info.time)
      head.appendChild(span)
    }
    if (head.childNodes.length) q.prepend(head)
    q.prepend(label)
  })
}

export function textToHtml(text: string): string {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return esc
    .split('\n')
    .map((l) => `<p>${linkify(l) || '&nbsp;'}</p>`)
    .join('')
}

function linkify(s: string): string {
  return s.replace(/\bhttps?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`)
}

// label: mit t() anzeigen
export const REACTIONS: { key: string; emoji: string; label: Msg }[] = [
  { key: 'like', emoji: '👍', label: msg('Gefällt mir') },
  { key: 'heart', emoji: '❤️', label: msg('Herz') },
  { key: 'laugh', emoji: '😆', label: msg('Lachen') },
  { key: 'surprised', emoji: '😮', label: msg('Überrascht') },
  { key: 'sad', emoji: '🙁', label: msg('Traurig') },
  { key: 'angry', emoji: '😠', label: msg('Wütend') }
]

// Ältere Schlüssel, die im Teams-Katalog fehlen
const EXTRA: Record<string, string> = {
  thinking: '🤔',
  pray: '🙏',
  tada: '🎉',
  rocket: '🚀',
  eyes: '👀'
}

export interface TeamsEmoji {
  id: string
  emoji: string
  name: string
  nameEn: string
  search: string
}

// Emoji-Katalog von Teams (scripts/teams-emoji.mjs). Die ID ist der Schlüssel der Reaktion.
// Namen und Kategorien gibt es auf Deutsch und Englisch, emojiText wählt passend zur Sprache.
export const EMOJI_CATEGORIES: { title: string; titleEn: string; items: TeamsEmoji[] }[] = catalog.categories.map((c) => ({
  title: c.title,
  titleEn: c.titleEn,
  items: c.items.map(([id, emoji, name, search, nameEn]) => ({ id, emoji, name, nameEn: nameEn ?? name, search }))
}))

export function emojiText(de: string, en: string): string {
  return getLocale() === 'de' ? de : en
}

// Text-Kürzel → Emoji (:D → 😄), siehe lib/emoji-shortcuts.ts
export const EMOJI_SHORTCUTS: ReadonlyMap<string, string> = new Map(Object.entries(catalog.shortcuts as Record<string, string>))

const CATALOG = new Map<string, string>(Object.entries(catalog.aliases))
for (const c of EMOJI_CATEGORIES) for (const e of c.items) CATALOG.set(e.id, e.emoji)

// Hautton 1–5 hängt Teams als "-tone3" an die ID
function withTone(emoji: string, tone: number): string {
  const [first, ...rest] = [...emoji]
  if (rest[0] === '\ufe0f') rest.shift()
  return first + String.fromCodePoint(0x1f3fa + tone) + rest.join('')
}

export function reactionEmoji(key: string): string {
  const r = REACTIONS.find((x) => x.key === key)
  if (r) return r.emoji
  const known = CATALOG.get(key) ?? EXTRA[key]
  if (known) return known
  const tone = key.match(/^(.+?)-tone-?([1-5])$/)
  if (tone) {
    const base = CATALOG.get(tone[1])
    if (base) return withTone(base, Number(tone[2]))
  }
  // Unbekannte Schlüssel wie "1f44d_thumbsup" oder "1f600-1f3fb_..." tragen den Code selbst
  const m = key.match(/^([0-9a-f]{4,6}(?:[-_][0-9a-f]{4,6})*)(?:_|$)/i)
  if (m) {
    try {
      return m[1]
        .split(/[-_]/)
        .filter((p) => /^[0-9a-f]{4,6}$/i.test(p))
        .map((p) => String.fromCodePoint(parseInt(p, 16)))
        .join('')
    } catch {
      /* ignore */
    }
  }
  return '👍'
}
