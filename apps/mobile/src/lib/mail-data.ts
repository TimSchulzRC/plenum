// Mails für die Liste: alle Posteingänge zusammen oder ein Ordner eines Kontos, mit weiteren Seiten.
import { useEffect, useMemo, useState } from 'react'
import type { PhoneArgs } from '@shared/phone/api'
import type { MailFolder, MailSummary } from '@shared/types'
import type { Account } from '../logic/accounts'
import { mergeMail, type AccountItem } from '../logic/merge'
import { useAccounts } from './accounts'
import { useLocal } from './storage'
import { peek, usePhoneList, type ListItem } from './use-phone'

// null: alle Posteingänge
export interface Mailbox {
  account: string
  folderId: string
  name: string
}

export function useMailbox(): [Mailbox | null, (m: Mailbox | null) => void] {
  return useLocal<Mailbox | null>('mailbox', null)
}

export function useMailAccounts(): { accounts: Account[]; reachable: boolean; live: (key: string) => boolean } {
  const { accounts, reachable } = useAccounts()
  const mail = useMemo(() => accounts.filter((a) => a.mail), [accounts])
  return { accounts: mail, reachable: reachable.length > 0, live: (key) => !!accounts.find((a) => a.key === key)?.reachable }
}

export function useMailFolders(accounts: Account[], live: (key: string) => boolean): ListItem<MailFolder[]>[] {
  const keys = accounts.map((a) => a.key).join()
  const list = useMemo(() => accounts.map((a) => ({ account: a.key, args: { account: a.key } })), [keys])
  return usePhoneList('mailFolders', list, { live }).items
}

export interface MailData {
  accounts: Account[]
  folders: ListItem<MailFolder[]>[]
  reachable: boolean
  items: AccountItem<MailSummary>[]
  at: number | undefined
  loading: boolean
  errors: { account: string; error: ListItem<unknown>['error'] }[]
  refresh: () => Promise<void>
  more: () => Promise<void>
  hasMore: boolean
  loadingMore: boolean
}

export function useMailData(box: Mailbox | null): MailData {
  const { accounts, reachable, live } = useMailAccounts()
  const folders = useMailFolders(accounts, live)
  const sources = useMemo(() => {
    if (box) return accounts.some((a) => a.key === box.account) ? [{ account: box.account, folderId: box.folderId }] : []
    return folders.flatMap((f) => {
      const inbox = f.data?.find((x) => x.kind === 'inbox')
      return inbox ? [{ account: f.account, folderId: inbox.id }] : []
    })
  }, [box?.account, box?.folderId, accounts, folders])
  // Weitere Seiten liegen wie die erste im Zwischenspeicher, so ändern Gelesen und Archivieren auch sie.
  // Die Kette folgt den next-Adressen, depth sagt, wie viele Seiten je Quelle gewünscht sind.
  const [depth, setDepth] = useState<Record<string, number>>({})
  const sourceKey = JSON.stringify(sources)
  useEffect(() => setDepth({}), [sourceKey])
  const chain: { account: string; args: PhoneArgs<'mailList'> }[] = []
  for (const s of sources) {
    let args: PhoneArgs<'mailList'> = { account: s.account, folderId: s.folderId }
    chain.push({ account: s.account, args })
    for (let i = 1; i < (depth[s.account] ?? 1); i++) {
      const next = peek('mailList', args)?.next
      if (!next) break
      args = { account: s.account, folderId: s.folderId, next }
      chain.push({ account: s.account, args })
    }
  }
  const chainKey = JSON.stringify(chain)
  const list = useMemo(() => chain, [chainKey])
  const first = usePhoneList('mailList', list, { live })
  const lastOf = (account: string) => [...first.items].reverse().find((i) => i.account === account)
  const hasMore = sources.some((s) => !!lastOf(s.account)?.data?.next)
  const loadingMore = first.items.some((i, n) => i.loading && list[n]?.args.next)

  const more = async () => {
    if (loadingMore) return
    setDepth((prev) => {
      const out = { ...prev }
      for (const s of sources) if (lastOf(s.account)?.data?.next && live(s.account)) out[s.account] = (prev[s.account] ?? 1) + 1
      return out
    })
  }

  const items = useMemo(() => {
    const merged = mergeMail(first.items.map((i) => ({ account: i.account, items: i.data?.items })))
    // Dieselbe Mail kann auf zwei Seiten stehen, wenn inzwischen neue kamen
    const seen = new Set<string>()
    return merged.filter((m) => {
      const k = `${m.account}|${m.item.id}`
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
  }, [first.items])
  const known = first.items.filter((_, n) => !list[n]?.args.next).map((i) => i.at).filter((x): x is number => !!x)
  const folderErrors = folders.filter((f) => f.error && !f.data).map((f) => ({ account: f.account, error: f.error }))
  return {
    accounts,
    folders,
    reachable,
    items,
    at: known.length ? Math.min(...known) : undefined,
    loading: first.loading || folders.some((f) => !f.data && !f.error),
    errors: [...first.items.filter((i) => i.error).map((i) => ({ account: i.account, error: i.error })), ...folderErrors],
    refresh: async () => {
      setDepth({})
      await first.refresh()
    },
    more,
    hasMore,
    loadingMore
  }
}
