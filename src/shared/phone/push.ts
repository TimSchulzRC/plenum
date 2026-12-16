// Mitteilungen auf dem iPhone.
//
// Microsoft schickt fremden Apps keine Pushes, und iOS hält im Hintergrund keine Verbindung offen. Eine
// laufende Plenum-Instanz (Mac, PC oder Headless-Client) bemerkt neue Nachrichten, Mails und Anrufe ohnehin
// und gibt sie an den Plenum-Server weiter (apns:notify in convex/apns.ts). Der Server prüft die
// Einstellungen unten und schickt die Mitteilung über APNs an die iPhones des Plenum-Kontos. Laufen
// mehrere Instanzen, kommt jede Mitteilung trotzdem nur einmal (PushEvent.key).
//
// Reine Typen und Funktionen: gehören Server, Gerät und App.

export type PushKind = 'chat' | 'channel' | 'activity' | 'mail' | 'meeting' | 'call'

export const PUSH_KINDS: readonly PushKind[] = ['chat', 'channel', 'activity', 'mail', 'meeting', 'call']

// Ein Ereignis, wie das Gerät es meldet
export interface PushEvent {
  // Eindeutig je Ereignis, auf allen Geräten gleich: Melden zwei Instanzen dieselbe Nachricht, geht nur
  // eine Mitteilung raus. Etwa `chat:<konto>:<chat>:<nachricht>`.
  key: string
  // Kontoschlüssel (accountKey)
  account: string
  kind: PushKind
  title: string
  body: string
  // Absender zum Stummschalten: MRI bei Teams, Mailadresse (klein) bei Mails
  sender?: string
  // Chat, Kanal oder Mail. Mitteilungen desselben Chats stehen auf dem iPhone zusammen.
  conversationId?: string
  // Wohin ein Tipp führt, als Pfad der App (PushRoute)
  route: PushRoute
  time: number
  // Ungelesen insgesamt auf dem meldenden Gerät, für das Kennzeichen am App-Symbol
  badge?: number
}

// Ziel in der App
export type PushRoute =
  | { screen: 'chat'; account: string; conversationId: string }
  | { screen: 'mail'; account: string; messageId: string }
  | { screen: 'event'; account: string; eventId?: string; joinUrl?: string }
  | { screen: 'calls'; account: string }
  | { screen: 'activity'; account: string }

// Je Art an oder aus
export type PushKinds = Record<PushKind, boolean>

export interface PushAccountPrefs {
  // Gar keine Mitteilungen aus diesem Konto
  muted?: boolean
  // Einzelne Arten nur für dieses Konto aus (fehlt: wie global)
  kinds?: Partial<PushKinds>
}

export interface MutedPerson {
  // MRI oder Mailadresse, klein geschrieben
  id: string
  name: string
}

export interface MutedConversation {
  account: string
  id: string
  title: string
}

export interface NotificationPrefs {
  enabled: boolean
  // Absender und Text zeigen. Aus: nur „Neue Nachricht“ und das Konto, der Inhalt geht dann gar nicht
  // erst an Apple.
  preview: boolean
  kinds: PushKinds
  // Je Kontoschlüssel
  accounts: Record<string, PushAccountPrefs>
  mutedPeople: MutedPerson[]
  mutedConversations: MutedConversation[]
}

export const DEFAULT_PREFS: NotificationPrefs = {
  enabled: true,
  preview: true,
  kinds: { chat: true, channel: true, activity: true, mail: true, meeting: true, call: true },
  accounts: {},
  mutedPeople: [],
  mutedConversations: []
}

// Höchstzahlen, damit ein Dokument klein bleibt
export const MAX_MUTED = 500

// Fehlende Felder aus einer älteren App mit den Standardwerten auffüllen
export function normalizePrefs(raw: Partial<NotificationPrefs> | null | undefined): NotificationPrefs {
  const p = raw ?? {}
  return {
    enabled: p.enabled ?? DEFAULT_PREFS.enabled,
    preview: p.preview ?? DEFAULT_PREFS.preview,
    kinds: { ...DEFAULT_PREFS.kinds, ...p.kinds },
    accounts: { ...p.accounts },
    mutedPeople: (p.mutedPeople ?? []).slice(0, MAX_MUTED),
    mutedConversations: (p.mutedConversations ?? []).slice(0, MAX_MUTED)
  }
}

// Soll das Ereignis eine Mitteilung werden?
export function wantsPush(prefs: NotificationPrefs, e: Pick<PushEvent, 'account' | 'kind' | 'sender' | 'conversationId'>): boolean {
  if (!prefs.enabled || !prefs.kinds[e.kind]) return false
  const acct = prefs.accounts[e.account]
  if (acct?.muted || acct?.kinds?.[e.kind] === false) return false
  const sender = e.sender?.toLowerCase()
  if (sender && prefs.mutedPeople.some((p) => p.id === sender)) return false
  if (e.conversationId && prefs.mutedConversations.some((c) => c.account === e.account && c.id === e.conversationId)) return false
  return true
}
