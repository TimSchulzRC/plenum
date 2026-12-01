import type { MailAddress, MailThreadFiles } from '@shared/types'
import type { Person } from './mail-signature'

// Anhänge zitierter Nachrichten. Ein Verlauf ist eine einzige Mail, ältere Nachrichten stehen darin nur
// als Zitat, ohne ihre Anhänge. Die liegen an den Mails, mit denen sie kamen. Die sucht die App im selben
// Verlauf (getMailThreadFiles) und ordnet sie über Absender und Sendezeit den zitierten Köpfen zu.

// Zitierte Nachricht: Absender und Sendezeit aus ihrem Kopf
export interface QuotedPart {
  sender?: Person
  at?: number
}

const MINUTE = 60_000
// Der Kopf zeigt die Ortszeit dessen, der geantwortet hat. Zeitzonen liegen auf Viertelstunden, mehr
// als 14 Stunden auseinander liegen sie nie.
const ZONE = 15 * MINUTE
const MAX_OFFSET = 14 * 60 * MINUTE
// Der Kopf nennt nur die Minute, die Uhren der Server liegen etwas auseinander
const SLACK = 2 * MINUTE

const words = (s?: string) =>
  new Set(
    (s ?? '')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 1)
  )

const isAddress = (s?: string) => !!s && /^[^\s@]+@[^\s@]+$/.test(s.trim())

// Gleicher Absender: Adresse, sonst alle Wörter des kürzeren Namens im längeren („Doe, John“ = „John Doe“),
// mindestens zwei
function samePerson(p: Person, a?: MailAddress): boolean {
  if (!a) return false
  const addr = p.address?.trim().toLowerCase() || (isAddress(p.name) ? p.name!.trim().toLowerCase() : '')
  if (addr && a.address) return addr === a.address.toLowerCase()
  const x = words(p.name)
  const y = words(a.name)
  if (x.size < 2 || y.size < 2) return false
  const [small, big] = x.size <= y.size ? [x, y] : [y, x]
  return [...small].every((w) => big.has(w))
}

// Abstand, wenn die Zeit passt: bis auf zwei Minuten gleich, auch um eine Zeitzone versetzt
function distance(at: number, sent: number): number | undefined {
  const d = Math.abs(at - sent)
  if (d > MAX_OFFSET + SLACK) return undefined
  const off = d % ZONE
  return Math.min(off, ZONE - off) <= SLACK ? d : undefined
}

// Welche Mail zu welcher zitierten Nachricht gehört: gleicher Absender und passende Zeit. Jede Mail
// höchstens einmal, die zeitlich nächste gewinnt. Ohne Absender oder Datum im Kopf keine.
export function matchThreadFiles(parts: (QuotedPart | undefined)[], mails: MailThreadFiles[]): (MailThreadFiles | undefined)[] {
  const pairs: { part: number; mail: number; d: number }[] = []
  parts.forEach((p, i) => {
    if (!p?.sender || p.at === undefined) return
    mails.forEach((m, j) => {
      if (!samePerson(p.sender!, m.from)) return
      const d = distance(p.at!, m.sent)
      if (d !== undefined) pairs.push({ part: i, mail: j, d })
    })
  })
  pairs.sort((a, b) => a.d - b.d)
  const out: (MailThreadFiles | undefined)[] = parts.map(() => undefined)
  const used = new Set<number>()
  for (const x of pairs) {
    if (out[x.part] || used.has(x.mail)) continue
    out[x.part] = mails[x.mail]
    used.add(x.mail)
  }
  return out
}
