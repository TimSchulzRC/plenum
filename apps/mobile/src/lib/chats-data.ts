// Chats aller Konten als eine Liste. Liste, Suche und Chatseite lesen denselben Zwischenspeicher.
import { useMemo } from 'react'
import type { PhoneChats } from '@shared/phone/api'
import type { Account } from '../logic/accounts'
import { mergeChats, type ChatRow } from '../logic/merge'
import { useAccounts } from './accounts'
import { usePhoneList, type ListItem } from './use-phone'

export interface ChatsData {
  accounts: Account[]
  reachable: boolean
  rows: ChatRow[]
  items: ListItem<PhoneChats>[]
  at: number | undefined
  loading: boolean
  errors: { account: string; error: ListItem<unknown>['error'] }[]
  refresh: () => Promise<void>
}

export function useChatsData(opts: { poll?: number } = {}): ChatsData {
  const { accounts } = useAccounts()
  const chatAccounts = accounts.filter((a) => a.chats)
  const keys = chatAccounts.map((a) => a.key).join()
  const list = useMemo(() => chatAccounts.map((a) => ({ account: a.key, args: { account: a.key } })), [keys])
  const live = (key: string) => !!accounts.find((a) => a.key === key)?.reachable
  const { items, loading, refresh } = usePhoneList('chats', list, { live, poll: opts.poll })
  const rows = useMemo(() => mergeChats(items.map((i) => ({ account: i.account, data: i.data }))), [items])
  const known = items.map((i) => i.at).filter((x): x is number => !!x)
  return {
    accounts: chatAccounts,
    reachable: chatAccounts.some((a) => a.reachable),
    rows,
    items,
    at: known.length ? Math.min(...known) : undefined,
    loading,
    errors: items.filter((i) => i.error).map((i) => ({ account: i.account, error: i.error })),
    refresh
  }
}
