// Aktionen, die etwas auf einem Gerät ändern. Die Liste ändert sich sofort, das Gerät folgt. Scheitert es,
// kommt der alte Stand beim nächsten Laden zurück und eine Meldung erscheint.
import * as Haptics from 'expo-haptics'
import { Alert, Linking } from 'react-native'
import { t } from '@shared/i18n'
import { REPLY_RESPONSE } from '@shared/rsvp'
import { meetingLink } from '@shared/meeting-links'
import type { CalendarEvent, ChatSummary, EventReply, MailSummary } from '@shared/types'
import { patchById, removeById } from '../logic/merge'
import { errorCode } from '../logic/phone-call'
import { errorText } from '../ui/status'
import { phone } from './phone'
import { load, mutateAll, reloadMatching } from './use-phone'

function report(e: unknown) {
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
  Alert.alert(t('Das hat nicht geklappt.'), errorText(errorCode(e)))
}

// ---------- Kalender ----------

export function joinUrlOf(e: CalendarEvent): string | undefined {
  return e.joinUrl || meetingLink(e.location)
}

// Teams oder Zoom öffnen den Link selbst, sonst Safari
export function join(e: CalendarEvent): void {
  const url = joinUrlOf(e)
  if (url) void Linking.openURL(url).catch(report)
}

export async function respond(account: string, event: CalendarEvent, reply: EventReply): Promise<void> {
  void Haptics.selectionAsync()
  const before = event.myResponse
  const set = (myResponse: string | undefined) =>
    mutateAll('calendar', (list, args) => (args.account === account ? (patchById(list, event.id, { myResponse }) ?? list) : list))
  set(REPLY_RESPONSE[reply])
  try {
    await phone('respondToEvent', { account, eventId: event.id, response: { reply, sendResponse: true } })
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
  } catch (e) {
    set(before)
    report(e)
  }
}

// ---------- Chats ----------

export async function markChatRead(account: string, chat: ChatSummary): Promise<void> {
  const last = chat.lastMessage
  mutateAll('chats', (data, args) => (args.account === account ? { ...data, chats: patchById(data.chats, chat.id, { unread: false }) ?? data.chats } : data))
  if (!last) return
  try {
    await phone('markRead', { account, conversationId: chat.id, messageId: last.id })
  } catch (e) {
    report(e)
    void load('chats', { account })
  }
}

// ---------- Mail ----------

function patchMail(account: string, id: string, patch: Partial<MailSummary>) {
  mutateAll('mailList', (page, args) => (args.account === account ? { ...page, items: patchById(page.items, id, patch) ?? page.items } : page))
  mutateAll('mail', (m, args) => (args.account === account && args.messageId === id ? { ...m, ...patch } : m))
}

function dropMail(account: string, id: string) {
  mutateAll('mailList', (page, args) => (args.account === account ? { ...page, items: removeById(page.items, id) ?? page.items } : page))
}

export async function setMailRead(account: string, mail: Pick<MailSummary, 'id' | 'isRead'>, isRead: boolean): Promise<void> {
  patchMail(account, mail.id, { isRead })
  try {
    await phone('setMailRead', { account, messageId: mail.id, isRead })
  } catch (e) {
    patchMail(account, mail.id, { isRead: mail.isRead })
    report(e)
  }
}

export async function setMailFlag(account: string, mail: Pick<MailSummary, 'id' | 'flagged'>, flagged: boolean): Promise<void> {
  void Haptics.selectionAsync()
  patchMail(account, mail.id, { flagged })
  try {
    await phone('setMailFlag', { account, messageId: mail.id, flagged })
  } catch (e) {
    patchMail(account, mail.id, { flagged: mail.flagged })
    report(e)
  }
}

export async function archiveMail(account: string, id: string): Promise<boolean> {
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
  dropMail(account, id)
  try {
    await phone('archiveMail', { account, messageId: id })
    return true
  } catch (e) {
    report(e)
    reloadMatching('mailList', (a) => a.account === account)
    return false
  }
}

export async function deleteMail(account: string, id: string): Promise<boolean> {
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
  dropMail(account, id)
  try {
    await phone('deleteMail', { account, messageId: id })
    return true
  } catch (e) {
    report(e)
    reloadMatching('mailList', (a) => a.account === account)
    return false
  }
}

export { report as reportError }
