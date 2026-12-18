// Welche Aufrufe der Oberfläche als Nutzungsereignis zählen und mit welchen Eigenschaften.
// Ohne Electron-Abhängigkeiten, damit `pnpm test` die Zuordnung prüfen kann.
// Eigenschaften enthalten nie Inhalte, Namen, Adressen oder IDs von Unterhaltungen.
import type { ApiMethods, ApiName } from '../shared/ipc'
import type { AnalyticsProps } from '../shared/analytics'

export interface UsageContext {
  // Art der Unterhaltung (oneOnOne, group, meeting, channel …), ohne deren ID
  conversationKind(accountId: string, conversationId: string): string | undefined
}

export interface UsageSpec {
  event: string
  props?: AnalyticsProps
  // Häufige Aufrufe wie die Personensuche beim Tippen: höchstens ein Ereignis je Zeitraum
  throttleMs?: number
  // Ereignis nur, wenn der Aufruf ein Ergebnis hatte (z. B. kein abgebrochener Dateidialog)
  onlyWithResult?: boolean
  // Eigenschaften aus dem Ergebnis, z. B. ob die Testmitteilung ankam
  resultProps?: (result: unknown) => AnalyticsProps
}

type Args<K extends ApiName> = Parameters<ApiMethods[K]>
type Mapper<K extends ApiName> = (args: Args<K>, ctx: UsageContext) => UsageSpec | null

// Nachrichten: nur, was drin ist, nie der Inhalt
export function messageFeatures(html: string): AnalyticsProps {
  return {
    has_images: /<img\b/i.test(html),
    has_gif: /schema\.skype\.com\/Giphy/i.test(html),
    has_quote: /schema\.skype\.com\/Reply/i.test(html),
    has_code: /<(pre|code)\b/i.test(html),
    has_list: /<(ul|ol)\b/i.test(html),
    has_link: /<a\b/i.test(html)
  }
}

// Bildschirm- oder Fensterfreigabe: die ID sagt, welche Art gewählt wurde
export function displaySourceKind(id: string | null): 'screen' | 'window' | 'cancelled' {
  if (!id) return 'cancelled'
  return id.startsWith('screen') ? 'screen' : 'window'
}

// Reaktionen heißen in Teams like, heart, laugh … oder tragen den Emoji-Code. Alles andere fällt weg.
function reactionKey(key: string): string {
  return /^[\w-]{1,40}$/.test(key) ? key : 'other'
}

const MAPPERS: { [K in ApiName]?: Mapper<K> } = {
  addAccount: () => ({ event: 'account_add_started' }),
  removeAccount: () => ({ event: 'account_removed' }),
  showLogin: () => ({ event: 'sign_in_window_opened' }),
  reloadAccount: () => ({ event: 'account_reconnect_clicked' }),
  getDebugInfo: () => ({ event: 'connection_details_opened' }),
  requestPlenumCode: () => ({ event: 'plenum_code_requested' }),
  verifyPlenumCode: () => ({ event: 'plenum_signed_in' }),
  signOutPlenum: () => ({ event: 'plenum_signed_out' }),

  sendMessage: ([accountId, conversationId, html, opts], ctx) => ({
    event: 'message_sent',
    props: {
      conversation_kind: ctx.conversationKind(accountId, conversationId),
      is_thread_reply: !!opts?.replyToId,
      has_subject: !!opts?.subject,
      importance: opts?.importance ?? 'normal',
      ...messageFeatures(html)
    }
  }),
  editMessage: ([accountId, conversationId], ctx) => ({ event: 'message_edited', props: { conversation_kind: ctx.conversationKind(accountId, conversationId) } }),
  deleteMessage: ([accountId, conversationId], ctx) => ({ event: 'message_deleted', props: { conversation_kind: ctx.conversationKind(accountId, conversationId) } }),
  setReaction: ([accountId, conversationId, , key, on], ctx) => ({
    event: on ? 'reaction_added' : 'reaction_removed',
    props: { reaction: reactionKey(key), conversation_kind: ctx.conversationKind(accountId, conversationId) }
  }),
  searchPeople: () => ({ event: 'people_searched', throttleMs: 60_000 }),
  searchGifs: () => ({ event: 'gifs_searched', throttleMs: 60_000 }),
  setMyPresence: ([, availability]) => ({ event: 'presence_changed', props: { availability } }),
  setOutOfOffice: ([, o]) => ({
    event: 'out_of_office_set',
    props: { status: o.status, external_audience: o.externalAudience, hours: o.status === 'scheduled' && o.start != null && o.end != null ? Math.round((o.end - o.start) / 3_600_000) : undefined }
  }),
  createChat: ([, mris, topic]) => ({ event: 'chat_created', props: { members: mris.length, has_topic: !!topic } }),
  openChatWith: ([, , from]) => ({ event: from === 'chat' ? 'chat_opened_from_message' : 'chat_opened_from_call' }),
  reorderFolder: () => ({ event: 'chat_section_changed', props: { action: 'reorder' } }),
  addToFolder: () => ({ event: 'chat_section_changed', props: { action: 'add' } }),
  removeFromFolder: () => ({ event: 'chat_section_changed', props: { action: 'remove' } }),
  setChatMuted: ([accountId, conversationId, muted], ctx) => ({ event: muted ? 'chat_muted' : 'chat_unmuted', props: { conversation_kind: ctx.conversationKind(accountId, conversationId) } }),
  markActivityRead: () => ({ event: 'activity_marked_read' }),
  markActivityItemRead: () => ({ event: 'activity_item_opened' }),
  sendMailDraft: ([, , stats]) => ({
    event: 'mail_sent',
    props: { kind: stats.kind, recipients: stats.recipients, attachments: stats.attachments, signature: stats.signature, delay: stats.delay ?? 0 }
  }),
  deleteMail: () => ({ event: 'mail_deleted' }),
  archiveMail: () => ({ event: 'mail_archived' }),
  moveMail: ([, , , kind]) => ({ event: 'mail_moved', props: { to: kind ?? 'other' } }),
  setMailFlag: ([, , flagged]) => ({ event: 'mail_flagged', props: { flagged } }),
  setMailReaction: ([, , reaction]) => ({ event: 'mail_reacted', props: { reaction: reaction ?? 'none' } }),
  setMailRead: ([, , isRead]) => ({ event: 'mail_marked', props: { read: isRead } }),
  openMailAttachment: ([, , , mode]) => ({ event: 'mail_attachment_opened', props: { mode } }),
  saveMailAttachments: ([, , ids, target]) => ({ event: 'mail_attachments_saved', props: { count: ids.length, target } }),
  showSavedFile: () => ({ event: 'saved_file_shown' }),
  // Dateien: nur die Art des Orts und Anzahlen, nie Namen, Pfade oder IDs. Folgeseiten zählen nicht.
  listDrive: ([, loc, next]) => (next ? null : { event: loc.kind === 'search' ? 'files_searched' : 'files_listed', props: { location: loc.kind }, throttleMs: loc.kind === 'search' ? 60_000 : undefined }),
  // from: Ansicht „Dateien“ (drive) oder Datei aus einer Nachricht (message)
  openDriveItem: ([, file, mode]) => ({ event: 'file_opened', props: { mode, from: 'url' in file ? 'message' : 'drive' } }),
  previewDriveItem: ([, file]) => ({ event: 'file_previewed', props: { from: 'url' in file ? 'message' : 'drive' } }),
  uploadDriveFiles: ([, , files]) => ({ event: 'files_uploaded', props: { count: files.length } }),
  createDriveFolder: () => ({ event: 'files_folder_created' }),
  createEvent: ([, ev]) => ({
    event: 'calendar_event_created',
    props: {
      all_day: ev.isAllDay,
      teams_meeting: ev.teamsMeeting,
      attendees: ev.attendees.length,
      has_location: !!ev.location,
      has_body: !!ev.body
    }
  }),
  moveEvent: () => ({ event: 'calendar_event_moved' }),

  respondToEvent: ([, , r]) => ({
    event: 'calendar_event_responded',
    props: { reply: r.reply, send_response: r.sendResponse, has_comment: !!(r.sendResponse && r.comment?.trim()) }
  }),

  deleteEvent: ([, , series]) => ({ event: 'calendar_event_deleted', props: { series: !!series } }),

  joinMeeting: () => ({ event: 'meeting_join_clicked' }),
  startCall: ([, target, video]) => ({
    event: 'call_start_clicked',
    props: { video, target: target.conversationId ? 'chat' : 'people', people: target.mris?.length }
  }),
  callAction: ([action, arg]) => ({ event: 'call_action', props: { action, reaction: action === 'react' && arg ? reactionKey(arg) : undefined } }),
  answerIncoming: ([, mode]) => ({ event: 'incoming_call_answered', props: { mode } }),
  popoutStream: () => ({ event: 'call_video_popped_out' }),
  setCallCompact: ([compact]) => ({ event: 'call_compact_view', props: { on: compact } }),
  openCallChat: () => ({ event: 'call_chat_opened' }),
  // Der Lautstärkeregler meldet jeden Schritt: höchstens ein Ereignis pro Minute
  setCallSound: ([sound]) =>
    sound.muted !== undefined ? { event: 'call_sound_muted', props: { on: sound.muted } } : { event: 'call_volume_changed', props: { volume: sound.volume }, throttleMs: 60_000 },
  setAlwaysOnTop: ([on]) => ({ event: 'call_video_always_on_top', props: { on } }),
  pickDisplaySource: ([sourceId]) => ({ event: 'screen_share_source_picked', props: { kind: displaySourceKind(sourceId) } }),
  openScreenCaptureSettings: () => ({ event: 'screen_capture_settings_opened' }),
  setCallDevice: ([kind]) => ({ event: 'call_device_changed', props: { kind } }),
  getCallNote: () => ({ event: 'call_notes_opened' }),
  deleteCallNote: () => ({ event: 'call_notes_deleted' }),
  retryCallNote: () => ({ event: 'call_notes_retried' }),
  // Sprache als Kennung ('auto', de-DE …), nichts aus der Mitschrift
  redoCallNote: ([, language]) => ({ event: 'call_notes_redone', props: { language } }),
  // Ergebnis: ob Teams die Person angerufen hat, sonst der Schritt, an dem es scheiterte
  addCallParticipant: () => ({
    event: 'call_participant_added',
    resultProps: (r) => {
      const res = r as { ok?: boolean; reason?: string } | undefined
      return { ok: !!res?.ok, reason: res?.reason }
    }
  }),

  testNotification: () => ({
    event: 'notification_tested',
    resultProps: (r) => {
      const res = r as { ok?: boolean; error?: string } | undefined
      return { ok: !!res?.ok, error: res?.error }
    }
  }),
  setMcpEnabled: ([on]) => ({ event: 'mcp_toggled', props: { on } }),
  resetMcpToken: () => ({ event: 'mcp_token_reset' }),
  setMcpRemoteEnabled: ([on]) => ({ event: 'mcp_remote_toggled', props: { on } }),
  rotateMcpRemote: () => ({ event: 'mcp_remote_rotated' }),
  imageAction: ([, action]) => (action === 'menu' ? null : { event: 'image_action', props: { action } }),
  openNotificationSettings: () => ({ event: 'notification_settings_opened' }),
  // Ergebnis: Zustand der angefragten Freigabe danach (granted, denied …)
  requestPermission: ([kind]) => ({
    event: 'permission_requested',
    props: { kind },
    resultProps: (r) => ({ state: (r as Partial<Record<string, string>> | undefined)?.[kind] })
  }),
  openPermissionSettings: ([kind]) => ({ event: 'permission_settings_opened', props: { kind } }),
  checkForUpdates: () => ({ event: 'update_check_clicked' }),
  downloadUpdate: () => ({ event: 'update_download_clicked' }),
  installUpdate: () => ({ event: 'update_install_clicked' })
}

export function usageFor<K extends ApiName>(name: K, args: Args<K>, ctx: UsageContext): UsageSpec | null {
  const mapper = MAPPERS[name] as Mapper<K> | undefined
  return mapper ? mapper(args, ctx) : null
}
