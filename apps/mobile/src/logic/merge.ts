// Listen aller Konten zu einer: Chats, Mails, Aktivität und Anrufe. Reine Funktionen, getestet in
// test/mobile-merge.test.ts.
import type { ActivityItem, CallLogEntry, ChatSummary, MailSummary, Person } from '@shared/types'
import type { PhoneChats } from '@shared/phone/api'
import { t } from '@shared/i18n'

export interface AccountItem<T> {
  account: string
  item: T
}

export interface ChatRow {
  account: string
  chat: ChatSummary
  title: string
  // Gegenüber im 1:1-Chat, für Profilbild und „Person stummschalten“
  peer?: { mri: string; name: string }
}

const LISTED = new Set(['oneOnOne', 'group', 'meeting', 'self'])

// Name eines Chats ohne Titel: die anderen Mitglieder, wie in Teams
export function chatTitle(chat: ChatSummary, names: Record<string, string>, me?: Person): string {
  if (chat.title?.trim()) return chat.title.trim()
  if (chat.kind === 'self') return t('Notizen für mich')
  const others = chat.members.filter((m) => m !== me?.mri)
  const named = others.map((m) => chat.memberNames?.[m] ?? names[m]).filter((n): n is string => !!n)
  if (named.length) return named.slice(0, 4).join(', ') + (named.length > 4 ? ` +${named.length - 4}` : '')
  return chat.lastMessage?.fromName || t('Chat')
}

export function chatPeer(chat: ChatSummary, names: Record<string, string>, me?: Person): { mri: string; name: string } | undefined {
  if (chat.kind !== 'oneOnOne') return undefined
  const mri = chat.members.find((m) => m !== me?.mri)
  if (!mri) return undefined
  return { mri, name: chat.memberNames?.[mri] ?? names[mri] ?? chat.title ?? '' }
}

// Neueste Aktivität zuerst, ausgeblendete und reine Systemchats fehlen
export function mergeChats(lists: { account: string; data: PhoneChats | undefined }[]): ChatRow[] {
  const rows: ChatRow[] = []
  for (const { account, data } of lists) {
    if (!data) continue
    for (const chat of data.chats) {
      if (chat.hidden || !LISTED.has(chat.kind)) continue
      rows.push({ account, chat, title: chatTitle(chat, data.names, data.me), peer: chatPeer(chat, data.names, data.me) })
    }
  }
  return rows.sort((a, b) => b.chat.lastActivity - a.chat.lastActivity)
}

export function mergeMail(lists: { account: string; items: MailSummary[] | undefined }[]): AccountItem<MailSummary>[] {
  return lists
    .flatMap(({ account, items }) => (items ?? []).map((item) => ({ account, item })))
    .sort((a, b) => b.item.received - a.item.received)
}

export function mergeActivity(lists: { account: string; items: ActivityItem[] | undefined }[]): AccountItem<ActivityItem>[] {
  return lists
    .flatMap(({ account, items }) => (items ?? []).map((item) => ({ account, item })))
    .sort((a, b) => b.item.time - a.item.time)
}

export function mergeCalls(lists: { account: string; items: CallLogEntry[] | undefined }[]): AccountItem<CallLogEntry>[] {
  return lists
    .flatMap(({ account, items }) => (items ?? []).map((item) => ({ account, item })))
    .sort((a, b) => b.item.time - a.item.time)
}

// Vorschau in der Chatliste: „Du: …“ bei eigenen Nachrichten, in Gruppen mit Vornamen
export function chatPreview(chat: ChatSummary): string {
  const m = chat.lastMessage
  if (!m) return ''
  const text = m.text.replace(/\s+/g, ' ').trim()
  if (m.isMine) return t('Du: {text}', { text })
  if (chat.kind === 'group' || chat.kind === 'meeting') {
    const first = m.fromName.split(/[\s,]+/).filter(Boolean)[0]
    return first ? `${first}: ${text}` : text
  }
  return text
}

// Ersetzt einen Eintrag in einer Liste (etwa nach „gelesen“), ohne die Reihenfolge zu ändern
export function patchById<T extends { id: string }>(items: T[] | undefined, id: string, patch: Partial<T>): T[] | undefined {
  return items?.map((x) => (x.id === id ? { ...x, ...patch } : x))
}

export function removeById<T extends { id: string }>(items: T[] | undefined, id: string): T[] | undefined {
  return items?.filter((x) => x.id !== id)
}
