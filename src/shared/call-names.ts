// Teilnehmer im Anruf einer Person aus dem Verzeichnis zuordnen (Profilkarte im Anruf)
import type { Person } from './types'

// Vergleichsform: "Schulz, Tim" und "Tim Schulz" sind gleich
function nameKey(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\(.*?\)/g, ' ')
    .split(/[\s,]+/)
    .filter(Boolean)
    .sort()
    .join(' ')
}

// Gastkonto im eigenen Verzeichnis (UPN wie "anna_firma.de#EXT#@tenant.onmicrosoft.com")
function isGuest(p: Person): boolean {
  return p.type === 'guest' || /#EXT#/i.test(p.upn ?? '')
}

// Aus Suchergebnissen die Person heraussuchen, die zum Namen im Anruf passt.
// Bei mehreren Personen gleichen Namens ist unklar, wer gemeint ist: dann keine.
// Externe Teilnehmer passen nur zu Gastkonten, nie zu einem internen Namensvetter.
export function matchPerson(name: string, people: Person[], external = false): Person | undefined {
  const key = nameKey(name)
  if (!key) return undefined
  const hits = new Map(people.filter((p) => nameKey(p.displayName ?? '') === key && (!external || isGuest(p))).map((p) => [p.mri, p]))
  return hits.size === 1 ? [...hits.values()][0] : undefined
}

// Suchanfragen für einen Namen: "Schulz, Tim" auch als "Tim Schulz"
export function nameQueries(name: string): string[] {
  const n = name.trim()
  const m = n.match(/^([^,]+),\s*([^,]+)$/)
  return m ? [n, `${m[2]} ${m[1]}`] : [n]
}
