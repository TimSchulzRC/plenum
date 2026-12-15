// Schnittstelle zwischen der iPhone-App (apps/mobile) und einer laufenden Plenum-Instanz.
//
// Die App kann nicht selbst mit Microsoft sprechen: Die Anmeldung hängt an der Browser-Sitzung in
// Plenum auf dem Mac, dem PC oder dem Headless-Client. Die App schickt deshalb jeden Aufruf über den
// Plenum-Server (convex/phone.ts) an ein erreichbares Gerät desselben Plenum-Kontos. Das Gerät führt ihn
// mit seinen Konten aus (src/main/phone/) und schreibt das Ergebnis zurück. Der Server hält Aufruf und
// Ergebnis nur, bis die App es gelesen hat.
//
// Konten heißen hier nach ihrem Schlüssel (accountKey in src/shared/sync/accounts.ts), der auf allen
// Geräten gleich ist. Lokale Konto-IDs verlassen das Gerät nicht: Ergebnisse mit accountId tragen den
// Schlüssel.
//
// Nur Typen und reine Funktionen, ohne Node, Electron oder React Native: Die Datei gehört allen dreien.
import type {
  AccountStatus,
  ActivityItem,
  CalendarEvent,
  CalendarInfo,
  CallLogEntry,
  ChatFolder,
  ChatSummary,
  EventResponse,
  MailFolder,
  MailMessage,
  MailPage,
  MailReplyKind,
  Message,
  Person,
  Team
} from '../types'

// Version der Aufrufe. Ein Gerät meldet die eigene beim Lebenszeichen, der Server schickt Aufrufe nur an
// Geräte, die mindestens PHONE_API_VERSION können. Neue Methoden oder Felder: gleich lassen, die App
// prüft mit `supports`. Etwas, das ältere Geräte falsch verstehen würden: erhöhen.
export const PHONE_API_VERSION = 1

// Ein verbundenes Konto, wie das Gerät es gerade sieht
export interface PhoneAccount {
  key: string
  kind: 'microsoft' | 'icloud'
  // Anmeldeadresse bzw. Apple-ID
  label: string
  displayName?: string
  tenantName?: string
  // Gastmandant: Schlüssel des Hauptkontos
  parentKey?: string
  status: AccountStatus
  unread: number
  teamsUnread: number
  activityUnread: number
  // Hat Chats (Teams) bzw. ein Postfach
  chats: boolean
  mail: boolean
}

// Chatliste eines Kontos mit den Namen, die die Liste braucht
export interface PhoneChats {
  me?: Person
  chats: ChatSummary[]
  teams: Team[]
  folders: ChatFolder[]
  // MRI → Anzeigename der Personen, die in den Chats vorkommen
  names: Record<string, string>
  syncedAt: number
}

// Neue Mail, Antwort oder Weiterleitung aus der App. Der Text ist Klartext, das Gerät setzt Signatur und
// Zitat wie der Editor auf dem Mac.
export interface PhoneMailDraft {
  kind: 'new' | MailReplyKind
  // Beantwortete oder weitergeleitete Mail
  source?: string
  to: string[]
  cc: string[]
  // Nur bei neuen Mails, bei Antworten setzt Exchange den Betreff
  subject?: string
  text: string
}

// Bild als Base64 (Profilbilder, Bilder in Nachrichten)
export interface PhoneBlob {
  type: string
  base64: string
}

// Jede Methode mit ihren Argumenten und ihrem Ergebnis. account ist immer ein Kontoschlüssel.
export interface PhoneMethods {
  accounts: { args: Record<string, never>; result: PhoneAccount[] }

  chats: { args: { account: string }; result: PhoneChats }
  // Neueste zuerst, before: ältere Seite ab dieser Zeit (ms)
  messages: { args: { account: string; conversationId: string; before?: number }; result: Message[] }
  // clientMessageId (Ziffern wie bei Teams) bleibt beim erneuten Senden gleich: Kam die erste Antwort nicht
  // an, erkennt die App die gesendete Nachricht daran wieder
  sendMessage: { args: { account: string; conversationId: string; text: string; replyToId?: string; clientMessageId?: string }; result: Message }
  markRead: { args: { account: string; conversationId: string; messageId: string }; result: null }
  setReaction: { args: { account: string; conversationId: string; messageId: string; key: string; on: boolean }; result: null }
  activity: { args: { account: string }; result: ActivityItem[] }
  callHistory: { args: { account: string }; result: CallLogEntry[] }
  searchPeople: { args: { account: string; query: string }; result: Person[] }
  // Profilbild, null wenn es keins gibt
  photo: { args: { account: string; mri: string }; result: PhoneBlob | null }
  // Bild aus einer Nachricht (Message.attachments bzw. <img> im HTML), nur Adressen von Teams
  image: { args: { account: string; url: string }; result: PhoneBlob | null }

  calendars: { args: { account: string }; result: CalendarInfo[] }
  // Ohne calendarIds: Microsoft den Hauptkalender, iCloud alle
  calendar: { args: { account: string; start: number; end: number; calendarIds?: string[] }; result: CalendarEvent[] }
  respondToEvent: { args: { account: string; eventId: string; response: EventResponse }; result: null }

  mailFolders: { args: { account: string }; result: MailFolder[] }
  mailList: { args: { account: string; folderId: string; next?: string }; result: MailPage }
  // Mit HTML-Text und eingebetteten Bildern als data:-Adressen
  mail: { args: { account: string; messageId: string }; result: MailMessage }
  setMailRead: { args: { account: string; messageId: string; isRead: boolean }; result: null }
  setMailFlag: { args: { account: string; messageId: string; flagged: boolean }; result: null }
  archiveMail: { args: { account: string; messageId: string }; result: null }
  deleteMail: { args: { account: string; messageId: string }; result: null }
  sendMail: { args: { account: string; draft: PhoneMailDraft }; result: null }
}

export type PhoneMethod = keyof PhoneMethods
export type PhoneArgs<M extends PhoneMethod> = PhoneMethods[M]['args']
export type PhoneResult<M extends PhoneMethod> = PhoneMethods[M]['result']

export const PHONE_METHODS: readonly PhoneMethod[] = [
  'accounts',
  'chats',
  'messages',
  'sendMessage',
  'markRead',
  'setReaction',
  'activity',
  'callHistory',
  'searchPeople',
  'photo',
  'image',
  'calendars',
  'calendar',
  'respondToEvent',
  'mailFolders',
  'mailList',
  'mail',
  'setMailRead',
  'setMailFlag',
  'archiveMail',
  'deleteMail',
  'sendMail'
]

export function isPhoneMethod(name: unknown): name is PhoneMethod {
  return typeof name === 'string' && (PHONE_METHODS as readonly string[]).includes(name)
}

// Fehler, die das Gerät oder der Server zurückgibt. message ist für die Anzeige gedacht (Sprache des
// Geräts), die App entscheidet über code.
export type PhoneErrorCode =
  // Kein Gerät mit diesem Konto erreichbar
  | 'no-device'
  // Das Gerät hat nicht rechtzeitig geantwortet
  | 'timeout'
  // Das Konto gibt es auf dem Gerät nicht oder es ist nicht angemeldet
  | 'account-unavailable'
  // Methode oder Argumente passen nicht
  | 'invalid'
  // Mail, Termin oder Chat gibt es nicht (mehr)
  | 'not-found'
  // Ergebnis zu groß für den Server
  | 'too-large'
  // Alles andere, etwa ein Fehler bei Microsoft
  | 'failed'

export interface PhoneError {
  code: PhoneErrorCode
  message: string
}

// Größen wie beim MCP-Vermittler (convex/mcpRelayLib.ts): Argumente bis 256 KB, Ergebnisse bis 800 KB in
// der Datenbank, größere bis 15 MB im Dateispeicher.
export const MAX_PHONE_ARGS_BYTES = 256 * 1024
