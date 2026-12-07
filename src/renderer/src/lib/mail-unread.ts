import { useEffect } from 'react'
import type { AccountInfo } from '@shared/types'
import { create } from 'zustand'
import { api } from '../api'
import { useStore } from '../store'
import { warmMail } from './mail-lists'

// Ungelesene Mails im Posteingang je Konto, für die Zahl an „E-Mail“ in der Seitenleiste.
export const useMailUnread = create<{ counts: Record<string, number> }>(() => ({ counts: {} }))

// Verbundene Konten mit Postfach (Microsoft ohne Gastmandanten, iCloud)
export function readyMailAccounts(s: { accounts: AccountInfo[]; icloudAccounts: AccountInfo[] } = useStore.getState()): string[] {
  return [...s.accounts.filter((a) => !a.parentId), ...s.icloudAccounts].filter((a) => a.status === 'ready').map((a) => a.id)
}

export function setMailUnread(accountId: string, n: number): void {
  useMailUnread.setState((s) => (s.counts[accountId] === n ? s : { counts: { ...s.counts, [accountId]: n } }))
}

// Alle zwei Minuten nachsehen, und sobald ein Konto verbunden ist. Gastmandanten haben kein Postfach.
export function useMailUnreadPolling(): void {
  const key = useStore((s) => readyMailAccounts(s).join(','))
  useEffect(() => {
    const ids = key.split(',').filter(Boolean)
    const poll = () => {
      for (const id of ids) void api.getMailUnread(id).then((n) => n !== null && setMailUnread(id, n)).catch(() => {})
    }
    poll()
    // Ordner und Posteingänge schon laden, dann zeigt der Mail-Tab beim ersten Öffnen gleich etwas. Noch
    // zweimal später, falls der Mail-Token nach dem Start noch fehlt (etwa bis zur Anmeldung).
    const warm = [3000, 30_000, 75_000].map((ms) => setTimeout(() => warmMail(ids), ms))
    const t = setInterval(poll, 120_000)
    return () => {
      clearInterval(t)
      warm.forEach(clearTimeout)
    }
  }, [key])
}
