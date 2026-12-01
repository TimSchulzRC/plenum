import type { MessageMention } from '@shared/types'
import { htmlToText } from './parse'

const MENTION_TYPE = 'http://schema.skype.com/Mention'

export interface OutgoingMentions {
  html: string
  // Für properties.mentions, leer ohne Erwähnung
  entries: { '@type': string; itemid: number; mri: string; mentionType: 'person'; displayName: string }[]
  mentions: MessageMention[]
}

// Das Eingabefeld markiert Erwähnungen als <span data-mri="8:orgid:…">Name</span>. Teams braucht
// sie als <span itemtype="…/Mention" itemid="N"> und dazu properties.mentions mit itemid → MRI,
// sonst sieht die erwähnte Person nur Text und bekommt keine Benachrichtigung.
export function outgoingMentions(html: string): OutgoingMentions {
  const entries: OutgoingMentions['entries'] = []
  const out = html.replace(/<span\b([^>]*?)\bdata-mri="([^"]+)"[^>]*>([^<]*)<\/span>/gi, (_m, _attrs: string, mri: string, inner: string) => {
    const itemid = entries.length
    entries.push({ '@type': MENTION_TYPE, itemid, mri, mentionType: 'person', displayName: htmlToText(inner) })
    return `<span itemscope="" itemtype="${MENTION_TYPE}" itemid="${itemid}">${inner}</span>`
  })
  return { html: out, entries, mentions: entries.map((e) => ({ id: String(e.itemid), mri: e.mri })) }
}
