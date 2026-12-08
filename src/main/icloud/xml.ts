// Kleiner XML-Leser für die Antworten von CalDAV (WebDAV multistatus). Namensräume zählen nicht:
// Jedes Element heißt nach seinem lokalen Namen, „D:href“ und „href“ sind dasselbe. Für die paar
// Eigenschaften, die die App liest, reicht das. Ohne Electron-Abhängigkeit, damit die Tests sie laden.

export interface XmlNode {
  name: string
  attrs: Record<string, string>
  children: XmlNode[]
  text: string
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

const local = (name: string) => name.slice(name.indexOf(':') + 1)

export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: '#root', attrs: {}, children: [], text: '' }
  const stack: XmlNode[] = [root]
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) {
    const top = stack[stack.length - 1]
    if (m[1] !== undefined) top.text += m[1]
    else if (m[2] !== undefined) {
      const name = local(m[2])
      // Bis zum passenden Element zurück, ein fehlendes Ende bricht nicht alles ab
      const i = stack.map((n) => n.name).lastIndexOf(name)
      if (i > 0) stack.length = i
    } else if (m[3] !== undefined) {
      const attrs: Record<string, string> = {}
      for (const a of m[4].matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[local(a[1])] = decodeEntities(a[2] ?? a[3] ?? '')
      const node: XmlNode = { name: local(m[3]), attrs, children: [], text: '' }
      top.children.push(node)
      if (!m[5]) stack.push(node)
    } else if (m[6] !== undefined) top.text += decodeEntities(m[6])
  }
  return root
}

// Alle Nachfahren mit diesem Namen, in Dokumentreihenfolge
export function findAll(node: XmlNode, name: string): XmlNode[] {
  const out: XmlNode[] = []
  const walk = (n: XmlNode) => {
    for (const c of n.children) {
      if (c.name === name) out.push(c)
      walk(c)
    }
  }
  walk(node)
  return out
}

export function find(node: XmlNode, name: string): XmlNode | undefined {
  return findAll(node, name)[0]
}

export function textOf(node: XmlNode | undefined): string {
  return node ? node.text.trim() : ''
}
