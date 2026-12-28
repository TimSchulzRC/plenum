// HTML einer Teams-Nachricht als einfache Blöcke für native Textansichten: Absätze, Listen, Zitate, Code
// und Bilder, darin fett, kursiv, Links und Erwähnungen. Alles andere wird zu Text. Ohne DOM, damit es in
// React Native und im Test läuft (test/mobile-rich-text.test.ts). HTML wird nie ausgeführt oder eingebettet.

export interface Inline {
  text: string
  b?: boolean
  i?: boolean
  u?: boolean
  s?: boolean
  code?: boolean
  href?: string
  // itemid der Erwähnung (Message.mentions bildet sie auf die MRI ab)
  mention?: string
}

export type Block =
  | { kind: 'text'; style: 'p' | 'h' | 'li' | 'pre'; runs: Inline[]; quote: number; depth: number; bullet?: string }
  | { kind: 'image'; src: string; width?: number; height?: number; alt?: string; quote: number }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '', zwj: '‍', zwnj: '‌', hellip: '…', ndash: '–', mdash: '—', laquo: '«', raquo: '»', bdquo: '„', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', euro: '€', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•', times: '×', deg: '°' }

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all
    }
    return ENTITIES[e.toLowerCase()] ?? all
  })
}

type Attrs = Record<string, string>

function parseAttrs(s: string): Attrs {
  const out: Attrs = {}
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '')
  return out
}

const BLOCK = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'tr', 'table', 'ul', 'ol', 'section', 'article', 'header', 'footer', 'hr'])
const SKIP = new Set(['script', 'style', 'head', 'title', 'template', 'noscript'])
const VOID = new Set(['br', 'img', 'hr', 'input', 'meta', 'link', 'col', 'area', 'base', 'wbr', 'source'])

function safeHref(href: string | undefined): string | undefined {
  if (!href) return undefined
  const h = href.trim()
  return /^(https?:|mailto:|tel:|msteams:)/i.test(h) ? h : undefined
}

function num(v: string | undefined): number | undefined {
  const n = v ? parseFloat(v) : NaN
  return Number.isFinite(n) && n > 0 ? n : undefined
}

interface Frame {
  tag: string
  b?: boolean
  i?: boolean
  u?: boolean
  s?: boolean
  code?: boolean
  href?: string
  mention?: string
}

export function parseRichText(html: string): Block[] {
  const blocks: Block[] = []
  const stack: Frame[] = []
  let runs: Inline[] = []
  let quote = 0
  let pre = 0
  let depth = 0
  let style: 'p' | 'h' | 'li' | 'pre' = 'p'
  let bullet: string | undefined
  const counters: number[] = []
  const lists: ('ul' | 'ol')[] = []
  let skip = 0

  const current = (): Omit<Inline, 'text'> => {
    const f: Omit<Inline, 'text'> = {}
    for (const s of stack) {
      if (s.b) f.b = true
      if (s.i) f.i = true
      if (s.u) f.u = true
      if (s.s) f.s = true
      if (s.code) f.code = true
      if (s.href) f.href = s.href
      if (s.mention !== undefined) f.mention = s.mention
    }
    return f
  }

  const push = (text: string) => {
    if (!text) return
    const f = current()
    const last = runs[runs.length - 1]
    if (last && last.b === f.b && last.i === f.i && last.u === f.u && last.s === f.s && last.code === f.code && last.href === f.href && last.mention === f.mention) last.text += text
    else runs.push({ text, ...f })
  }

  // Ein Block ohne Inhalt behält Stil und Aufzählungszeichen für das, was folgt (<li><p>…</p></li>), außer
  // beim schließenden Tag
  const flush = (closing = false) => {
    if (style !== 'pre') {
      // Leerraum am Rand des Blocks weg, in der Mitte bleibt je eine Lücke
      const first = runs[0]
      if (first) first.text = first.text.replace(/^[ \t\n]+/, '')
      const last = runs[runs.length - 1]
      if (last) last.text = last.text.replace(/[ \t\n]+$/, '')
      runs = runs.filter((r) => r.text)
    }
    const filled = runs.some((r) => r.text.trim() || r.text.includes('\n'))
    if (filled) blocks.push({ kind: 'text', style, runs, quote, depth, bullet })
    runs = []
    if (filled || closing) {
      style = 'p'
      bullet = undefined
    }
  }

  const tokens = html.split(/(<!--[\s\S]*?-->|<[^>]+>)/)
  for (const tok of tokens) {
    if (!tok) continue
    if (tok.startsWith('<!--')) continue
    if (tok[0] !== '<' || !/^<\/?[a-zA-Z]/.test(tok)) {
      if (skip) continue
      const text = decodeEntities(tok)
      push(pre ? text : text.replace(/[ \t\r\n\f]+/g, ' '))
      continue
    }
    const closing = tok[1] === '/'
    const m = /^<\/?([a-zA-Z][a-zA-Z0-9:-]*)([\s\S]*?)\/?>$/.exec(tok)
    if (!m) continue
    const tag = m[1].toLowerCase()
    if (SKIP.has(tag)) {
      if (closing) skip = Math.max(0, skip - 1)
      else if (!tok.endsWith('/>')) skip++
      continue
    }
    if (skip) continue
    const attrs = closing ? {} : parseAttrs(m[2])

    if (closing) {
      if (BLOCK.has(tag)) flush(true)
      if (tag === 'blockquote') quote = Math.max(0, quote - 1)
      if (tag === 'pre') pre = Math.max(0, pre - 1)
      if (tag === 'ul' || tag === 'ol') {
        lists.pop()
        counters.pop()
        depth = Math.max(0, depth - 1)
      }
      const at = stack.map((f) => f.tag).lastIndexOf(tag)
      if (at !== -1) stack.splice(at)
      continue
    }

    if (tag === 'br') {
      push('\n')
      continue
    }
    if (tag === 'img' || tag === 'emoji') {
      const type = attrs.itemtype ?? ''
      const emoji = tag === 'emoji' || /Emoji/i.test(type) || /emoji|emoticon/i.test(attrs.class ?? '')
      if (emoji) {
        push(attrs.alt || attrs.title || '')
        continue
      }
      const src = attrs.src
      if (src && /^(https?:|data:image\/)/i.test(src)) {
        flush()
        blocks.push({ kind: 'image', src, width: num(attrs.width), height: num(attrs.height), alt: attrs.alt, quote })
      }
      continue
    }
    if (tag === 'hr') {
      flush()
      continue
    }
    if (BLOCK.has(tag)) {
      flush()
      if (tag === 'blockquote') quote++
      if (tag === 'pre') {
        pre++
        style = 'pre'
      }
      if (/^h[1-6]$/.test(tag)) style = 'h'
      if (tag === 'ul' || tag === 'ol') {
        lists.push(tag)
        counters.push(0)
        depth++
      }
      if (tag === 'li') {
        style = 'li'
        const kind = lists[lists.length - 1] ?? 'ul'
        if (kind === 'ol') {
          counters[counters.length - 1] = (counters[counters.length - 1] ?? 0) + 1
          bullet = `${counters[counters.length - 1]}.`
        } else bullet = '•'
      }
      if (VOID.has(tag)) continue
    }
    const frame: Frame = { tag }
    if (tag === 'b' || tag === 'strong' || /^h[1-6]$/.test(tag)) frame.b = true
    if (tag === 'i' || tag === 'em') frame.i = true
    if (tag === 'u' || tag === 'ins') frame.u = true
    if (tag === 's' || tag === 'strike' || tag === 'del') frame.s = true
    if (tag === 'code' || tag === 'pre') frame.code = true
    if (tag === 'a') frame.href = safeHref(attrs.href)
    if (/Mention/i.test(attrs.itemtype ?? '')) frame.mention = attrs.itemid ?? ''
    // Inline-Stile, die Teams beim Formatieren setzt
    const css = attrs.style ?? ''
    if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(css)) frame.b = true
    if (/font-style\s*:\s*italic/i.test(css)) frame.i = true
    if (/text-decoration[^;]*line-through/i.test(css)) frame.s = true
    if (/text-decoration[^;]*underline/i.test(css)) frame.u = true
    if (!VOID.has(tag)) stack.push(frame)
  }
  flush()
  return blocks
}

// Nur Text, etwa für die Zwischenablage
export function blocksText(blocks: Block[]): string {
  return blocks
    .map((b) => (b.kind === 'image' ? '' : (b.bullet ? `${b.bullet} ` : '') + b.runs.map((r) => r.text).join('')))
    .filter(Boolean)
    .join('\n')
}

// Eine Nachricht nur aus Emojis (bis drei) zeigt das iPhone groß und ohne Blase
export function emojiOnly(text: string): boolean {
  const t = text.trim()
  if (!t || t.length > 24) return false
  return /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s)+$/u.test(t) && [...t.replace(/\s/g, '')].filter((c) => /\p{Extended_Pictographic}/u.test(c)).length <= 3
}
