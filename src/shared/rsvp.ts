// Antworten auf Einladungen: welche Kopie eines Termins antworten kann und was sie schon geantwortet hat.
// Ohne Electron- und React-Abhängigkeit, damit die Tests die Regeln direkt laden.
import { ownResponse, type OwnResponse } from './attendees'
import type { EventReply } from './types'

export type ReplyState = EventReply | 'none'

// Die eigene Antwort (ownResponse) als gedrückter Knopf. Als Organisator gibt es nichts zu antworten.
const STATE: Partial<Record<OwnResponse, ReplyState>> = { accepted: 'accept', tentative: 'tentative', declined: 'decline', pending: 'none' }

// Was der Kalender nach einer Antwort bis zum nächsten Abruf als eigene Antwort zeigt (Graph-Schreibweise)
export const REPLY_RESPONSE: Record<EventReply, string> = { accept: 'accepted', tentative: 'tentativelyAccepted', decline: 'declined' }

interface ReplyEvent {
  myResponse?: string
  organizer?: string
  organizerEmail?: string
  isCancelled?: boolean
  calendarId?: string
}

// Kopien eines Termins, mit denen man antworten kann, mit ihrer bisherigen Antwort: eingeladen, nicht
// abgesagt, im Hauptkalender eines Kontos, das schreiben darf (Microsoft, nicht iCloud). Einladungen
// landen nur im Hauptkalender, ein geteilter Kalender gehört jemand anderem. Das Konto first steht vorn.
export function replySources<S extends { accountId: string; event: ReplyEvent }>(
  sources: S[],
  canReply: (accountId: string) => boolean,
  meOf: (accountId: string) => { address?: string; name?: string },
  first?: string
): (S & { state: ReplyState })[] {
  const list = sources.flatMap((s) => {
    const e = s.event
    if (e.isCancelled || (e.calendarId && e.calendarId !== 'default') || !canReply(s.accountId)) return []
    const me = meOf(s.accountId)
    // Nach Adresse selbst organisiert: nichts zu antworten, auch wenn die Kopie eine Antwort trägt
    if (me.address && e.organizerEmail?.toLowerCase() === me.address.toLowerCase()) return []
    // Microsoft schreibt "NotResponded" nur bei Einladungen. mt-v2.1 nennt den Organisator nur mit
    // Namen, und eigene Konten heißen oft gleich, deshalb zählt hier kein Namensvergleich.
    const own = /^notresponded$/i.test(e.myResponse ?? '') ? 'pending' : ownResponse(e, me)
    const state = own && STATE[own]
    return state ? [{ ...s, state }] : []
  })
  return [...list.filter((s) => s.accountId === first), ...list.filter((s) => s.accountId !== first)]
}
