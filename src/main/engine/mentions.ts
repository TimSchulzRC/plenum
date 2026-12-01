import type { MessageMention } from '@shared/types'
import { htmlToText } from './parse'

const MENTION_TYPE = 'http://schema.skype.com/Mention'

export interface OutgoingMentions {
  html: string
  // Für properties.mentions, leer ohne Erwähnung
  entries: { '@type': string; itemid: string; mri: string; mentionType: string; displayName: string }[]
  mentions: MessageMention[]
}

// Teams ersetzt beim Bearbeiten (PUT) alle properties. Die Web-App schickt deshalb diese mit,
// sonst gehen z. B. Wichtigkeit, Betreff oder Dateien der Nachricht verloren.
const EDIT_PROPERTIES = ['importance', 'subject', 'title', 'cards', 'links', 'onbehalfof', 'files', 'formatVariant']

export function editProperties(props: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of EDIT_PROPERTIES) if (props?.[k] != null) out[k] = props[k]
  return out
}

// Das Eingabefeld markiert Erwähnungen als <span data-mri="8:orgid:…">Name</span>, beim Bearbeiten
// übernommene Team- oder Kanal-Erwähnungen zusätzlich mit data-type. Teams braucht
// sie als <span itemtype="…/Mention" itemid="N"> und dazu properties.mentions mit itemid → MRI,
// sonst sieht die erwähnte Person nur Text und bekommt keine Benachrichtigung.
export function outgoingMentions(html: string): OutgoingMentions {
  const entries: OutgoingMentions['entries'] = []
  const out = html.replace(/<span\b([^>]*\bdata-mri="([^"]+)"[^>]*)>([^<]*)<\/span>/gi, (_m, attrs: string, mri: string, inner: string) => {
    // Wie die Teams-Web-App: itemid als String, Attribute in dieser Reihenfolge
    const itemid = String(entries.length)
    const mentionType = attrs.match(/\bdata-type="([^"]+)"/i)?.[1] ?? 'person'
    entries.push({ '@type': MENTION_TYPE, itemid, mri, mentionType, displayName: htmlToText(inner) })
    return `<span itemtype="${MENTION_TYPE}" itemscope="" itemid="${itemid}">${inner}</span>`
  })
  return { html: out, entries, mentions: entries.map((e) => ({ id: e.itemid, mri: e.mri })) }
}
