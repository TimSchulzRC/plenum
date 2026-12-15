// Gemeinsame Typen für Hauptprozess, Preloads und Oberfläche.
import type { LanguageSetting, TimeFormat } from './i18n'
import type { AgentPermissionMode } from './agent'

export type AccountStatus = 'starting' | 'login-required' | 'connecting' | 'ready' | 'error'

export interface AccountInfo {
  id: string
  // iCloud- oder Google-Konto: nur Mail (lesen) und Kalender, kein Teams. Fehlt bei Microsoft-Konten.
  kind?: 'icloud' | 'google'
  // iCloud: Apple-ID der Anmeldung (upn ist die iCloud-Mailadresse)
  appleId?: string
  label: string
  displayName?: string
  upn?: string
  tenantId?: string
  tenantName?: string
  // Gastmandant: Konto, über das die Anmeldung läuft
  parentId?: string
  mri?: string
  status: AccountStatus
  statusDetail?: string
  // iCloud: vom Plenum-Konto gekommen, das Passwort fehlt auf diesem Gerät noch
  needsPassword?: boolean
  // Chats mit Punkt in der Chatliste
  unread: number
  // Teams mit ungelesenem Kanalbeitrag
  teamsUnread: number
  activityUnread: number
  presence?: Presence
}

// Teile der App, die ein Konto mit Daten füllt. false: aus, fehlt: an.
export interface AccountParts {
  mail?: boolean
  calendar?: boolean
}

export type AccountPart = keyof AccountParts

export interface TenantInfo {
  tenantId: string
  tenantName?: string
  // Gastzugang (sonst Mitglied, also meist der Heimatmandant)
  guest: boolean
  // Das Konto läuft gerade in diesem Mandanten
  current: boolean
  // In Teams ausgeblendet
  hidden: boolean
}

export type Availability =
  | 'Available'
  | 'AvailableIdle'
  | 'Busy'
  | 'BusyIdle'
  | 'DoNotDisturb'
  | 'BeRightBack'
  | 'Away'
  | 'Offline'
  | 'PresenceUnknown'

export interface Presence {
  availability: Availability
  activity?: string
  statusMessage?: string
  outOfOffice?: boolean
}

// Automatische Antworten des Exchange-Postfachs. Teams zeigt in dieser Zeit den lila Status „Nicht im Büro“
// und die interne Nachricht als Notiz. scheduled: nur zwischen start und end, Exchange schaltet selbst.
// Nachrichten sind HTML wie in Outlook.
export type OutOfOfficeStatus = 'disabled' | 'alwaysEnabled' | 'scheduled'
export type OutOfOfficeAudience = 'none' | 'contactsOnly' | 'all'
export interface OutOfOffice {
  status: OutOfOfficeStatus
  start?: number
  end?: number
  internalMessage: string
  externalMessage: string
  externalAudience: OutOfOfficeAudience
}

export interface Person {
  mri: string
  displayName: string
  email?: string
  upn?: string
  jobTitle?: string
  department?: string
  objectId?: string
  // contact: nur eine Mailadresse, kein Teams-Konto (Externe, frühere Empfänger). mri ist dann mailto:<adresse>.
  type?: 'user' | 'bot' | 'phone' | 'guest' | 'contact'
}

// GIF aus der Giphy-Suche von Teams
export interface Gif {
  // Das GIF, das in die Nachricht kommt
  url: string
  // Kleinere Vorschau für die Auswahl
  preview: string
  width: number
  height: number
  title: string
}

export type ConversationKind = 'oneOnOne' | 'group' | 'meeting' | 'channel' | 'self' | 'system'

export interface MessagePreview {
  id: string
  from: string
  fromName: string
  text: string
  time: number
  isMine: boolean
  // Anruf- oder Systemereignis statt einer Nachricht
  event?: boolean
}

export interface ChatSummary {
  id: string
  kind: ConversationKind
  title: string
  topic?: string
  members: string[]
  memberNames?: Record<string, string>
  memberCount?: number
  lastMessage?: MessagePreview
  lastActivity: number
  unread: boolean
  pinned?: boolean
  muted?: boolean
  hidden?: boolean
  teamId?: string
  meeting?: { joinUrl?: string; start?: number; end?: number }
  consumptionHorizon?: number
}

export interface Reaction {
  key: string
  users: { mri: string; time: number }[]
}

export interface Attachment {
  kind: 'file' | 'image' | 'link'
  name: string
  url?: string
  fileType?: string
  size?: number
  previewUrl?: string
}

export type MessageKind = 'text' | 'system' | 'call' | 'deleted' | 'card' | 'unknown'

export interface MessageMention {
  id: string
  mri: string
  // person, team, channel, tag, everyone …, fehlt bei Personen aus dem Eingabefeld
  type?: string
}

export interface Message {
  id: string
  conversationId: string
  clientMessageId?: string
  type: string
  kind: MessageKind
  from: string
  fromName: string
  isMine: boolean
  time: number
  editedTime?: number
  html: string
  text: string
  subject?: string
  importance?: 'normal' | 'high' | 'urgent'
  reactions: Reaction[]
  attachments: Attachment[]
  // Erwähnte Personen: itemid des Markups im HTML → MRI
  mentions?: MessageMention[]
  parentId?: string
  // Weitergeleitete Nachricht: wer sie ursprünglich geschrieben hat und wann (properties.originalMessageContext)
  forwarded?: { from: string; fromName?: string; time?: number }
  systemText?: string
  // Aufzeichnung oder Transkript einer Besprechung (RichText/Media_CallRecording)
  recording?: CallRecording
  pending?: boolean
  failed?: boolean
}

// Teams meldet eine Aufzeichnung mit mehreren Nachrichten: gestartet, in Verarbeitung, fertig
export interface CallRecording {
  status: 'started' | 'processing' | 'ready' | 'failed'
  // Nur Transkript, kein Video (contentTypes="Transcript")
  transcriptOnly: boolean
  title?: string
  durationSec?: number
  // Datei in OneDrive/SharePoint, dort zeigt Microsoft Video und Transkript an
  url?: string
}

export interface Channel {
  id: string
  teamId: string
  displayName: string
  isGeneral: boolean
  unread: boolean
  lastActivity?: number
  isFavorite?: boolean
  membershipType?: 'standard' | 'private' | 'shared'
  description?: string
}

export interface Team {
  id: string
  displayName: string
  description?: string
  smtpAddress?: string
  pictureETag?: string
  channels: Channel[]
  isArchived?: boolean
  isFavorite?: boolean
  hidden?: boolean
  unread: boolean
}

export interface ChannelThread {
  id: string
  root: Message
  replies: Message[]
  replyCount: number
  lastActivity: number
}

export interface CalendarEvent {
  id: string
  subject: string
  start: number
  end: number
  isAllDay: boolean
  location?: string
  organizer?: string
  organizerEmail?: string
  joinUrl?: string
  isOnlineMeeting: boolean
  isCancelled?: boolean
  showAs?: string
  myResponse?: string
  threadId?: string
  isPrivate?: boolean
  // Gleich für alle Eingeladenen, damit der gemeinsame Kalender doppelte Termine aus mehreren Konten erkennt
  iCalUId?: string
  // Eingeladene ohne den Organisator. Fehlt, wenn die Quelle keine Teilnehmer liefert.
  attendees?: EventAttendee[]
  // Kalender des Kontos, aus dem der Termin kommt (CalendarInfo.id)
  calendarId?: string
}

// Ein Kalender eines Kontos für die Seitenleiste. Der Hauptkalender eines Microsoft-Kontos heißt
// immer 'default', damit die Auswahl auch ohne Graph- oder Outlook-Token (nur Teams) gilt.
export interface CalendarInfo {
  id: string
  name: string
  // #RRGGBB, fehlt, wenn der Dienst keine Farbe nennt (dann gilt die Kontofarbe)
  color?: string
  isDefault?: boolean
  // Name der Person, der ein geteilter Kalender gehört
  owner?: string
  // Nur lesen: neue Termine können nicht hinein (Feiertage, Abos, geteilt ohne Schreibrecht)
  readOnly?: boolean
  // Im Dienst selbst ausgeblendet (Google: in der Liste nicht angehakt), anfangs auch hier nicht gezeigt
  hidden?: boolean
}

// Was ein Termin beim Öffnen nachlädt: Teilnehmer und den Einladungstext (Klartext, Links als URL)
export interface EventAttendees {
  attendees: EventAttendee[]
  organizerEmail?: string
  body?: string
}

export type AttendeeResponse = 'accepted' | 'tentative' | 'declined' | 'none'

export interface EventAttendee {
  name?: string
  email?: string
  // Räume und Geräte sind 'resource'
  type: 'required' | 'optional' | 'resource'
  response: AttendeeResponse
}

// Antwort auf eine Einladung wie in Outlook: Zusagen, mit Vorbehalt, Ablehnen. Ohne sendResponse
// ändert sich nur der eigene Kalender, der Organisator bekommt keine Mail (und keine Nachricht).
export type EventReply = 'accept' | 'tentative' | 'decline'

export interface EventResponse {
  reply: EventReply
  // Klartext an den Organisator, nur mit sendResponse
  comment?: string
  sendResponse: boolean
}

// Neuer Termin im Kalender eines Kontos. Mit Teilnehmern verschickt das Konto Einladungen.
export interface NewCalendarEvent {
  subject: string
  start: number
  end: number
  isAllDay: boolean
  location?: string
  // E-Mail-Adressen
  attendees: string[]
  teamsMeeting: boolean
  // Klartext
  body?: string
  // Kalender des Kontos (CalendarInfo.id), ohne Angabe der Hauptkalender
  calendarId?: string
}

// ---------- E-Mail ----------

export interface MailAddress {
  name?: string
  address: string
}

// Bekannte Ordner, damit die Oberfläche sie oben und mit eigenem Symbol zeigt
export type MailFolderKind = 'inbox' | 'drafts' | 'sentitems' | 'archive' | 'deleteditems' | 'junkemail'

export interface MailFolder {
  id: string
  name: string
  kind?: MailFolderKind
  unread: number
  total: number
}

export interface MailSummary {
  id: string
  accountId: string
  conversationId?: string
  subject: string
  from?: MailAddress
  to: MailAddress[]
  preview: string
  received: number
  isRead: boolean
  isDraft: boolean
  hasAttachments: boolean
  importance: 'low' | 'normal' | 'high'
  flagged: boolean
  // Nur gesetzt, wenn die Abfrage parentFolderId mitliefert (MCP-Suche über das ganze Postfach)
  folderId?: string
  // Nur im Posteingang: Zeit der neuesten eigenen gesendeten Mail im selben Verlauf, wenn sie nach
  // dieser Mail kam. Ob sie die letzte Nachricht im Verlauf ist, entscheidet die Liste (repliedLast).
  repliedAt?: number
  // Diese neueste eigene Mail war eine Weiterleitung, keine Antwort
  repliedForward?: boolean
}

export interface MailAttachment {
  id: string
  name: string
  contentType?: string
  size: number
  isInline: boolean
}

export interface MailAttachmentsSaved {
  folder: string
  inDownloads: boolean
  paths: string[]
  // Anhänge, die keine Datei sind (z. B. angehängte Mails) oder nicht geladen werden konnten
  skipped: number
}

export interface MailMessage extends MailSummary {
  cc: MailAddress[]
  // Antwortadresse, wenn der Absender eine andere als From angibt
  replyTo: MailAddress[]
  bodyType: 'html' | 'text'
  body: string
  attachments: MailAttachment[]
  // Besprechungsanfrage oder -absage (eventMessage). Den Termin dazu lädt getMailEvent.
  meeting?: boolean
  // Eingebettete Bilder (cid:…) als data:-URL, Schlüssel ist die Content-ID ohne spitze Klammern.
  // getMail liefert sie leer, damit die Mail sofort steht, getMailImages lädt sie nach.
  inlineImages: Record<string, string>
  // Zuletzt geändert (ms), nur Microsoft. Zeigt bei Entwürfen, ob sie jemand anderswo bearbeitet hat.
  modified?: number
}

// Eigene gesendete Mail im Verlauf. body ist nur der Teil, der in ihr neu ist (uniqueBody), ohne Zitat.
export interface MailReply {
  id: string
  from?: MailAddress
  to: MailAddress[]
  cc: MailAddress[]
  sent: number
  bodyType: 'html' | 'text'
  body: string
  // Weiterleitung statt Antwort (am Betreff erkannt, isForwardSubject)
  forward?: boolean
}

// Reaktionen auf eine Mail wie in Outlook: sechs feste Arten, je Person höchstens eine
export const MAIL_REACTIONS = ['like', 'heart', 'celebrate', 'laugh', 'surprised', 'sad'] as const
export type MailReactionType = (typeof MAIL_REACTIONS)[number]

export interface MailReactionGroup {
  type: MailReactionType
  count: number
  // Wer reagiert hat, soweit Exchange es liefert
  reactors: { address: string; name?: string; at?: number }[]
}

export interface MailReactions {
  // Eigene Reaktion des Postfachs
  mine?: MailReactionType
  groups: MailReactionGroup[]
}

// Verlauf einer Mail für die Chat-Ansicht: Anhänge je Mail, eigene Antworten und wann die übrigen
// Mails gesendet wurden (die Ansicht zeigt eigene Antworten nur bis zur nächsten fremden Nachricht)
export interface MailThread {
  files: MailThreadFiles[]
  replies: MailReply[]
  others: number[]
}

export interface MailThreadFiles {
  id: string
  from?: MailAddress
  // Gesendet, wie es im zitierten Kopf späterer Antworten steht
  sent: number
  attachments: MailAttachment[]
}

// Link auf einen Anhang in der Chat-Ansicht der Mail. Das iframe öffnet ihn als Pop-up, der
// Hauptprozess reicht ihn an die Oberfläche weiter. .invalid löst nie auf.
export const MAIL_FILE_LINK = 'https://plenum.invalid/mail-file/'

// Nachgeladene eingebettete Bilder einer Mail
export interface MailImages {
  // Content-ID (ohne spitze Klammern) → data:-URL
  images: Record<string, string>
  // Anhang-ID → Content-ID, damit die Oberfläche eingebettete Anhänge aus der Liste nimmt
  cids: Record<string, string>
}

export interface MailPage {
  items: MailSummary[]
  // Nächste Seite (nur Graph-Adressen)
  next?: string
}

// Ziel beim Weiterleiten: ein vorhandener Chat oder Kanal, oder eine Person, mit der Plenum den 1:1-Chat
// sucht oder anlegt
export type ForwardTarget = { kind: 'conversation'; id: string } | { kind: 'person'; mri: string }

// Datei, die mit einer Chatnachricht geht. Die Bytes gehen als Uint8Array über IPC.
export interface ChatFile {
  name: string
  contentType: string
  data: Uint8Array
}

// ---------- Dateien in OneDrive und SharePoint (Ansicht „Dateien“, Reiter „Dateien“ im Kanal) ----------

// Ort, dessen Inhalt die Liste zeigt
export type DriveLocation =
  // Wurzel des eigenen OneDrive
  | { kind: 'my' }
  | { kind: 'recent' }
  | { kind: 'shared' }
  // Ein Ordner in einer beliebigen Bibliothek, itemId 'root' für deren Wurzel
  | { kind: 'folder'; driveId: string; itemId: string }
  // Dateiordner eines Kanals
  | { kind: 'channel'; channelId: string }
  // Dokumentbibliothek eines Teams (Microsoft-365-Gruppe)
  | { kind: 'group'; groupId: string }
  // SharePoint-Website: ihre Bibliotheken, bei nur einer gleich deren Inhalt
  | { kind: 'site'; siteId: string }
  // Suche über OneDrive und SharePoint
  | { kind: 'search'; query: string }

export interface DriveEntry {
  id: string
  driveId: string
  name: string
  folder: boolean
  // OneNote-Notizbuch und Ähnliches: nur im Browser zu öffnen
  package?: boolean
  childCount?: number
  size?: number
  modified?: number
  modifiedBy?: string
  // Wer die Datei freigegeben hat („Für mich freigegeben“)
  sharedBy?: string
  webUrl?: string
  mimeType?: string
  // Ordnerpfad oder Website, in Suche und „Zuletzt verwendet“
  location?: string
  // Textauszug mit dem Suchbegriff, nur in der Suche
  snippet?: string
}

// Ordner, den die Liste zeigt. Nur in einen Ordner lässt sich hochladen.
export interface DriveFolder {
  driveId: string
  itemId: string
  name?: string
  webUrl?: string
}

export interface DrivePage {
  items: DriveEntry[]
  // Nächste Seite: Graph-Adresse oder Versatz der Suche
  next?: string
  folder?: DriveFolder
  // Suche ohne Microsoft Search: nur Dateinamen im eigenen OneDrive
  onlyMine?: boolean
}

// Datei in OneDrive oder SharePoint: per ID (Ansicht „Dateien“) oder per Adresse (in einer Nachricht
// geteilt, siehe drive-links.ts)
export type DriveRef = { driveId: string; itemId: string } | { url: string }

// Vorschau einer Datei in der App. Office-Dateien wandelt Graph in PDF um.
export type DrivePreviewKind = 'pdf' | 'image' | 'video' | 'audio' | 'text'

// browser: Adresse aus einer Nachricht, die nur der Browser öffnet (anderer Mandant, Ordner, Notizbuch, gesperrte Office-Datei)
export type DrivePreviewNone = { kind: 'none'; name: string; reason: 'type' | 'size' | 'convert' | 'browser' }

export type DrivePreview =
  // PDF unter tmimg://preview/…, angezeigt von Chromium
  | { kind: 'pdf'; name: string; url: string }
  | { kind: Exclude<DrivePreviewKind, 'pdf'>; name: string; mime: string; data: Uint8Array }
  // Keine Vorschau: Dateityp unbekannt, Datei zu groß oder Umwandlung gescheitert
  | DrivePreviewNone

export interface DriveSource {
  kind: 'team' | 'site'
  id: string
  name: string
  webUrl?: string
}

export interface DriveSources {
  teams: DriveSource[]
  sites: DriveSource[]
  // Was nicht geladen werden konnte (übersetzter Text)
  error?: string
}

export interface MailFile {
  name: string
  contentType: string
  // Base64
  data: string
  // Eingebettetes Bild (Logo der Signatur), im HTML als cid:<contentId>
  contentId?: string
}

export type MailReplyKind = 'reply' | 'replyAll' | 'forward'

// Text eines Entwurfs. Eigener Text wie beim Senden, bei Antworten mit template: der Entwurf, wie Exchange
// ihn mit leerem Kommentar angelegt hat (Zitat der ursprünglichen Mail), der eigene Text kommt darüber.
// whole: der ganze Text als HTML, für Entwürfe, die nicht aus der App stammen.
// html: Text mit Formatierung aus dem Editor (ohne Rahmen), fehlt er, geht text als Klartext raus.
// signature: eigene Signatur als HTML unter dem Text, Bilder darin als cid: mit Anhang.
export type MailDraftBody = { html?: string; text: string; signature?: string; template?: string } | { whole: string }

// Entwurf unter „Entwürfe“ anlegen (ohne id) oder ändern. Anhänge gleicht die App ab: add lädt hoch,
// remove löscht Anhänge des Entwurfs. body fehlt: Text unverändert.
export interface MailDraftSave {
  id?: string
  kind: 'new' | MailReplyKind
  // Beantwortete oder weitergeleitete Mail, nur beim Anlegen
  source?: string
  to: string[]
  cc: string[]
  // Nur neue Mails, bei Antworten setzt Exchange den Betreff
  subject?: string
  body?: MailDraftBody
  add: (MailFile & { key: string })[]
  remove: string[]
}

export interface MailDraftSaved {
  id: string
  // Nur beim Anlegen einer Antwort, siehe MailDraftBody
  template?: string
  // Hochgeladene Anhänge: Schlüssel aus add → ID am Entwurf
  added: Record<string, string>
  // Stand auf dem Server danach (lastModifiedDateTime, ms)
  modified?: number
  // Angelegt, aber ein späterer Schritt (Text, Anhang) scheiterte
  error?: string
}

// Fürs Senden eines Entwurfs, nur für die Nutzungsdaten
export interface MailSendStats {
  kind: 'new' | MailReplyKind
  recipients: number
  attachments: number
  signature: boolean
  // Sekunden zwischen Senden und Verschicken, 0 ohne Verzögerung
  delay?: number
}

// Teil einer Mail für das Sprachmodell: Zeilen ab Nummer first (1-basiert)
export interface MailSignaturePart {
  first: number
  lines: string[]
}

export type ActivityType = 'mention' | 'reply' | 'reaction' | 'call' | 'meeting' | 'membership' | 'like' | 'other'

export interface ActivityItem {
  id: string
  type: ActivityType
  rawType: string
  time: number
  actor?: string
  actorName?: string
  title: string
  preview: string
  location?: string
  conversationId?: string
  messageId?: string
  teamId?: string
  // Einladung, Änderung oder Absage einer Besprechung: Betreff und Zeitraum, mehr liefert der Feed nicht
  meeting?: ActivityMeeting
  read: boolean
}

export interface ActivityMeeting {
  subject: string
  start: number
  end?: number
  cancelled: boolean
}

export interface CallLogEntry {
  id: string
  time: number
  direction: 'incoming' | 'outgoing'
  state: 'accepted' | 'missed' | 'declined' | 'unknown'
  // Gesprächsbeginn (angenommen) und Ende, beides nur bei zustande gekommenen Anrufen
  connectedAt?: number
  endedAt?: number
  durationSec?: number
  peerMri?: string
  peerName?: string
  callType?: string
  threadId?: string
  isVideo?: boolean
  // Gruppenanruf: alle Teilnehmer ohne mich (MRI)
  participants?: string[]
}

// ---------- Mitschriften (Experiment callNotesLab, nur macOS) ----------

// recording: der Anruf läuft und Plenum nimmt auf. transcribing/summarizing: nach dem Anruf auf dem Mac.
// failed: error sagt, woran es lag, der Ton bleibt für „Erneut versuchen“.
export type CallNoteStatus = 'recording' | 'transcribing' | 'summarizing' | 'done' | 'failed'

export interface CallNoteSummaryText {
  overview: string
  points: string[]
  decisions: string[]
  tasks: string[]
}

// Mitschrift eines Anrufs oder einer Besprechung, ohne das Transkript (für Listen)
export interface CallNoteInfo {
  id: string
  accountId: string
  // call: 1:1, group: Gruppenanruf, meeting: Besprechung
  kind: 'call' | 'group' | 'meeting'
  title: string
  direction?: 'incoming' | 'outgoing'
  // 1:1: Gegenseite, damit die Liste die Mitschrift dem Eintrag aus Teams zuordnet
  peerMri?: string
  conversationId?: string
  start: number
  end?: number
  // Namen aller, die im Anruf waren, ohne mich
  participants: string[]
  status: CallNoteStatus
  // Code, wenn status failed ist oder die Zusammenfassung fehlt (CALL_NOTE_ERRORS)
  error?: string
  summary?: CallNoteSummaryText
  // Zahl der Zeilen im Transkript
  lines: number
  // Gewünschte Sprache: 'auto' (erkennen) oder BCP 47. Fehlt bei älteren Mitschriften: wie locale.
  language?: string
  // Neu mitschreiben ist gescheitert (Fehlercode wie error), die bisherige Mitschrift ist unverändert
  redoError?: string
  // Der Ton ist noch da, die Mitschrift lässt sich in einer anderen Sprache neu machen
  audio?: boolean
  // Dann löscht Plenum den Ton (ms seit 1970). Fehlt bei audio: bleibt, bis die Mitschrift gelöscht wird.
  audioUntil?: number
}

export interface CallNote extends CallNoteInfo {
  // BCP 47, in dieser Sprache wurde mitgeschrieben (bei automatischer Erkennung die meistgesprochene)
  locale: string
  transcript: TranscriptEntry[]
}

export type CallNotesMode = 'always' | 'manual'

export interface ChatFolder {
  id: string
  name: string
  type: string
  sort: string
  items: string[]
  expanded?: boolean
}

export interface AccountSnapshot {
  accountId: string
  me?: Person
  chats: ChatSummary[]
  teams: Team[]
  folders: ChatFolder[]
  people: Record<string, Person>
  presence: Record<string, Presence>
  syncedAt: number
}

// ---------- Anrufe ----------

export type CallPhase = 'idle' | 'prejoin' | 'connecting' | 'in-call' | 'lobby' | 'ended'

export interface CallParticipant {
  id: string
  name: string
  muted?: boolean
  speaking?: boolean
  handRaised?: boolean
  isMe?: boolean
  hasVideo?: boolean
  // teilt gerade den Bildschirm
  sharing?: boolean
  streamId?: string
  // Teams kennzeichnet die Person als extern, Gast oder nicht verifiziert
  external?: boolean
}

export interface CallState {
  accountId: string
  phase: CallPhase
  title: string
  startedAt?: number
  muted: boolean
  cameraOn: boolean
  sharing: boolean
  handRaised: boolean
  // Ton des Anrufs: stumm und Lautstärke 0–100. Plenum regelt beides selbst, nicht Teams.
  soundMuted: boolean
  volume: number
  participants: CallParticipant[]
  available: Partial<Record<CallAction, boolean>>
  conversationId?: string
  error?: string
  // Grund, wenn der Anruf ohne Verbindung endet (abgelehnt, besetzt …)
  endText?: string
  // Besprechung: Personen im Wartebereich, die man einlassen kann
  lobby?: { id: string; name: string }[]
  recording?: boolean
  transcribing?: boolean
  // Mitschrift auf dem Mac (callNotesLab): läuft gerade. Fehlt, wenn das Experiment aus ist.
  notes?: boolean
  // Sprache dieser Mitschrift: 'auto' oder BCP 47 (gilt für den ganzen Anruf), dazu die Sprachen zur Auswahl
  notesLanguage?: string
  notesLanguages?: string[]
  // Plenum startet oder beendet gerade die Transkription
  transcriptPending?: 'start' | 'stop'
  // Die Besprechung verlangt die ausdrückliche Zustimmung zur Aufzeichnung, und sie fehlt (needed) oder wurde
  // abgelehnt (denied). Bis dahin bleiben Mikrofon und Kamera aus.
  consent?: 'needed' | 'denied'
}

export type CallAction =
  | 'toggleMute'
  | 'toggleCamera'
  | 'hangup'
  | 'share'
  | 'stopShare'
  | 'raiseHand'
  | 'join'
  | 'react'
  | 'cancelJoin'
  // Besprechung: aus dem Wartebereich einlassen (Argument: MRI oder 'all')
  | 'admit'
  // Besprechung: andere stummschalten (Argument: MRI oder 'all')
  | 'muteParticipant'
  // Microsofts Live-Transkription über den Aufnahme-Bot
  | 'startTranscript'
  | 'stopTranscript'
  // Zustimmung zur Aufzeichnung (Argument: 'yes' oder 'no')
  | 'consent'
  // Mitschrift auf dem Mac (callNotesLab)
  | 'startNotes'
  | 'stopNotes'
  // Sprache der laufenden Mitschrift (Argument: 'auto' oder BCP 47)
  | 'notesLanguage'

// Eine Zeile aus dem Live-Transkript. event: Hinweis wie „… hat die Transkription gestartet“.
// Die letzte Zeile einer Person wächst, solange sie noch spricht.
export interface TranscriptEntry {
  id: string
  speaker?: string
  // Beginn der Zeile, ms seit 1970
  at?: number
  text: string
  event?: boolean
}

export interface IncomingCall {
  accountId: string
  id: string
  callerName: string
  callerMri?: string
  isVideo: boolean
  detail?: string
}

export interface MediaStreamInfo {
  streamId: string
  label: string
  kind: 'camera' | 'screen' | 'self'
  width?: number
  height?: number
  speaking?: boolean
  // Teams kennzeichnet die Person hinter dem Stream als extern (aus dem Namen gelesen)
  external?: boolean
}

export type BridgeMessage =
  | { type: 'subscribe'; receiverId: number; streams: string[] | 'all' }
  | { type: 'unsubscribe'; receiverId: number }
  // Empfänger zeigt nur diese Streams an, die Engine kodiert nur sie
  | { type: 'want'; receiverId: number; streams: string[] | 'all' }
  | { type: 'offer'; receiverId: number; sdp: string; mids: Record<string, string> }
  | { type: 'answer'; receiverId: number; sdp: string }
  | { type: 'ice'; receiverId: number; candidate: RTCIceCandidateInit | null; from: 'engine' | 'receiver' }
  | { type: 'streams'; streams: MediaStreamInfo[] }
  // Zuordnung Transceiver-MID -> Stream-ID (nach Aushandlung oder replaceTrack)
  | { type: 'map'; receiverId: number; mids: Record<string, string> }
  // Engine hat die Verbindung verloren, Empfänger soll neu abonnieren
  | { type: 'failed'; receiverId: number }

export interface DeviceOption {
  id: string
  label: string
  selected: boolean
}

export interface CallDevices {
  cameras: DeviceOption[]
  mics: DeviceOption[]
  speakers: DeviceOption[]
  noiseSuppression?: boolean
}

export interface AppSettings {
  theme: 'system' | 'light' | 'dark'
  // Sprache der Oberfläche. Fehlt sie, gilt die Systemsprache.
  language?: LanguageSetting
  // Uhrzeiten mit 24 oder 12 Stunden, unabhängig von der Sprache. Fehlt: wie die Sprache.
  timeFormat?: TimeFormat
  notifications: boolean
  notificationSound: boolean
  showMessagePreview: boolean
  // Hauptkonto: Profilbild oben, Standard für neue Mails, Termine und Chats. Nur ein Konto ohne parentId.
  // Fehlt es oder ist das Konto weg, gilt das erste Konto (primaryAccountId in shared/accounts).
  primaryAccountId?: string
  runAllAccounts: boolean
  compactChatList: boolean
  chatPreviews?: boolean
  // Chats zu Terminen in einem eigenen Abschnitt der Chatliste statt zwischen den anderen Chats. Fehlt: an.
  groupMeetingChats?: boolean
  // Kürzel wie :D beim Tippen in das Emoji verwandeln, wie Teams. Fehlt: an.
  emojiShortcuts?: boolean
  preferredCamera?: string
  preferredMic?: string
  preferredSpeaker?: string
  // Videos im Anruf: ganzes Bild zeigen (contain) oder die Kachel füllen (cover)
  callVideoFit?: 'contain' | 'cover'
  // Aktivität und Anrufe zeigen alle Konten in einer Liste, auf Wunsch je Konto eine
  groupActivityByAccount?: boolean
  groupCallsByAccount?: boolean
  // Farben und Flächen wie in Orbis statt wie in Teams. Fehlt: aus.
  orbisDesign?: boolean
  // Akzentfarbe im neuen Design: Name aus ACCENTS in renderer/lib/accent.ts (amber, orange, rose, violet,
  // blue, teal, green, graphite). Fehlt: amber, das Gelb von Orbis.
  orbisAccent?: string
  // Experiment: Mails als Chat zeigen, Signaturen und Kopfzeilen zitierter Nachrichten einklappen.
  // Fehlt: aus, Mails stehen da wie in Outlook.
  mailChatLab?: boolean
  // Experiment: Agent in der Seitenleiste (⌘J) über Claude Code. Fehlt: aus, kein Knopf, keine Leiste.
  agentLab?: boolean
  // Experiment, nur macOS: Anrufe und Besprechungen auf dem Mac mitschreiben und zusammenfassen
  // (Speech und Apple Intelligence). Fehlt: aus, kein Knopf im Anruf, keine Mitschriften.
  callNotesLab?: boolean
  // Jeden Anruf mitschreiben oder nur, wenn man es im Anruf startet. Fehlt: manual.
  callNotesMode?: CallNotesMode
  // Sprache, in der gesprochen wird: 'auto' oder BCP 47. Fehlt: automatisch erkennen.
  callNotesLanguage?: string
  // So viele Tage bleibt der Ton nach dem Anruf, damit sich die Mitschrift neu machen lässt. 0: gleich löschen,
  // -1: bis die Mitschrift gelöscht wird. Fehlt: 30.
  callNotesKeepAudio?: number
  // Signaturen in Mails zusätzlich mit Apple Intelligence (auf dem Gerät) suchen, nur mit mailChatLab.
  // Fehlt: an.
  mailSignatureModel?: boolean
  // Signaturen je Konto aus Outlook, die zuletzt geladene Fassung. Fehlt ein Konto: noch nie geladen.
  mailSignatures?: Record<string, MailSignatures>
  // Wischen in der Mailliste (Trackpad oder seitliches Mausrad), wie in Outlook für Mac einstellbar.
  // Fehlt: MAIL_SWIPE_DEFAULTS.
  mailSwipeLeft?: MailSwipeAction
  mailSwipeRight?: MailSwipeAction
  // Gesendete Mails erst nach so vielen Sekunden verschicken, bis dahin lässt sich das Senden rückgängig
  // machen (wie in Apple Mail). 0: sofort. Fehlt: DEFAULT_MAIL_SEND_DELAY.
  mailSendDelay?: number
  // Wofür ein Konto da ist: Mail und Kalender je Konto abschaltbar (accountUses in shared/accounts).
  // Fehlt ein Konto oder ein Teil: an.
  accountParts?: Record<string, AccountParts>
  // Status aller Microsoft-Konten abgleichen: Ist eins rot (Termin, Anruf, Beschäftigt, Nicht stören), werden
  // die anderen auch rot, danach wieder frei (main/presence-sync.ts). Fehlt: aus.
  syncPresence?: boolean
  // Erinnerung an Termine je Hauptkonto: Minuten vor Beginn oder false für aus.
  // Fehlt ein Konto: DEFAULT_EVENT_REMINDER.
  eventReminders?: Record<string, number | false>
  // Anonyme Nutzungsdaten und Fehlerberichte senden (docs/analytics.md). Fehlt: an.
  usageData?: boolean
  // Agent (Claude Code): eigener Pfad zur CLI, sonst gesucht. Modell, sonst das von Claude Code.
  agentClaudePath?: string
  agentModel?: string
  // Modell, das neue Agent-Chats nach ihrem Inhalt benennt. Fehlt: DEFAULT_AGENT_TITLE_MODEL (haiku).
  agentTitleModel?: string
  // Werkzeuge, die der Agent ohne Rückfrage nutzen darf („Immer erlauben“), z. B. mcp__orbis__update
  // Wie viel der Agent ohne Rückfrage darf, Standard auto
  agentPermissionMode?: AgentPermissionMode
  // MCP von überall: Dieses Gerät beantwortet Aufrufe, die über den Plenum-Server kommen. Fehlt: an
  // (wirkt erst, wenn der Fernzugriff für das Plenum-Konto eingeschaltet ist).
  mcpRemoteAnswers?: boolean
}

// Wie in Outlook: eine Viertelstunde vor Beginn. 0 heißt bei Beginn.
export const DEFAULT_EVENT_REMINDER = 15
export const EVENT_REMINDER_CHOICES = [0, 5, 10, 15, 30, 60]

export function eventReminderFor(settings: Pick<AppSettings, 'eventReminders'>, accountId: string): number | false {
  const v = settings.eventReminders?.[accountId]
  return v === false || (typeof v === 'number' && v >= 0) ? v : DEFAULT_EVENT_REMINDER
}

// Wie lange eine gesendete Mail noch zurückzuholen ist, in Sekunden. Die Auswahl in den Einstellungen,
// dazu eine eigene Dauer bis MAX_MAIL_SEND_DELAY.
export const DEFAULT_MAIL_SEND_DELAY = 30
export const MAIL_SEND_DELAY_CHOICES = [0, 10, 20, 30, 60, 120]
export const MAX_MAIL_SEND_DELAY = 600

export function mailSendDelayFor(settings: Pick<AppSettings, 'mailSendDelay'> | null | undefined): number {
  const v = settings?.mailSendDelay
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), MAX_MAIL_SEND_DELAY) : DEFAULT_MAIL_SEND_DELAY
}

// Dieselbe Auswahl wie in Outlook für Mac (Einstellungen › Lesen), Standard ebenso.
export type MailSwipeAction = 'delete' | 'archive' | 'read' | 'flag' | 'none'
export const MAIL_SWIPE_DEFAULTS: { left: MailSwipeAction; right: MailSwipeAction } = { left: 'archive', right: 'delete' }

// Eine Signatur, wie sie in Outlook hinterlegt ist. html mit eingebetteten Bildern (data:), text ohne Formatierung.
export interface OutlookSignature {
  name: string
  html: string
  text: string
}

export interface MailSignatures {
  list: OutlookSignature[]
  // Standard für neue Mails und für Antworten und Weiterleitungen (Name aus list). Fehlt: keine Signatur.
  newDefault?: string
  replyDefault?: string
  at: number
}

// Bereiche im Einstellungsfenster
export type SettingsPage = 'accounts' | 'plenum' | 'appearance' | 'mail' | 'notifications' | 'devices' | 'permissions' | 'updates' | 'agent' | 'mcp' | 'labs' | 'privacy' | 'feedback' | 'diagnostics'

// Freigaben des Systems, die Anrufe brauchen (macOS: Datenschutz & Sicherheit)
export type MediaPermission = 'microphone' | 'camera' | 'screen'
// not-determined: noch nie gefragt. unsupported: das System kennt diese Freigabe nicht (Linux).
export type PermissionState = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unsupported'
export type PermissionsInfo = Record<MediaPermission, PermissionState>

export interface NavigateRequest {
  accountId: string
  view: 'chat' | 'teams' | 'activity' | 'mail' | 'calendar' | 'calls' | 'files' | 'settings'
  // Mit view 'settings': welcher Bereich aufgeht
  settingsPage?: SettingsPage
  conversationId?: string
  teamId?: string
  messageId?: string
  // Mit view 'mail': diese Mail im Posteingang öffnen
  mailId?: string
}

// Was im Hauptfenster offen war. Der Hauptprozess hebt es auf, wenn er ein verstecktes Hauptfenster
// freigibt (src/main/main-window.ts), und die neue Oberfläche macht dort weiter.
export interface SavedNav {
  view: 'activity' | 'chat' | 'teams' | 'mail' | 'calendar' | 'calls' | 'files' | 'agent'
  currentAccountId?: string
  selection: Record<string, { chatId?: string; newChat?: boolean; teamId?: string; channelId?: string; activityId?: string }>
}

export interface MainRestore {
  nav?: SavedNav
  // Navigation, die kam, während die Oberfläche noch lud (Klick auf eine Mitteilung)
  navigate?: NavigateRequest
}

export interface DebugInfo {
  accountId: string
  endpoints: Record<string, string>
  tokens: { family: string; audience?: string; expires?: number }[]
}

export type UpdateStatus = 'disabled' | 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'error'

// Was ein Release laut seinen Release-Notes ändert
export interface ReleaseChanges {
  version: string
  items: string[]
}

export interface UpdateState {
  status: UpdateStatus
  currentVersion: string
  // Dev: pnpm run dev oder ein PR-Build, beide ohne Updates.
  channel: 'nightly' | 'stable' | 'dev'
  availableVersion: string | null
  downloadedVersion: string | null
  releaseUrl: string | null
  // Änderungen zwischen installierter und verfügbarer Version, neueste zuerst
  changes: ReleaseChanges[]
  downloadPercent: number | null
  // Bei status 'error': in welchem Schritt der Fehler auftrat.
  errorContext: 'check' | 'download' | 'install' | null
  message: string | null
  lastChecked: number | null
}
