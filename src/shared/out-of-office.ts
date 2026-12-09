// Abwesenheit (automatische Antworten): Hilfen für Dialog, Hauptprozess und MCP-Server.
// Ohne DOM, damit `pnpm test` sie prüfen kann.
import type { OutOfOffice } from './types'

// off: keine Antworten. on: gilt jetzt. planned: beginnt später. expired: Zeitraum vorbei, Exchange
// antwortet nicht mehr, auch wenn der Status noch „scheduled“ heißt.
export type OutOfOfficeState = 'off' | 'on' | 'planned' | 'expired'

export function outOfOfficeState(o: OutOfOffice | undefined, now: number): OutOfOfficeState {
  if (!o || o.status === 'disabled') return 'off'
  if (o.status === 'alwaysEnabled') return 'on'
  if (o.end != null && o.end <= now) return 'expired'
  if (o.start != null && o.start > now) return 'planned'
  return 'on'
}

// Benannte Zeichen, die Outlook in Abwesenheitsnotizen schreibt (Umlaute, Anführungszeichen, Striche)
const ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  auml: 'ä',
  ouml: 'ö',
  uuml: 'ü',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  szlig: 'ß',
  eacute: 'é',
  egrave: 'è',
  agrave: 'à',
  euro: '€',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  bdquo: '„',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  laquo: '«',
  raquo: '»',
  copy: '©'
}

// Nachricht aus Outlook als Text für das Eingabefeld. Absätze und Zeilenumbrüche bleiben, Formatierung nicht.
export function replyText(html: string): string {
  if (!/<[a-z!/]/i.test(html)) return html.replace(/\r\n?/g, '\n').trim()
  return html
    .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\r?\n/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))
        return Number.isFinite(code) ? String.fromCodePoint(code) : m
      }
      return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m
    })
    .replace(/[ \t ]+\n/g, '\n')
    .replace(/\n[ \t ]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// Text aus dem Eingabefeld als HTML für Exchange, wie Outlook es schreibt: ein div je Zeile
export function replyHtml(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').trim().split('\n')
  if (lines.length === 1 && !lines[0]) return ''
  return lines.map((l) => (l.trim() ? `<div>${escape(l)}</div>` : '<div><br></div>')).join('')
}

// Neuer Text oder der unveränderte alte: Dann bleibt das HTML aus Outlook mit seiner Formatierung.
export function keepOrReplace(originalHtml: string, text: string): string {
  return replyText(originalHtml) === text.trim() ? originalHtml : replyHtml(text)
}

// Vorschlag für einen neuen Zeitraum: ab der nächsten vollen Stunde bis zum nächsten Morgen um 8 Uhr
export function defaultRange(now: number): { start: number; end: number } {
  const start = new Date(now)
  start.setMinutes(0, 0, 0)
  start.setHours(start.getHours() + 1)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  end.setHours(8, 0, 0, 0)
  return { start: start.getTime(), end: end.getTime() }
}
