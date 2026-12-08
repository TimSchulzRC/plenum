// Personensuche für Empfänger, Teilnehmer und neue Chats. Substrate liefert, was Teams im Feld „An“
// vorschlägt: Kollegen aus dem Verzeichnis und Kontakte, mit denen man schon geschrieben hat, nach
// Relevanz sortiert. Ohne Electron-Abhängigkeit, damit die Tests die Datei direkt laden.
import type { Person } from '@shared/types'

// Kennung eines Kontakts, den Teams nur mit Mailadresse kennt (Externe, frühere Empfänger)
export const CONTACT_PREFIX = 'mailto:'

export const isContact = (p: Person): boolean => p.type === 'contact'

const addressOf = (p: Person): string | undefined => [p.email, p.upn].find((a) => a?.includes('@'))?.toLowerCase()

// Antwort von substrate.office.com/search/api/v1/suggestions in Personen übersetzen. Wer eine
// Teams-Kennung hat, kommt mit MRI. Kontakte nur mit Mailadresse kommen als type 'contact', sie
// taugen für Mail und Termin, nicht für Chat oder Anruf.
export function parseSubstratePeople(res: any, ownMri?: string): Person[] {
  const out: Person[] = []
  for (const g of res?.Groups ?? []) {
    for (const s of g?.Suggestions ?? []) {
      if (!s) continue
      const oid: string | undefined = s.ExternalDirectoryObjectId || s.ObjectId || undefined
      const email: string | undefined = [...(s.EmailAddresses ?? []), s.UserPrincipalName].find((a) => typeof a === 'string' && a.includes('@'))
      const displayName: string = s.DisplayName || s.Text || [s.GivenName, s.Surname].filter(Boolean).join(' ') || email || ''
      const mri: string | undefined = s.MRI || (oid ? `8:orgid:${oid}` : undefined)
      if (mri) {
        if (mri === ownMri) continue
        out.push({ mri, displayName, email, upn: s.UserPrincipalName, jobTitle: s.JobTitle, department: s.Department, objectId: oid })
      } else if (email) {
        out.push({ mri: CONTACT_PREFIX + email.toLowerCase(), displayName, email, jobTitle: s.JobTitle, department: s.Department, type: 'contact' })
      }
    }
  }
  return out
}

// Wie Teams: Der Suchbegriff passt auf den Anfang des Namens, eines Namensteils oder der Adresse.
// „an“ findet so „Anna Berg“, aber nicht „Johann“.
export function matchesPerson(p: Person, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return false
  const name = (p.displayName ?? '').toLowerCase()
  if (name.startsWith(q) || name.split(/[\s,.()\-]+/).some((w) => w.startsWith(q))) return true
  return [p.email, p.upn].some((a) => {
    const v = a?.toLowerCase()
    return !!v && (v.startsWith(q) || (q.includes('@') && v.includes(q)))
  })
}

// Treffer mehrerer Quellen zu einer Liste: Reihenfolge der Quellen bleibt, Doppelte fallen weg,
// auch über die Adresse. Kennt eine Quelle zum Kontakt die Person mit Teams-Kennung, steht diese an
// seiner Stelle.
export function mergePeople(lists: Person[][], limit = 20): Person[] {
  const all = lists.flat()
  const withId = new Map<string, Person>()
  for (const p of all) {
    const addr = addressOf(p)
    if (addr && !isContact(p) && !withId.has(addr)) withId.set(addr, p)
  }
  const seen = new Set<string>()
  const out: Person[] = []
  for (const hit of all) {
    const addr = addressOf(hit)
    const p = isContact(hit) && addr ? (withId.get(addr) ?? hit) : hit
    if (seen.has(p.mri) || (addr && seen.has(addr))) continue
    seen.add(p.mri)
    if (addr) seen.add(addr)
    out.push(p)
    if (out.length >= limit) break
  }
  return out
}
