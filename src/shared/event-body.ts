// Einladungstext eines Termins als Klartext. Die Quellen liefern ihn unterschiedlich: Graph als
// body.content, Outlook als Body.Content, die Teams-Dienste als body (Text oder Objekt) oder bodyContent.
// Links bleiben erhalten: „Zoom-Meeting beitreten (https://…)“, damit die Anzeige sie anklickbar macht.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function eventBodyText(e: any): string | undefined {
  if (!e) return undefined
  const b = e.body ?? e.Body ?? e.bodyContent ?? e.BodyContent ?? e.description
  const raw = typeof b === 'string' ? b : (b?.content ?? b?.Content)
  const type = String((typeof b === 'object' && (b?.contentType ?? b?.ContentType)) || e.bodyType || '').toLowerCase()
  let text: string | undefined
  if (typeof raw === 'string' && raw.trim()) text = type === 'text' || !/<[a-z!/]/i.test(raw) ? raw : htmlToText(raw)
  else if (typeof e.bodyPreview === 'string') text = e.bodyPreview
  else if (typeof e.BodyPreview === 'string') text = e.BodyPreview
  text = text
    ?.replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .join('\n')
    // Trennlinien aus Teams- und Zoom-Einladungen
    .replace(/(^|\n)[_\-=─]{6,}(?=\n|$)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text || undefined
}

export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      // Zeilenumbrüche im Quelltext zählen in HTML nicht
      .replace(/\s+/g, ' ')
      .replace(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a\s*>/gi, (_m, h1?: string, h2?: string, inner = '') => {
        const href = decodeEntities(h1 ?? h2 ?? '').trim()
        const label = decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
        if (!/^https?:\/\//i.test(href)) return label
        // Oft steht der Link selbst als Text da, dann nicht doppelt
        if (!label || label === href || href.startsWith(label) || label.startsWith(href)) return href
        return `${label} (${href})`
      })
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?(p|div|tr|li|h[1-6]|table|blockquote)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
}

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  auml: 'ä',
  ouml: 'ö',
  uuml: 'ü',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  szlig: 'ß',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  euro: '€',
  bdquo: '„',
  ldquo: '“',
  rdquo: '”'
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, n: string) => {
    if (n[0] === '#') {
      const code = n[1] === 'x' || n[1] === 'X' ? parseInt(n.slice(2), 16) : parseInt(n.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m
    }
    return NAMED[n] ?? m
  })
}
