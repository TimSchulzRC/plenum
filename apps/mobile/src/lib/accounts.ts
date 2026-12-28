// Konten und Geräte für alle Bildschirme. Die Konten kommen aus dem Abgleich und stehen damit auch da, wenn
// gerade kein Gerät antwortet.
import { useQuery } from 'convex/react'
import { useEffect, useMemo, useState } from 'react'
import { api } from '@convex/_generated/api'
import { buildAccounts, reachableDevices, type Account, type Device } from '../logic/accounts'
import { getLocal, setLocal, useLocal } from './storage'
import { usePhone } from './use-phone'

const NO_ARGS = {} as Record<string, never>

// Uhr für „erreichbar“: Die App rechnet mit ihrer eigenen Zeit, wie der Server
export function useNow(every = 30_000): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every)
    return () => clearInterval(timer)
  }, [every])
  return now
}

export function useDevices(): { devices: Device[] | undefined; reachable: Device[]; now: number } {
  const devices = useQuery(api.phone.devices) ?? undefined
  const now = useNow()
  return { devices: devices ?? undefined, reachable: reachableDevices(devices, now), now }
}

export interface Accounts {
  accounts: Account[]
  // Noch keine Antwort vom Server
  loading: boolean
  reachable: Device[]
  devices: Device[] | undefined
  byKey: (key: string) => Account | undefined
}

export function useAccounts(): Accounts {
  const state = useQuery(api.sync.state)
  const { devices, reachable, now } = useDevices()
  const reported = usePhone('accounts', reachable.length ? NO_ARGS : null)
  // Liste auch ohne Verbindung: der letzte Stand vom Server
  const synced = state?.accounts ?? getLocal<NonNullable<typeof state>['accounts'] | undefined>('syncedAccounts', undefined)
  useEffect(() => {
    if (state?.accounts) setLocal('syncedAccounts', state.accounts)
  }, [state?.accounts])
  const accounts = useMemo(() => buildAccounts(synced, devices, reported.data ?? undefined, now), [synced, devices, reported.data, now])
  return {
    accounts,
    loading: state === undefined && !synced,
    reachable,
    devices,
    byKey: (key) => accounts.find((a) => a.key === key)
  }
}

// Kontofilter der Listen (Chats, Mail): null zeigt alle Konten
export function useAccountFilter(scope: 'chats' | 'mail'): [string | null, (key: string | null) => void] {
  return useLocal<string | null>(`filter.${scope}`, null)
}
