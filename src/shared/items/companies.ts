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

// Große Anbieter mit allen Domains, unter denen jeder ein Postfach bekommt
const FREEMAIL = new Set(
  [
    'gmail.com googlemail.com',
    'outlook.com outlook.de outlook.at hotmail.com hotmail.de hotmail.co.uk hotmail.fr live.com live.de live.at msn.com',
    'yahoo.com yahoo.de yahoo.co.uk yahoo.fr ymail.com rocketmail.com aol.com aol.de',
    'icloud.com me.com mac.com',
    'gmx.de gmx.net gmx.at gmx.ch gmx.com gmx.eu web.de mail.com email.de',
    't-online.de freenet.de arcor.de online.de vodafone.de mail.de',
    'posteo.de mailbox.org proton.me protonmail.com pm.me tutanota.com tutanota.de tuta.io',
    'zoho.com yandex.com yandex.ru mail.ru'
  ].flatMap((x) => x.split(' '))
)

// Hostname in der Form, die URL liefert (kleingeschrieben, Umlaute als xn--), damit Mail und Webseite
// gleich aussehen
function hostOf(raw: string): string | undefined {
  try {
    // gmail.com. mit Punkt am Ende ist dieselbe Domain
    const host = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./, '').replace(/\.+$/, '')
    return host.includes('.') && !FREEMAIL.has(host) ? host : undefined
  } catch {
    return undefined
  }
}

export function emailDomain(email: string): string | undefined {
  const at = email.lastIndexOf('@')
  const d = at < 0 ? '' : email.slice(at + 1).trim()
  return d && !/[/:?#\s]/.test(d) ? hostOf(d) : undefined
}

function websiteDomain(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? hostOf(v.trim()) : undefined
}

const live = (src: Source, x: Item) => !x.deletedAt && !!src.type(x.type) && !src.type(x.type)!.deletedAt

// Personen einer Firma (über das Feld Firma der Person)
export function companyPeople(src: Source, companyId: string): Item[] {
  return src.items().filter((x) => x.type === PERSON && live(src, x) && asList(x.values[F.company]).includes(companyId))
}

// Domains aller Firmen in einem Durchgang: die der Webseite und die Maildomains ihrer Personen
function domainIndex(src: Source): Map<Item, Set<string>> {
  const byId = new Map<string, Set<string>>()
  const out = new Map<Item, Set<string>>()
  for (const c of src.items()) {
    if (c.type !== COMPANY || !live(src, c)) continue
    const set = new Set<string>()
    const site = websiteDomain(c.values[F.website])
    if (site) set.add(site)
    byId.set(c.id, set)
    out.set(c, set)
  }
  for (const p of src.items()) {
    if (p.type !== PERSON || !live(src, p)) continue
    const set = byId.get(asList(p.values[F.company])[0] ?? '')
    if (!set) continue
    for (const e of personEmails(p)) {
      const d = emailDomain(e)
      if (d) set.add(d)
    }
  }
  return out
}

export function companyDomains(src: Source, company: Item): string[] {
  for (const [c, set] of domainIndex(src)) if (c.id === company.id) return [...set]
  return []
}

// sub.firma.de gehört zu firma.de
const covers = (domain: string, own: string) => domain === own || domain.endsWith(`.${own}`)

function match(index: Map<Item, Set<string>>, emails: string[]): Item | undefined {
  const domains = [...new Set(emails.map(emailDomain).filter((d): d is string => !!d))]
  if (!domains.length) return undefined
  const hits = [...index].filter(([, own]) => [...own].some((o) => domains.some((d) => covers(d, o))))
  return hits.length === 1 ? hits[0][0] : undefined
}

// Die eine Firma, zu der diese Mailadressen passen. Passt keine oder passen mehrere: undefined.
export function companyForEmails(src: Source, emails: string[]): Item | undefined {
  return match(domainIndex(src), emails)
}

// Personen ohne Firma, deren Mailadresse zur Domain dieser Firma passt (Vorschlag auf der Firmenseite).
// Wer auch zu einer anderen Firma passen würde, fehlt, die Zuordnung wäre geraten.
export function unassignedPeople(src: Source, company: Item): Item[] {
  const index = domainIndex(src)
  if (![...index].some(([c, own]) => c.id === company.id && own.size)) return []
  return src.items().filter((p) => p.type === PERSON && live(src, p) && !asList(p.values[F.company]).length && match(index, personEmails(p))?.id === company.id)
}
