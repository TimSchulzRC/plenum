// Senden, Reagieren und Gelesen im Chat. Eigene Nachrichten stehen sofort in der Liste, bis das Gerät sie
// bestätigt. Sie liegen außerhalb des Zwischenspeichers, weil jede Abfrage alle paar Sekunden ihn ersetzt.
import * as Crypto from 'expo-crypto'
import * as Haptics from 'expo-haptics'
import { useSyncExternalStore } from 'react'
import type { Message } from '@shared/types'
import { toggleReaction } from '../logic/reactions'
import { patchById } from '../logic/merge'
import { reportError } from './actions'
import { phone } from './phone'
import { onSignOut } from './session'
import { mutate, mutateAll } from './use-phone'

const outbox = new Map<string, Message[]>()
const listeners = new Set<() => void>()
const EMPTY: Message[] = []

const chatKey = (account: string, conversationId: string) => `${account}|${conversationId}`

function setOutbox(key: string, fn: (list: Message[]) => Message[]) {
  const next = fn(outbox.get(key) ?? EMPTY)
  if (next.length) outbox.set(key, next)
  else outbox.delete(key)
  for (const l of listeners) l()
}

export function useOutbox(account: string, conversationId: string): Message[] {
  const key = chatKey(account, conversationId)
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => outbox.get(key) ?? EMPTY
  )
}

onSignOut(() => {
  outbox.clear()
  for (const l of listeners) l()
})

// 19 Ziffern wie die clientmessageid von Teams (src/main/engine/api.ts)
function newClientMessageId(): string {
  const bytes = Crypto.getRandomBytes(19)
  return Array.from(bytes, (b, i) => (i === 0 ? 1 + (b % 9) : b % 10)).join('')
}

export async function sendChatMessage(account: string, conversationId: string, text: string, me: { mri: string; name: string }, replyToId?: string, retry?: Message): Promise<void> {
  const key = chatKey(account, conversationId)
  const clientMessageId = retry?.clientMessageId ?? newClientMessageId()
  const draft: Message = retry
    ? { ...retry, failed: false, pending: true }
    : {
        id: `pending:${clientMessageId}`,
        conversationId,
        clientMessageId,
        type: 'Message',
        kind: 'text',
        from: me.mri,
        fromName: me.name,
        isMine: true,
        time: Date.now(),
        html: '',
        text,
        reactions: [],
        attachments: [],
        parentId: replyToId,
        pending: true
      }
  setOutbox(key, (list) => [...list.filter((m) => m.id !== draft.id), draft])
  try {
    const sent = await phone('sendMessage', { account, conversationId, text, clientMessageId, ...(replyToId ? { replyToId } : {}) })
    mutate('messages', { account, conversationId }, (prev) => (prev ? [...prev.filter((m) => m.id !== sent.id), { ...sent, clientMessageId }] : prev))
    setOutbox(key, (list) => list.filter((m) => m.id !== draft.id))
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
  } catch {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
    setOutbox(key, (list) => list.map((m) => (m.id === draft.id ? { ...m, pending: false, failed: true } : m)))
  }
}

export function discardFailed(account: string, conversationId: string, id: string): void {
  setOutbox(chatKey(account, conversationId), (list) => list.filter((m) => m.id !== id))
}

export async function react(account: string, message: Message, key: string, me: string, on: boolean): Promise<void> {
  void Haptics.selectionAsync()
  const set = (fn: (m: Message) => Message) =>
    mutateAll('messages', (list, args) => (args.account === account && args.conversationId === message.conversationId ? list.map((m) => (m.id === message.id ? fn(m) : m)) : list))
  const before = message.reactions
  set((m) => ({ ...m, reactions: toggleReaction(m.reactions, key, me, on) }))
  try {
    await phone('setReaction', { account, conversationId: message.conversationId, messageId: message.id, key, on })
  } catch (e) {
    set((m) => ({ ...m, reactions: before }))
    reportError(e)
  }
}

// Leise: Scheitert es, bleibt der Chat beim nächsten Laden ungelesen
export async function markConversationRead(account: string, conversationId: string, messageId: string): Promise<void> {
  mutateAll('chats', (data, args) =>
    args.account === account && data.chats.some((c) => c.id === conversationId && c.unread) ? { ...data, chats: patchById(data.chats, conversationId, { unread: false }) ?? data.chats } : data
  )
  await phone('markRead', { account, conversationId, messageId }).catch(() => undefined)
}
