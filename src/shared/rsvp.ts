// Antworten auf Einladungen: welche Kopie eines Termins antworten kann und was sie schon geantwortet hat.
// Ohne Electron- und React-Abhängigkeit, damit die Tests die Regeln direkt laden.
import type { EventReply } from './types'

export type ReplyState = EventReply | 'none'

// Eigene Antwort als Eingeladener: Graph "accepted", "tentativelyAccepted", "notResponded", Outlook
// REST dieselben in PascalCase, mt "Accepted", "Tentative", "NotResponded". undefined heißt, es gibt
// nichts zu beantworten: als Organisator ("organizer", mt "Organizer"), bei eigenen Terminen ohne
// Einladung (Graph "none") oder wenn die Quelle nichts sagt.
export function replyState(myResponse: unknown): ReplyState | undefined {
  const v = String(myResponse ?? '').toLowerCase()
  if (v === 'accepted') return 'accept'
  if (v === 'declined') return 'decline'
  if (v === 'tentative' || v === 'tentativelyaccepted') return 'tentative'
  if (v === 'notresponded') return 'none'
  return undefined
}

// Was der Kalender nach einer Antwort bis zum nächsten Abruf als eigene Antwort zeigt (Graph-Schreibweise)
export const REPLY_RESPONSE: Record<EventReply, string> = { accept: 'accepted', tentative: 'tentativelyAccepted', decline: 'declined' }

interface ReplyEvent {
  myResponse?: string
  organizerEmail?: string
  isCancelled?: boolean
  calendarId?: string
}

// Kopien eines Termins, mit denen man antworten kann: eingeladen, nicht abgesagt, im Hauptkalender
// eines Kontos, das schreiben darf (Microsoft, nicht iCloud). Einladungen landen nur im Hauptkalender,
// ein geteilter Kalender gehört jemand anderem. Das Konto first steht vorn.
export function replySources<S extends { accountId: string; event: ReplyEvent }>(
  sources: S[],
  canReply: (accountId: string) => boolean,
  addressOf: (accountId: string) => string | undefined,
  first?: string
): S[] {
  const list = sources.filter((s) => {
    const e = s.event
    if (e.isCancelled || (e.calendarId && e.calendarId !== 'default') || !canReply(s.accountId)) return false
    if (!replyState(e.myResponse)) return false
    const me = addressOf(s.accountId)?.toLowerCase()
    return !me || e.organizerEmail?.toLowerCase() !== me
  })
  return [...list.filter((s) => s.accountId === first), ...list.filter((s) => s.accountId !== first)]
}
