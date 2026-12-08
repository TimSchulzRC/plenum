// Mailsuche in der App. Exchange versteht die Eingabe selbst (Wörter und KQL wie from:anna subject:Angebot).
// Für iCloud (IMAP) zerlegt parseMailSearch sie in einzelne Bedingungen, die alle zutreffen müssen.

export type MailSearchField = 'text' | 'from' | 'to' | 'cc' | 'subject' | 'body' | 'participants'

export interface MailSearchTerm {
  field: MailSearchField
  value: string
}

// Deutsche Feldnamen gehen auch, Exchange bekommt die englischen
const FIELDS: Record<string, MailSearchField> = {
  from: 'from',
  von: 'from',
  to: 'to',
  an: 'to',
  cc: 'cc',
  subject: 'subject',
  betreff: 'subject',
  body: 'body',
  text: 'body',
  participants: 'participants',
  mit: 'participants'
}
const KQL: Record<MailSearchField, string> = { text: '', from: 'from', to: 'to', cc: 'cc', subject: 'subject', body: 'body', participants: 'participants' }

// Wörter, "Phrasen in Anführungszeichen" und feld:wert. AND fällt weg (gilt ohnehin), OR kennt die
// iCloud-Suche nicht und behandelt es wie AND.
function tokens(query: string): string[] {
  return [...query.matchAll(/(\S+?:)?"([^"]*)"?|\S+/g)].map((m) => (m[2] !== undefined ? `${m[1] ?? ''}${m[2]}` : m[0]))
}

export function parseMailSearch(query: string): MailSearchTerm[] {
  const out: MailSearchTerm[] = []
  for (const tok of tokens(query)) {
    if (/^(and|or|und|oder)$/i.test(tok)) continue
    const m = tok.match(/^([a-zäöü]+):(.*)$/i)
    const field = m ? FIELDS[m[1].toLowerCase()] : undefined
    const value = (field ? m![2] : tok).trim()
    if (value) out.push({ field: field ?? 'text', value })
  }
  return out
}

// Für Exchange: deutsche Feldnamen auf die englischen, alles andere bleibt, wie es ist
export function exchangeMailSearch(query: string): string {
  return query
    .trim()
    .replace(/(^|\s)([a-zäöü]+):/gi, (all, pre: string, name: string) => {
      const f = FIELDS[name.toLowerCase()]
      return f ? `${pre}${KQL[f]}:` : all
    })
}

// Alle Mails von und an eine Person
export const personMailSearch = (address: string): string => `participants:${address.trim()}`

// IMAP-Bedingung (Suchobjekt von imapflow) für eine Bedingung
export type ImapCriteria = Record<string, unknown>
export function imapCriteria(t: MailSearchTerm): ImapCriteria {
  switch (t.field) {
    case 'from':
      return { from: t.value }
    case 'to':
      return { to: t.value }
    case 'cc':
      return { cc: t.value }
    case 'subject':
      return { subject: t.value }
    case 'body':
      return { body: t.value }
    case 'participants':
      return { or: [{ from: t.value }, { to: t.value }, { cc: t.value }] }
    default:
      return { text: t.value }
  }
}
