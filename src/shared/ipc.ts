import type {
  MailReactions,
  MailReactionType,
  AccountInfo,
  AccountSnapshot,
  ActivityItem,
  AppSettings,
  BridgeMessage,
  CalendarEvent,
  EventResponse,
  CalendarInfo,
  EventAttendees,
  ChatFile,
  ForwardTarget,
  DriveEntry,
  DriveFolder,
  DriveLocation,
  DrivePage,
  DrivePreview,
  DriveRef,
  DriveSources,
  NewCalendarEvent,
  MailAttachmentsSaved,
  MailDraftSave,
  MailDraftSaved,
  MailSendStats,
  MailFolder,
  MailSignatures,
  MailMessage,
  MailPage,
  MailReplyKind,
  MailSignaturePart,
  MailSummary,
  MailThread,
  CallAction,
  CallLogEntry,
  CallNote,
  CallNoteInfo,
  CallState,
  ChannelThread,
  DebugInfo,
  MediaPermission,
  PermissionsInfo,
  IncomingCall,
  Message,
  NavigateRequest,
  MainRestore,
  SavedNav,
  Gif,
  Person,
  Presence,
  Availability,
  OutOfOffice,
  CallDevices,
  TenantInfo,
  TranscriptEntry,
  UpdateState
} from './types'
import type { McpInfo, McpRemoteInfo } from './mcp'
import type { AgentAction, AgentChat, AgentChatSummary, AgentItem, AgentPermissionAnswer, AgentPermissionMode, AgentRef, AgentStatus, AgentUpload } from './agent'
import type { Locale } from './i18n'
import type { AnalyticsProps, FeedbackKind, UiErrorReport } from './analytics'
import type { MediaCommand, MediaHostMessage } from './calling/media-host'
import type { TeamsSound } from './teams-sounds'
import type { PlenumAccountState } from './sync/state'

// Methoden, die die Oberfläche über ipcRenderer.invoke('api', name, ...args) aufruft.
export interface ApiMethods {
  // Plenum-Konto (optional): Anmeldung per Code an die Mailadresse, danach Abgleich von Konten und Einstellungen
  getPlenumAccount(): PlenumAccountState
  requestPlenumCode(email: string): void
  verifyPlenumCode(email: string, code: string): void
  cancelPlenumCode(): void
  signOutPlenum(): void
  listAccounts(): AccountInfo[]
  addAccount(): string
  removeAccount(accountId: string): void
  // Mandanten, zu denen das Konto gehört (Heimatmandant und Gastzugänge)
  listTenants(accountId: string): TenantInfo[]
  // Gastmandant als eigenen Block in der Chatliste anzeigen, angemeldet über dieses Konto
  addTenant(accountId: string, tenantId: string, tenantName?: string): string
  showLogin(accountId: string): void
  // Konten ohne Teams: iCloud und Google (Mail lesen, Kalender)
  listOtherAccounts(): AccountInfo[]
  // iCloud-Konto. Mit der Apple-ID eines vorhandenen Kontos ersetzt es dessen Passwort.
  // Prüft die Anmeldung erst und wirft bei Fehlern einen übersetzten Hinweis.
  addICloudAccount(appleId: string, password: string): string
  // Google-Konto: Anmeldung im Browser, wartet bis zur Rückleitung. builtInClient: Die App bringt eine
  // OAuth-Anwendung mit, sonst braucht der Dialog Client-ID und Client-Secret einer eigenen.
  googleSignInInfo(): { builtInClient: boolean }
  addGoogleAccount(opts: { email?: string }): string
  cancelGoogleSignIn(): void
  reloadAccount(accountId: string): void
  getDebugInfo(accountId: string): DebugInfo
  debugRaw(accountId: string, family: string, url: string, method?: string, body?: unknown): unknown

  getSnapshot(accountId: string): AccountSnapshot | null
  refresh(accountId: string): void
  getMessages(accountId: string, conversationId: string, before?: number): Message[]
  getChannelThreads(accountId: string, teamId: string, channelId: string, before?: number): ChannelThread[]
  getThreadReplies(accountId: string, channelId: string, rootId: string): Message[]
  sendMessage(
    accountId: string,
    conversationId: string,
    html: string,
    opts?: { replyToId?: string; subject?: string; importance?: 'normal' | 'high' | 'urgent'; files?: ChatFile[] }
  ): Message
  editMessage(accountId: string, conversationId: string, messageId: string, html: string): void
  // Nachricht an jedes Ziel einzeln weiterleiten, comment ist Klartext und steht über dem Zitat.
  // Je Ziel null oder der Fehler.
  forwardMessage(accountId: string, message: Pick<Message, 'id' | 'conversationId'>, targets: ForwardTarget[], comment: string): (string | null)[]
  deleteMessage(accountId: string, conversationId: string, messageId: string): void
  setReaction(accountId: string, conversationId: string, messageId: string, key: string, on: boolean): void
  markRead(accountId: string, conversationId: string, messageId: string): void
  setChatMuted(accountId: string, conversationId: string, muted: boolean): void
  getReadHorizons(accountId: string, conversationId: string): Record<string, number>
  sendTyping(accountId: string, conversationId: string): void
  // contacts: auch Kontakte nur mit Mailadresse, für Empfänger von Mails und Termine
  searchPeople(accountId: string, query: string, contacts?: boolean): Person[]
  // Wen man im Kanal erwähnen kann: Mitglieder des Kanals bzw. Teams
  getChannelMembers(accountId: string, teamId: string, channelId: string): Person[]
  // GIFs über die Giphy-Suche von Teams, leer für die beliebten
  searchGifs(accountId: string, query: string): Gif[]
  getPeople(accountId: string, mris: string[]): Person[]
  // Teams-Profil zu einer Mailadresse, etwa für die Karte eines Empfängers. null, wenn Teams sie nicht kennt.
  getMailPerson(accountId: string, address: string): Person | null
  getPresence(accountId: string, mris: string[]): Record<string, Presence>
  setMyPresence(accountId: string, availability: Availability | 'Reset'): void
  // Abwesenheit (automatische Antworten im Postfach), nur Hauptkonten. set liefert den neuen Stand.
  getOutOfOffice(accountId: string): OutOfOffice
  setOutOfOffice(accountId: string, settings: OutOfOffice): OutOfOffice
  createChat(accountId: string, mris: string[], topic?: string): string
  // Chat mit der Person im Hauptfenster öffnen, aus der Profilkarte im Anruf oder im Chat
  openChatWith(accountId: string, mri: string, from?: 'call' | 'chat'): void
  reorderFolder(accountId: string, folderId: string, order: string[]): void
  addToFolder(accountId: string, folderId: string, itemId: string, index?: number): void
  removeFromFolder(accountId: string, folderId: string, itemId: string): void
  // Kalender eines Kontos für die Seitenleiste
  getCalendars(accountId: string): CalendarInfo[]
  // Termine der genannten Kalender (CalendarInfo.id). Ohne Angabe: Microsoft den Hauptkalender, iCloud alle.
  getCalendar(accountId: string, start: number, end: number, calendarIds?: string[]): CalendarEvent[]
  // Teilnehmer eines Termins, wenn die Liste aus getCalendar keine hatte
  getEventAttendees(accountId: string, eventId: string): EventAttendees
  createEvent(accountId: string, event: NewCalendarEvent): void
  // Termin in einen anderen Kalender desselben Kontos verschieben (bisher nur iCloud, bei einer Serie alle Termine)
  moveEvent(accountId: string, eventId: string, calendarId: string): void
  // Auf eine Einladung antworten. eventId ist der einzelne Termin oder die Serie (getEventSeriesId).
  respondToEvent(accountId: string, eventId: string, response: EventResponse): void
  // Termin zu einer Besprechungsanfrage (MailMessage.meeting), undefined, wenn er nicht mehr im Kalender steht
  getMailEvent(accountId: string, mailId: string): CalendarEvent | undefined
  // Serie, zu der ein Termin gehört, null für einzelne Termine
  getEventSeriesId(accountId: string, eventId: string): string | null
  // Termin aus dem Kalender des Kontos löschen. eventId ist ein einzelner Termin oder, mit series, die
  // Serie (getEventSeriesId) samt aller Termine.
  deleteEvent(accountId: string, eventId: string, series?: boolean): void
  // E-Mail über Graph. Gastmandanten haben kein Postfach.
  // background: vorgeladen, Geöffnetes geht vor
  getMailFolders(accountId: string, background?: boolean): MailFolder[]
  getMailUnread(accountId: string): number | null
  listMail(accountId: string, folderId: string, next?: string, background?: boolean): MailPage
  // Suche in allen Ordnern: Wörter und KQL (from:, to:, subject:, participants: …), neueste zuerst
  searchMail(accountId: string, query: string, next?: string, top?: number): MailPage
  // Vorgeladene Liste nach vorn holen, weil man den Ordner jetzt öffnet
  promoteMailList(accountId: string, folderId: string): void
  // background: nur vorgeladen, geöffnete Mails gehen vor
  getMail(accountId: string, messageId: string, background?: boolean): MailMessage
  // Für die Chat-Ansicht: Anhänge der Mails im Verlauf (eingebettete Bilder nicht) und eigene Antworten
  getMailThread(accountId: string, conversationId: string, background?: boolean): MailThread
  // Alle Mails einer Unterhaltung über alle Ordner, neueste zuerst (aufgeklappte Zeile der Liste)
  getMailConversation(accountId: string, conversationId: string): MailSummary[]
  // Anhang-ID → Content-ID der eingebetteten Bilder, nach dem Laden
  getMailImageIndex(accountId: string, messageId: string): Record<string, string>
  // Eingebettete Bilder schon laden, hinter geöffneten Mails
  prefetchMailImages(accountId: string, messageId: string): void
  // Öffnen, in den Download-Ordner laden oder „Speichern unter …“. Gibt den gespeicherten Pfad zurück.
  openMailAttachment(accountId: string, messageId: string, attachmentId: string, mode: 'open' | 'download' | 'saveAs'): string | null
  // Mehrere Anhänge in den Download-Ordner oder einen gewählten Ordner (null bei Abbruch)
  saveMailAttachments(accountId: string, messageId: string, attachmentIds: string[], target: 'downloads' | 'choose'): MailAttachmentsSaved | null
  // Von der App gespeicherte Datei im Dateimanager zeigen
  showSavedFile(path: string): void
  // Signaturen aus Outlook laden, speichert sie auch als settings.mailSignatures[accountId]
  loadMailSignatures(accountId: string): MailSignatures
  setMailRead(accountId: string, messageId: string, isRead: boolean): void
  deleteMail(accountId: string, messageId: string): void
  // In den Archivordner des Postfachs
  archiveMail(accountId: string, messageId: string): void
  setMailFlag(accountId: string, messageId: string, flagged: boolean): void
  // Reaktionen wie in Outlook, nur Microsoft-Konten. null: Auf diese Mail lässt sich nicht reagieren.
  getMailReactions(accountId: string, messageId: string): MailReactions | null
  // Eigene Reaktion setzen, ändern oder mit null entfernen. Gibt den neuen Stand zurück, null wenn er sich
  // danach nicht lesen ließ.
  setMailReaction(accountId: string, messageId: string, reaction: MailReactionType | null): MailReactions | null
  // Entwurf unter „Entwürfe“ anlegen oder ändern (nur Microsoft), siehe MailDraftSave
  saveMailDraft(accountId: string, draft: MailDraftSave): MailDraftSaved
  // Gespeicherten Entwurf senden. stats nur für die Nutzungsdaten.
  sendMailDraft(accountId: string, draftId: string, stats: MailSendStats): void
  // Signaturen mit Apple Intelligence: erste Signaturzeile je Teil, null wenn das Modell fehlt oder aus ist
  findSignaturesWithModel(parts: MailSignaturePart[]): (number | null)[] | null
  signatureModelAvailable(): boolean
  // Dateien in OneDrive und SharePoint über Graph. Gastmandanten haben keine.
  listDrive(accountId: string, location: DriveLocation, next?: string): DrivePage
  getDriveSources(accountId: string): DriveSources
  // Kopie öffnen, in den Download-Ordner laden oder „Speichern unter …“. Gibt den gespeicherten Pfad zurück.
  // Die Datei per ID oder per Adresse aus einer Nachricht (DriveRef), ebenso bei der Vorschau.
  openDriveItem(accountId: string, file: DriveRef, mode: 'open' | 'download' | 'saveAs'): string | null
  // Vorschau in der App: Datei laden, Office-Dateien als PDF
  previewDriveItem(accountId: string, file: DriveRef): DrivePreview
  // In einen Ordner hochladen, gleiche Namen bekommen eine Nummer. Gibt die Zahl der Dateien zurück.
  uploadDriveFiles(accountId: string, folder: Pick<DriveFolder, 'driveId' | 'itemId'>, files: ChatFile[]): number
  createDriveFolder(accountId: string, folder: Pick<DriveFolder, 'driveId' | 'itemId'>, name: string): DriveEntry
  getActivity(accountId: string): ActivityItem[]
  markActivityRead(accountId: string): ActivityItem[]
  markActivityItemRead(accountId: string, activityId: string): ActivityItem[]
  getCallHistory(accountId: string): CallLogEntry[]
  // Mitschriften auf dem Mac (Experiment callNotesLab), neueste zuerst. Ohne Experiment leer.
  listCallNotes(): CallNoteInfo[]
  getCallNote(id: string): CallNote | null
  deleteCallNote(id: string): void
  // Gescheiterte Mitschrift oder fehlende Zusammenfassung noch einmal versuchen
  retryCallNote(id: string): void
  // Mit dem aufgehobenen Ton neu mitschreiben und zusammenfassen, in dieser Sprache ('auto' oder BCP 47)
  redoCallNote(id: string, language: string): void
  // Kann dieser Mac mitschreiben (speech) und zusammenfassen (model)? languages: Sprachen, die Speech
  // mitschreiben kann (BCP 47). Startet den Hilfsprozess.
  // candidates: unter diesen wählt die automatische Erkennung
  callNotesStatus(): { speech: string; model: string; languages: string[]; candidates: string[] }

  joinMeeting(accountId: string, joinUrl: string, opts: { video: boolean; audio: boolean }): void
  startCall(accountId: string, target: { mris?: string[]; conversationId?: string }, video: boolean): void
  callAction(action: CallAction, arg?: string): void
  getCallState(): CallState | null
  // Hauptfenster: Ansicht für den Hauptprozess merken, beim Start der Oberfläche zurückholen
  saveNavState(nav: SavedNav): void
  restoreMainState(): MainRestore
  // Live-Transkript des laufenden Anrufs, soweit es angekommen ist
  getCallTranscript(): TranscriptEntry[]
  getIncomingCall(): IncomingCall | null
  // Klassischer Teams-Ton (src/shared/teams-sounds.ts) als MP3, null ohne Datei
  teamsSound(sound: TeamsSound): Uint8Array | null
  answerIncoming(call: IncomingCall, mode: 'video' | 'audio' | 'decline'): void
  openCallWindow(): void
  openCallChat(): void
  popoutStream(streamId: string, label: string): void
  setCallCompact(compact: boolean): void
  pickDisplaySource(sourceId: string | null): void
  // macOS: Systemeinstellungen › Bildschirmaufnahme öffnen
  openScreenCaptureSettings(): void
  getCallDevices(): CallDevices
  setCallDevice(kind: 'camera' | 'mic' | 'speaker' | 'noise', id: string): void
  // Ton des laufenden Anrufs stumm schalten oder die Lautstärke (0–100) ändern
  setCallSound(sound: { muted?: boolean; volume?: number }): void
  // Weitere Person in den laufenden Anruf holen. Scheitert es: reason ist der Schritt (für die
  // Nutzungsdaten), error der übersetzte Hinweis.
  addCallParticipant(person: Pick<Person, 'mri' | 'displayName' | 'email' | 'upn'>): { ok: boolean; reason?: string; error?: string }

  getSettings(): AppSettings
  // Sprache, in der die Oberfläche gerade läuft (Einstellung oder Systemsprache)
  getLocale(): { locale: Locale; system: Locale }
  setSettings(patch: Partial<AppSettings>): AppSettings
  openExternal(url: string): void
  // Bild aus dem Chat: Kontextmenü zeigen, kopieren oder speichern. x/y: Mausposition im Fenster.
  imageAction(src: string, action: 'menu' | 'copy' | 'save', x: number, y: number): void
  setBadge(count: number): void
  // Systemmitteilungen: Zustand, Testmitteilung, Systemeinstellungen öffnen
  getNotificationStatus(): { supported: boolean; error?: string }
  testNotification(): { ok: boolean; error?: string }
  // Beispiel-Erinnerung an einen Termin, nur in der Dev-Variante angeboten
  testEventReminder(): { ok: boolean; error?: string }
  openNotificationSettings(): void
  // Mikrofon, Kamera, Bildschirmaufnahme: Zustand lesen, vorab anfragen, Systemeinstellungen öffnen
  getPermissions(): PermissionsInfo
  requestPermission(kind: MediaPermission): PermissionsInfo
  openPermissionSettings(kind: MediaPermission): void
  closeWindow(): void
  setAlwaysOnTop(on: boolean): void

  getUpdateState(): UpdateState
  checkForUpdates(): UpdateState
  downloadUpdate(): void
  installUpdate(): void

  // Lokaler MCP-Server für Claude Code und Codex
  getMcpInfo(): McpInfo
  setMcpEnabled(on: boolean): McpInfo
  resetMcpToken(): McpInfo
  // MCP von überall über den Plenum-Server. null: App ohne Plenum-Server.
  getMcpRemote(): McpRemoteInfo | null
  setMcpRemoteEnabled(on: boolean): McpRemoteInfo
  // Neue Adresse, die alte antwortet danach nicht mehr
  rotateMcpRemote(): McpRemoteInfo
  // Geräte mitschicken, solange die Einstellungen offen sind
  watchMcpRemoteDevices(on: boolean): void

  // Agent (Claude Code des Nutzers). refresh: Installation und Anmeldung neu prüfen.
  getAgentStatus(refresh?: boolean): AgentStatus
  // Anmeldung über `claude auth login`, die Seite öffnet sich im Browser. code: Code von der Seite, falls verlangt.
  agentSignIn(method: 'claudeai' | 'console'): AgentStatus
  agentSignInCode(code: string): void
  agentSignInCancel(): void
  listAgentChats(): AgentChatSummary[]
  getAgentChat(chatId: string): AgentChat | null
  deleteAgentChat(chatId: string): void
  // Als erledigt markieren oder wieder öffnen
  setAgentChatDone(chatId: string, done: boolean): void
  // Titel neu aus dem ganzen Verlauf erzeugen, gibt ihn zurück
  retitleAgentChat(chatId: string): string
  // Ordner des Chats im Finder bzw. Dateimanager öffnen
  openAgentChatFolder(chatId: string): void
  // Der Nutzer sieht den Chat
  markAgentChatSeen(chatId: string): void
  // Frage stellen. Ohne chatId ein neuer Chat. refs: Bezüge mit Inhalt, focus: was in der App offen ist.
  // files: Dateien, die der Nutzer eingefügt, hereingezogen oder ausgewählt hat
  sendAgentMessage(chatId: string | null, text: string, refs: AgentRef[], focus?: AgentRef, files?: AgentUpload[]): string
  stopAgent(chatId: string): void
  setAgentChatPermissionMode(chatId: string, mode: AgentPermissionMode | null): void
  answerAgentPermission(chatId: string, itemId: string, answer: AgentPermissionAnswer): void

  // Nutzungsdaten und Feedback (PostHog). available: die App wurde mit Projektschlüssel gebaut.
  getAnalyticsInfo(): { available: boolean; installId?: string }
  sendFeedback(kind: FeedbackKind, message: string): void
}

export type ApiName = keyof ApiMethods

// Ereignisse vom Hauptprozess an die Oberfläche.
export interface EventMap {
  'plenum-account': PlenumAccountState
  accounts: AccountInfo[]
  'other-accounts': AccountInfo[]
  snapshot: AccountSnapshot
  'conversation-updated': { accountId: string; conversationIds: string[] }
  'read-receipts': { accountId: string; conversationIds: string[] }
  presence: { accountId: string; presence: Record<string, Presence> }
  'call-state': CallState | null
  'incoming-call': IncomingCall | null
  bridge: BridgeMessage
  navigate: NavigateRequest
  settings: AppSettings
  locale: Locale
  'display-sources': { id: string; name: string; thumbnail: string; kind: 'screen' | 'window' }[]
  // Teams hat eine Quelle angefragt, die Liste lädt noch
  'display-sources-loading': true
  // Kurzer Hinweis im Anruffenster, z.B. wenn Teams das Teilen nicht startet
  'call-notice': string
  // Neue oder gewachsene Zeilen des Live-Transkripts. Leer: neuer Anruf, Liste leeren.
  'call-transcript': TranscriptEntry[]
  // Mitschriften auf dem Mac haben sich geändert (neu, fertig, gelöscht)
  'call-notes': CallNoteInfo[]
  typing: { accountId: string; conversationId: string; mri: string; name: string }
  'activity-updated': { accountId: string }
  'update-state': UpdateState
  mcp: McpInfo
  'mcp-remote': McpRemoteInfo
  'agent-status': AgentStatus
  'agent-chats': AgentChatSummary[]
  'agent-item': { chatId: string; item: AgentItem }
  // Entwurf öffnen oder etwas zeigen, ausgelöst vom Agenten
  'agent-action': AgentAction
  // Klick auf einen Anhang in der Chat-Ansicht einer Mail (MAIL_FILE_LINK)
  'mail-file-link': string
  // Entfernen oder Backspace, während der Fokus im Mailtext (iframe) steht
  'mail-key': string
  // Nur an das Medienfenster eines Anrufs: Befehl mit Antwort über mediaSend
  'media-cmd': { id: number; cmd: MediaCommand }
  // Nur an das Medienfenster: Nachricht eines Empfängers der Medienbrücke
  'bridge-in': BridgeMessage
}

export type EventName = keyof EventMap

export interface TeamsBridge {
  invoke<K extends ApiName>(
    name: K,
    ...args: Parameters<ApiMethods[K]>
  ): Promise<ReturnType<ApiMethods[K]>>
  on<K extends EventName>(event: K, cb: (payload: EventMap[K]) => void): () => void
  bridgeSend(msg: BridgeMessage): void
  // Medienfenster eines Anrufs an den Hauptprozess
  mediaSend(msg: MediaHostMessage): void
  // Nutzungsereignis und Fehler der Oberfläche, ohne Antwort
  track(event: string, props?: AnalyticsProps): void
  reportError(report: UiErrorReport): void
  webContentsId: number
  platform: string
  route: string
}
