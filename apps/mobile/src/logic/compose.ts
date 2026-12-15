// Empfänger beim Antworten und Eingabe von Adressen im Verfassen-Blatt. Reine Funktionen, getestet in
// test/mobile-compose.test.ts.
import type { MailAddress, MailMessage, MailSummary } from '@shared/types'

export type ComposeKind = 'new' | 'reply' | 'replyAll' | 'forward'

const ADDRESS = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/

export function isAddress(s: string): boolean {
  return ADDRESS.test(s.trim())
}

// „a@x.de, Name <b@y.de>; c@z.de“ → Adressen, doppelte nur einmal
export function parseAddresses(text: string): string[] {
  const out: string[] = []
  for (const part of text.split(/[,;\n]+/)) {
    const m = /<([^>]+)>/.exec(part)
    const addr = (m ? m[1] : part).trim()
    if (addr && !out.some((a) => a.toLowerCase() === addr.toLowerCase())) out.push(addr)
  }
  return out
}

// Das Wort, das gerade getippt wird: Grundlage für Vorschläge
export function currentToken(text: string): string {
  const parts = text.split(/[,;\n]/)
  return (parts[parts.length - 1] ?? '').trim()
}

// Vorschlag übernehmen: ersetzt das angefangene Wort, danach Komma und Leerzeichen für die nächste Adresse
export function applySuggestion(text: string, address: string): string {
  const cut = Math.max(text.lastIndexOf(','), text.lastIndexOf(';'), text.lastIndexOf('\n'))
  const head = cut === -1 ? '' : `${text.slice(0, cut + 1)} `
  return `${head}${address}, `.replace(/^\s+/, '')
}

function same(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}

// An und Cc wie in Outlook: Antworten an Reply-To oder den Absender, Allen antworten zusätzlich an alle
// anderen Empfänger ohne mich. Weiterleiten beginnt leer.
export function replyRecipients(kind: ComposeKind, mail: Pick<MailSummary, 'from' | 'to'> & Partial<Pick<MailMessage, 'cc' | 'replyTo'>>, me: string | undefined): { to: string[]; cc: string[] } {
  if (kind === 'new' || kind === 'forward') return { to: [], cc: [] }
  const notMe = (a: MailAddress) => !me || !same(a.address, me)
  const primary = (mail.replyTo?.length ? mail.replyTo : mail.from ? [mail.from] : []).map((a) => a.address)
  if (kind === 'reply') return { to: primary, cc: [] }
  const to = [...primary]
  for (const a of mail.to.filter(notMe)) if (!to.some((x) => same(x, a.address))) to.push(a.address)
  const cc: string[] = []
  for (const a of (mail.cc ?? []).filter(notMe)) if (!to.some((x) => same(x, a.address)) && !cc.some((x) => same(x, a.address))) cc.push(a.address)
  // Eigene Mail beantwortet: ich bin der Absender, die Empfänger bleiben
  const filtered = to.filter((x) => !me || !same(x, me))
  return { to: filtered.length ? filtered : to, cc }
}
