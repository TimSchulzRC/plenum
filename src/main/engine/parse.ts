/* eslint-disable @typescript-eslint/no-explicit-any */
import type {
  ActivityMeeting,
  ActivityItem,
  CallRecording,
  ActivityType,
  Attachment,
  CallLogEntry,
  ChatSummary,
  ConversationKind,
  Message,
  MessageKind,
  MessageMention,
  Reaction
} from '@shared/types'
import { intlLocale, t, uses12Hours } from '@shared/i18n'
import { meetingSubject } from '@shared/attendees'
import { parseForwardContext } from './forward'

export function mriFromLink(from: string | undefined): string {
  if (!from) return ''
  const i = from.lastIndexOf('/contacts/')
  if (i >= 0) return decodeURIComponent(from.slice(i + 10))
  const j = from.lastIndexOf('/')
  return j >= 0 && !from.startsWith('8:') ? from.slice(j + 1) : from
}

export function toMs(v: unknown): number {
  if (v == null || v === '') return 0
  if (typeof v === 'number') return v
  const s = String(v)
  if (/^\d+$/.test(s)) return Number(s)
  const t = Date.parse(s)
  return Number.isNaN(t) ? 0 : t
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
export function htmlToText(html: string): string {
  if (!html) return ''
  return html
    .replace(/<(br|\/p|\/div|\/li|\/h\d)\s*\/?>/gi, '\n')
    .replace(/<img[^>]*\balt="([^"]*)"[^>]*>/gi, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
        return Number.isNaN(n) || n > 0x10ffff ? m : String.fromCodePoint(n)
      }
      return ENTITIES[e.toLowerCase()] ?? m
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Einladungstext eines Termins (Outlook: Body, Graph: body) als Klartext. Links hinter Text bleiben als
// „Text (https://…)“ erhalten, damit die Anzeige sie anklickbar macht.
export function eventBodyText(e: any): string | undefined {
  const b = e?.body ?? e?.Body
  const raw = typeof b === 'string' ? b : (b?.content ?? b?.Content)
  if (typeof raw !== 'string') return undefined
  const text =
    /^text$/i.test(b?.contentType ?? b?.ContentType ?? '') || !/<[a-z!/]/i.test(raw)
      ? raw
      : htmlToText(
          raw
            .replace(/<(head|style)\b[\s\S]*?<\/\1>/gi, '')
            // Zeilenumbrüche im Quelltext zählen in HTML nicht
            .replace(/\s+/g, ' ')
            .replace(/<a\b[^>]*?\bhref\s*=\s*["'](https?:[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
              const label = inner.replace(/<[^>]+>/g, '').trim()
              return !label || href.startsWith(label) ? href : `${label} (${href})`
            })
        )
  return text.replace(/[ \t]*\r?\n[ \t]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim() || undefined
}

function parseJsonProp(v: unknown): any {
  if (v == null) return undefined
  if (typeof v !== 'string') return v
  try {
    return JSON.parse(v)
  } catch {
    return undefined
  }
}

function xmlValue(xml: string, tag: string): string | undefined {
  const m = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i'))
  return m ? m[1] : undefined
}

export function messageKind(type: string, deleted: boolean): MessageKind {
  if (deleted) return 'deleted'
  if (/^(Text|RichText\/Html|RichText|RichText\/Media_GenericFile|RichText\/UriObject)$/i.test(type)) return 'text'
  if (/^RichText\/Media_Card/i.test(type)) return 'card'
  if (/^Event\/Call/i.test(type) || /CallRecording|CallTranscript/i.test(type)) return 'call'
  if (/^ThreadActivity\//i.test(type)) return 'system'
  return 'unknown'
}

// Anruf-, Aufzeichnungs- oder Systemereignis statt einer Nachricht, für die Vorschau in der Chatliste
export function isEventType(type: string | undefined): boolean {
  const kind = messageKind(type ?? '', false)
  return !type || kind === 'call' || kind === 'system' || /^Control\//i.test(type)
}

export type NameLookup = (mri: string) => string | undefined

export function systemText(type: string, content: string, names: NameLookup): string {
  const name = (m?: string) => (m ? names(m.trim()) || t('Jemand') : t('Jemand'))
  const initiator = xmlValue(content, 'initiator')
  const targets = [...content.matchAll(/<target>([\s\S]*?)<\/target>/gi)].map((m) => m[1])
  switch (type) {
    case 'ThreadActivity/AddMember': {
      const who = targets.map((m) => name(m)).join(', ')
      return initiator ? t('{name} hat {who} zum Chat hinzugefügt.', { name: name(initiator), who }) : t('{who} wurde hinzugefügt.', { who })
    }
    case 'ThreadActivity/DeleteMember': {
      const who = targets.map((m) => name(m)).join(', ')
      if (initiator && targets.length === 1 && targets[0] === initiator) return t('{who} hat den Chat verlassen.', { who })
      return t('{name} hat {who} aus dem Chat entfernt.', { name: name(initiator), who })
    }
    case 'ThreadActivity/MemberJoined':
      return t('{who} ist beigetreten.', { who: targets.map((m) => name(m)).join(', ') || t('Jemand') })
    case 'ThreadActivity/MemberLeft':
      return t('{who} hat den Chat verlassen.', { who: targets.map((m) => name(m)).join(', ') || t('Jemand') })
    case 'ThreadActivity/TopicUpdate':
      return t('{name} hat den Chatnamen in „{topic}“ geändert.', { name: name(initiator), topic: htmlToText(xmlValue(content, 'value') ?? '') })
    case 'ThreadActivity/PictureUpdate':
      return t('{name} hat das Gruppenbild geändert.', { name: name(initiator) })
    case 'ThreadActivity/HistoryDisclosedUpdate':
      return t('{name} hat den Chatverlauf freigegeben.', { name: name(initiator) })
    case 'ThreadActivity/TabUpdated':
      return t('Eine Registerkarte wurde geändert.')
    default:
      return ''
  }
}

function xmlAttr(xml: string, tag: string, attr: string): string | undefined {
  const m = xml.match(new RegExp(`<${tag}\\b[^>]*\\b${attr}="([^"]*)"`, 'i'))
  return m ? m[1] : undefined
}

const unescapeXml = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

// „0:02:26.5431921“ in Sekunden
function recordingDuration(v: string | undefined): number | undefined {
  const m = v?.match(/^(?:(\d+)\.)?(\d+):(\d{2}):(\d{2})(?:\.\d+)?$/)
  if (!m) return undefined
  const sec = Number(m[1] ?? 0) * 86400 + Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4])
  return sec > 0 ? sec : undefined
}

// Aufzeichnung oder Transkript einer Besprechung. Teams schickt dazu mehrere Nachrichten: Initial
// (gestartet), ChunkFinished (wird verarbeitet), Success (fertig, mit Link auf die Datei in OneDrive).
export function parseRecording(content: string): CallRecording | undefined {
  if (!/<URIObject\b/i.test(content)) return undefined
  const raw = (xmlAttr(content, 'RecordingStatus', 'status') ?? '').toLowerCase()
  const status: CallRecording['status'] =
    raw === 'success' ? 'ready' : /fail|error|abort/.test(raw) ? 'failed' : raw === 'initial' || raw === 'started' || raw === 'recording' ? 'started' : 'processing'
  const types = (xmlAttr(content, 'RecordingContent', 'contentTypes') ?? '').split(/[\s,]+/).filter(Boolean)
  const rec: CallRecording = { status, transcriptOnly: types.length > 0 && types.every((x) => /^transcript$/i.test(x)) }
  const title = xmlValue(content, 'Title')
  if (title) rec.title = htmlToText(title).trim() || undefined
  const durationSec = recordingDuration(xmlAttr(content, 'RecordingContent', 'duration'))
  if (durationSec) rec.durationSec = durationSec
  // Erst der Eintrag für OneDrive, sonst der Link „Play“. Nur https: Der Link öffnet sich im Browser.
  const odsp = content.match(/<item\b[^>]*\btype="onedriveForBusinessVideo"[^>]*\buri="([^"]+)"/i)?.[1] ?? content.match(/<a\b[^>]*\bhref="([^"]+)"/i)?.[1]
  const url = odsp ? unescapeXml(odsp) : undefined
  if (url && /^https:\/\//i.test(url)) rec.url = url
  return rec
}

function recordingText(rec: CallRecording | undefined): string {
  if (!rec) return t('Aufzeichnung verfügbar')
  switch (rec.status) {
    case 'ready':
      if (rec.transcriptOnly) return rec.title ? t('Transkript: {title}', { title: rec.title }) : t('Transkript verfügbar')
      return rec.title ? t('Aufzeichnung: {title}', { title: rec.title }) : t('Aufzeichnung verfügbar')
    case 'started':
      return rec.transcriptOnly ? t('Transkription gestartet') : t('Aufzeichnung gestartet')
    case 'failed':
      return rec.transcriptOnly ? t('Transkription fehlgeschlagen') : t('Aufzeichnung fehlgeschlagen')
    default:
      // Zwischenstand, die fertige Nachricht folgt
      return ''
  }
}

function callText(type: string, content: string): string {
  if (/CallRecording/i.test(type)) return recordingText(parseRecording(content))
  // Begleitet die Aufzeichnung mit Kennungen für Teams' Nachbereitung. Was man öffnen kann, steht dort.
  if (/CallTranscript/i.test(type)) return ''
  if (/<ended\/?>|type="ended"/i.test(content)) {
    const d = xmlValue(content, 'duration')
    const sec = d ? Number(d) : NaN
    if (!Number.isNaN(sec) && sec > 0) {
      const h = Math.floor(sec / 3600)
      const m = Math.floor((sec % 3600) / 60)
      const s = Math.floor(sec % 60)
      return t('Anruf beendet · {duration}', { duration: `${h ? h + ' h ' : ''}${m ? m + ' min ' : ''}${s} s` })
    }
    return t('Anruf beendet')
  }
  if (/missed|verpasst/i.test(content)) return t('Verpasster Anruf')
  if (/type="started"|<started/i.test(content)) return t('Besprechung gestartet')
  return t('Anruf')
}

function parseReactions(props: any): Reaction[] {
  const em = parseJsonProp(props?.emotions)
  if (!Array.isArray(em)) return []
  return em
    .map((e: any) => ({
      key: String(e.key),
      users: (Array.isArray(e.users) ? e.users : []).map((u: any) => ({ mri: String(u.mri), time: toMs(u.time) }))
    }))
    .filter((r: Reaction) => r.users.length > 0)
}

// properties.mentions: [{ itemid, mri, mentionType, displayName }], itemid passt zum
// itemid-Attribut des Erwähnungs-Elements im HTML
function parseMentions(props: any): MessageMention[] {
  const list = parseJsonProp(props?.mentions)
  if (!Array.isArray(list)) return []
  return list
    .filter((m: any) => m?.itemid != null && typeof m?.mri === 'string' && m.mri)
    .map((m: any) => ({ id: String(m.itemid), mri: m.mri, ...(m.mentionType ? { type: String(m.mentionType) } : {}) }))
}

function parseAttachments(props: any): Attachment[] {
  const out: Attachment[] = []
  const files = parseJsonProp(props?.files)
  if (Array.isArray(files)) {
    for (const f of files) {
      out.push({
        kind: 'file',
        name: f.fileName || f.title || f.fileInfo?.fileName || t('Datei'),
        url: f.fileInfo?.fileUrl || f.objectUrl || f.fileInfo?.shareUrl || f.baseUrl,
        fileType: f.fileType || f.type,
        size: f.fileInfo?.fileSize
      })
    }
  }
  return out
}

export function mapChatsvcMessage(raw: any, myMri: string, names: NameLookup): Message {
  const type: string = raw.messagetype || raw.messageType || 'Text'
  const props = raw.properties || {}
  const deleted = !!(props.deletetime || props.deleteTime) || (raw.content === '' && /RichText|Text/.test(type) && !!props.deletetime)
  const from = mriFromLink(raw.from)
  const kind = messageKind(type, deleted)
  const content: string = raw.content ?? ''
  const isHtml = /Html|RichText/i.test(type) || /^<\w/.test(content)
  const html = kind === 'text' || kind === 'card' || kind === 'unknown' ? (isHtml ? content : escapeHtml(content)) : ''
  let parentId: string | undefined
  const link: string = raw.conversationLink || raw.conversationlink || ''
  const pm = link.match(/;messageid=(\d+)/)
  if (pm) parentId = pm[1]
  if (raw.parentMessageId) parentId = String(raw.parentMessageId)
  const time = toMs(raw.composetime || raw.composeTime || raw.originalarrivaltime || raw.originalArrivalTime || raw.id)
  const msg: Message = {
    id: String(raw.id),
    conversationId: String(raw.conversationid || raw.conversationId || raw.containerId || '').replace(/;messageid=\d+$/, ''),
    clientMessageId: raw.clientmessageid || raw.clientMessageId,
    type,
    kind,
    from,
    fromName: raw.imdisplayname || raw.imDisplayName || names(from) || '',
    isMine: !!myMri && from === myMri,
    time,
    editedTime: toMs(props.edittime || props.editTime) || undefined,
    html,
    text: kind === 'text' || kind === 'card' ? htmlToText(content) : '',
    subject: props.subject || undefined,
    importance: props.importance === 'high' ? 'high' : props.importance === 'urgent' ? 'urgent' : undefined,
    reactions: parseReactions(props),
    attachments: parseAttachments(props),
    parentId
  }
  const mentions = parseMentions(props)
  if (mentions.length) msg.mentions = mentions
  const fwd = kind === 'text' ? parseForwardContext(props.originalMessageContext) : undefined
  if (fwd) {
    const name = names(fwd.from)
    msg.forwarded = { from: fwd.from, ...(name ? { fromName: name } : {}), ...(fwd.time ? { time: fwd.time } : {}) }
  }
  if (kind === 'system') msg.systemText = systemText(type, content, names)
  if (kind === 'call') {
    msg.systemText = callText(type, content)
    const rec = /CallRecording/i.test(type) ? parseRecording(content) : undefined
    if (rec) msg.recording = rec
  }
  if (kind === 'card') {
    const cards = parseJsonProp(props.cards)
    if (Array.isArray(cards) && cards.length > 0 && !msg.text) msg.text = t('Karte')
  }
  return msg
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')
}

export function previewText(raw: any): string {
  if (!raw) return ''
  const type: string = raw.messagetype || raw.messageType || ''
  const content: string = raw.content || ''
  if (/^ThreadActivity/i.test(type)) return ''
  if (/^Event\/Call/i.test(type) || /CallRecording|CallTranscript/i.test(type)) return callText(type, content)
  if (/Media_Card/i.test(type)) return t('Karte gesendet')
  const text = htmlToText(content)
  if (!text && /<img/i.test(content)) return t('Bild')
  return text.replace(/\s+/g, ' ').slice(0, 200)
}

// Begleitnachricht zum Transkript (JSON mit Kennungen) und Zwischenstände einer Aufzeichnung:
// Im Chat steht dazu nichts, also auch keine Mitteilung.
export function isSilentMessage(raw: any): boolean {
  const type: string = raw?.messagetype || raw?.messageType || ''
  return /CallRecording|CallTranscript/i.test(type) && !previewText(raw)
}

// Anrufereignis „Besprechung gestartet“ (Event/Call mit <partlist type="started">): wer gestartet hat, sonst
// undefined. Der Name steht im Ereignis, die Kennung im Teilnehmer oder im Absender.
export function meetingStart(raw: any): { mri: string; name?: string } | undefined {
  const type: string = raw?.messagetype || raw?.messageType || ''
  const content: string = raw?.content || ''
  if (!/^Event\/Call/i.test(type) || !/<partlist\b[^>]*\btype="started"/i.test(content)) return undefined
  const mri = unescapeXml(xmlAttr(content, 'part', 'identity') || mriFromLink(raw.from) || '')
  const name = xmlValue(content, 'name')
  return { mri, name: name ? unescapeXml(name).trim() || undefined : raw.imdisplayname || raw.imDisplayName || undefined }
}

export function conversationKind(id: string, tp: any, csa?: any): ConversationKind {
  const pt = String(tp?.productThreadType || '')
  const tt = String(tp?.threadType || csa?.threadType || '')
  if (id.startsWith('48:')) return id === '48:notes' ? 'self' : 'system'
  if (id.includes('@unq.gbl.spaces') || pt === 'OneToOneChat' || csa?.isOneOnOne) return 'oneOnOne'
  if (id.includes('meeting_') || pt === 'Meeting' || csa?.chatType === 'meeting' || tt === 'meeting') return 'meeting'
  if (id.includes('@thread.tacv2') || id.includes('@thread.skype') || /Channel|Space|Topic/i.test(pt) || tt === 'space' || tt === 'topic')
    return 'channel'
  return 'group'
}

// Stummgeschaltet laut Eigenschaft "alerts" der Unterhaltung, undefined wenn sie fehlt
export function mutedFromAlerts(properties: any): boolean | undefined {
  const v = properties?.alerts
  if (v === undefined || v === null) return undefined
  return String(v).toLowerCase() === 'false'
}

// Horizon-Format: "<lastReadMessageId>;<timestamp>;<clientMessageId>"
export function parseHorizon(v: unknown): number {
  if (!v) return 0
  if (typeof v === 'object') {
    const o = v as any
    return toMs(o.originalArrivalTime ?? o.timeStamp ?? 0)
  }
  const first = String(v).split(';')[0]
  return toMs(first)
}

export function mapActivity(raw: any, names: NameLookup): ActivityItem | null {
  const props = raw.properties || {}
  const act = parseJsonProp(props.activity)
  if (!act) return null
  const rawType: string = act.activityType || 'other'
  const sub: string = act.activitySubtype || ''
  const typeMap: Record<string, ActivityType> = {
    mention: 'mention',
    mentionInChat: 'mention',
    teamMention: 'mention',
    channelMention: 'mention',
    tagMention: 'mention',
    reply: 'reply',
    replyToReply: 'reply',
    threadReply: 'reply',
    follow: 'reply',
    reaction: 'reaction',
    reactionInChat: 'reaction',
    like: 'like',
    call: 'call',
    missedCall: 'call',
    callRecording: 'call',
    meetingStarted: 'meeting',
    meetingRecording: 'meeting',
    msGraph: 'other',
    teamMembershipChange: 'membership',
    memberAdded: 'membership',
    addedToTeam: 'membership'
  }
  const ctx = act.activityContext || {}
  const preview = htmlToText(act.messagePreview || ctx.parentMessagePreview || '')
  const meeting = meetingActivity(rawType, sub, preview, ctx.location)
  const type = meeting ? 'meeting' : typeMap[rawType] || 'other'
  const actorName = act.sourceUserImDisplayName || names(act.sourceUserId) || act.sourceAppDisplayName || ''
  const reactionEmoji: Record<string, string> = { like: '👍', heart: '❤️', laugh: '😆', surprised: '😮', sad: '🙁', angry: '😠' }
  let title = ''
  switch (rawType) {
    case 'mention':
    case 'mentionInChat':
      title =
        sub === 'channel' ? t('hat einen Kanal erwähnt') : sub === 'team' ? t('hat ein Team erwähnt') : sub === 'tag' ? t('hat ein Tag erwähnt') : t('hat dich erwähnt')
      break
    case 'reply':
    case 'threadReply':
      title = t('hat auf deinen Beitrag geantwortet')
      break
    case 'replyToReply':
      title = t('hat in einer Unterhaltung geantwortet')
      break
    case 'follow':
      title = sub === 'channelNewMessage' ? t('hat in einem Kanal gepostet, dem du folgst') : t('hat in einer gefolgten Unterhaltung geschrieben')
      break
    case 'reaction':
    case 'reactionInChat':
      title = t('hat mit {emoji} reagiert', { emoji: reactionEmoji[sub] ?? '👍' })
      break
    case 'call':
    case 'missedCall':
      title = sub === 'missedCall' || rawType === 'missedCall' ? t('Verpasster Anruf') : t('Anruf')
      break
    case 'msGraph':
      title = meeting
        ? meetingTitle(sub, meeting)
        : act.sourceAppDisplayName
          ? t('über {app}', { app: act.sourceAppDisplayName })
          : t('Benachrichtigung')
      break
    case 'teamMembershipChange':
    case 'memberAdded':
    case 'addedToTeam':
      title = t('hat dich zu einem Team hinzugefügt')
      break
    default:
      title = t('Neue Aktivität')
  }
  return {
    id: String(raw.id),
    type,
    rawType,
    time: toMs(act.activityTimestamp || raw.originalarrivaltime || raw.composetime),
    actor: act.sourceUserId,
    actorName,
    title,
    preview,
    location: act.sourceThreadTopic || formatLocation(ctx.location),
    conversationId: act.sourceThreadId,
    messageId: act.sourceReplyChainId ? String(act.sourceReplyChainId) : act.sourceMessageId ? String(act.sourceMessageId) : undefined,
    teamId: ctx.teamId,
    ...(meeting ? { meeting } : {}),
    read: false
  }
}

// Hinweis des Kalenders auf eine Einladung, Änderung oder Absage (msGraph mit Untertyp …meeting…). Der
// Feed nennt nur den Betreff (als Vorschau) und den Zeitraum (im Ort), keine Termin-ID.
export function meetingActivity(rawType: string, sub: string, preview: string, location: unknown): ActivityMeeting | undefined {
  if (rawType !== 'msGraph' || !/meeting/i.test(sub)) return undefined
  const range = parseRange(location)
  if (!range) return undefined
  const cancelled = /cancel/i.test(sub) || /^\s*(abgesagt|canceled|cancelled)\s*:/i.test(preview)
  return { subject: meetingSubject(preview), start: range.start, ...(range.end ? { end: range.end } : {}), cancelled }
}

function meetingTitle(sub: string, m: ActivityMeeting): string {
  if (m.cancelled) return t('hat eine Besprechung abgesagt')
  if (/invite|new|creat/i.test(sub)) return t('hat dich zu einer Besprechung eingeladen')
  return t('hat eine Besprechung aktualisiert')
}

// <StartDateTime> und <EndDateTime> aus dem Kontext-Ort von Besprechungs-Updates
function parseRange(v: unknown): { start: number; end?: number } | undefined {
  if (!v) return undefined
  const str = typeof v === 'string' ? v : JSON.stringify(v)
  const start = Date.parse(str.match(/<StartDateTime>([^<]+)<\/StartDateTime>/)?.[1] ?? '')
  if (!Number.isFinite(start)) return undefined
  const end = Date.parse(str.match(/<EndDateTime>([^<]+)<\/EndDateTime>/)?.[1] ?? '')
  return { start, ...(Number.isFinite(end) ? { end } : {}) }
}

// Kontext-Ort ist bei Besprechungs-Updates ein JSON mit <DateTimeRange>
function formatLocation(v: unknown): string | undefined {
  if (!v) return undefined
  const range = parseRange(v)
  if (range) {
    const s = new Date(range.start)
    const e = range.end !== undefined ? new Date(range.end) : undefined
    const day = s.toLocaleDateString(intlLocale(), { weekday: 'short', day: 'numeric', month: 'short' })
    const h12 = uses12Hours()
    const time = (d: Date) => d.toLocaleTimeString(intlLocale(), { hour: h12 ? 'numeric' : '2-digit', minute: '2-digit', hour12: h12 })
    return e ? `${day}, ${time(s)} – ${time(e)}` : `${day}, ${time(s)}`
  }
  const str = typeof v === 'string' ? v : JSON.stringify(v)
  if (/^[{[]/.test(str.trim())) return undefined
  return str
}

// Ziele, die Teams nie im Anrufverlauf zeigt (callLogsBlacklistedMRIs aus config-prod): Dienstnummern
// *11 bis *13 und zwei Bots, darunter der Echo-Bot für Testanrufe
const HIDDEN_CALL_PEERS = new Set(['4:*11', '4:*12', '4:*13', '28:72679538-1a2c-4dde-9484-3c2dc6b4d88e', '28:cf28171e-fcfd-47e4-a1d6-79460b0b3ca0'])

export function mapCallLog(raw: any, myMri: string): CallLogEntry | null {
  const props = raw.properties || {}
  const cl = parseJsonProp(props['call-log'] || props.callLog)
  if (!cl) return null
  const dir = cl.callDirection === 'incoming' ? 'incoming' : 'outgoing'
  let peer = dir === 'incoming' ? cl.originatorParticipant || { id: cl.originator } : cl.targetParticipant || { id: cl.target }
  // Ausgehender Gruppenanruf ohne Ziel: Gegenüber aus der Teilnehmerliste ohne mich und ohne Bots wie Teams.
  // Bleibt niemand übrig (nur ich und der Echo-Bot), zeigt Teams den Anruf nicht.
  if (!peer?.id && dir === 'outgoing' && Array.isArray(cl.participantList)) {
    const others = cl.participantList.filter((p: any) => p?.id && p.id !== myMri && !String(p.id).startsWith('28:'))
    if (!others.length) return null
    if (others.length === 1) peer = others[0]
  }
  if (HIDDEN_CALL_PEERS.has(peer?.id)) return null
  // Teilnehmer ohne mich und Bots, nur bei Gruppenanrufen (mehr als eine Gegenseite)
  const others: string[] = Array.isArray(cl.participantList) ? cl.participantList.map((p: any) => String(p?.id ?? '')).filter((id: string) => id && id !== myMri && !id.startsWith('28:') && !HIDDEN_CALL_PEERS.has(id)) : []
  const start = toMs(cl.startTime)
  const connect = toMs(cl.connectTime)
  const end = toMs(cl.endTime)
  const state = /accepted/i.test(cl.callState) ? 'accepted' : /missed/i.test(cl.callState) ? 'missed' : /declined/i.test(cl.callState) ? 'declined' : 'unknown'
  return {
    id: String(raw.id),
    time: start || toMs(raw.originalarrivaltime ?? raw.originalArrivalTime),
    direction: dir,
    state,
    connectedAt: connect && end ? connect : undefined,
    endedAt: connect && end ? end : undefined,
    durationSec: connect && end ? Math.round((end - connect) / 1000) : undefined,
    peerMri: peer?.id && peer.id !== myMri ? peer.id : undefined,
    peerName: peer?.displayName,
    callType: cl.callType,
    threadId: cl.threadId,
    participants: others.length > 1 ? others : undefined
  }
}

export function sortChats(chats: ChatSummary[]): ChatSummary[] {
  return chats.sort((a, b) => b.lastActivity - a.lastActivity)
}
