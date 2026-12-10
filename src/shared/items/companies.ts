// Firmen über ihre Domains finden: aus der Webseite und den Mailadressen ihrer Personen. Damit bekommt eine
// neue Person ihre Firma, und die Firmenseite schlägt Personen derselben Domain vor. Freemail-Adressen
// (gmail.com, web.de …) sagen nichts über eine Firma und zählen nie.
import { asList, type Item, type TypeDef } from './model'
import { COMPANY, F, PERSON } from './system'
import { personEmails } from './values'

interface Source {
  type(id: string): TypeDef | undefined
  items(): Item[]
}

const FREEMAIL = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'outlook.de',
  'hotmail.com',
  'hotmail.de',
  'live.com',
  'live.de',
  'msn.com',
  'yahoo.com',
  'yahoo.de',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'aol.de',
  'gmx.de',
  'gmx.net',
  'gmx.at',
  'gmx.ch',
  'web.de',
  't-online.de',
  'freenet.de',
  'arcor.de',
  'online.de',
  'posteo.de',
  'mailbox.org',
  'proton.me',
  'protonmail.com',
  'pm.me'
])

export function emailDomain(email: string): string | undefined {
  const at = email.lastIndexOf('@')
  const d = at < 0 ? '' : email.slice(at + 1).trim().toLowerCase()
  return d && d.includes('.') && !FREEMAIL.has(d) ? d : undefined
}

function websiteDomain(v: unknown): string | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`).hostname.toLowerCase().replace(/^www\./, '')
    return host.includes('.') && !FREEMAIL.has(host) ? host : undefined
  } catch {
    return undefined
  }
}

const live = (src: Source, x: Item) => !x.deletedAt && !!src.type(x.type) && !src.type(x.type)!.deletedAt

// Personen einer Firma (über das Feld Firma der Person)
export function companyPeople(src: Source, companyId: string): Item[] {
  return src.items().filter((x) => x.type === PERSON && live(src, x) && asList(x.values[F.company]).includes(companyId))
}

// Domains einer Firma: die der Webseite und die Maildomains ihrer Personen
export function companyDomains(src: Source, company: Item): string[] {
  const out = new Set<string>()
  const site = websiteDomain(company.values[F.website])
  if (site) out.add(site)
  for (const p of companyPeople(src, company.id)) for (const e of personEmails(p)) {
    const d = emailDomain(e)
    if (d) out.add(d)
  }
  return [...out]
}

// sub.firma.de gehört zu firma.de
const covers = (domain: string, own: string) => domain === own || domain.endsWith(`.${own}`)

// Die eine Firma, zu der diese Mailadressen passen. Passt keine oder passen mehrere: undefined.
export function companyForEmails(src: Source, emails: string[]): Item | undefined {
  const domains = [...new Set(emails.map(emailDomain).filter((d): d is string => !!d))]
  if (!domains.length) return undefined
  const hits = src.items().filter((c) => c.type === COMPANY && live(src, c) && companyDomains(src, c).some((own) => domains.some((d) => covers(d, own))))
  return hits.length === 1 ? hits[0] : undefined
}

// Personen ohne Firma, deren Mailadresse zur Domain dieser Firma passt (Vorschlag auf der Firmenseite).
// Wer auch zu einer anderen Firma passen würde, fehlt, die Zuordnung wäre geraten.
export function unassignedPeople(src: Source, company: Item): Item[] {
  if (!companyDomains(src, company).length) return []
  return src
    .items()
    .filter((p) => p.type === PERSON && live(src, p) && !asList(p.values[F.company]).length && companyForEmails(src, personEmails(p))?.id === company.id)
}
