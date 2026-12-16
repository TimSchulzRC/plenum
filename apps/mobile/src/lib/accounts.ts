// Konten und Geräte für alle Bildschirme. Die Konten kommen aus dem Abgleich und stehen damit auch da, wenn
// gerade kein Gerät antwortet, dazu die direkt auf diesem iPhone angemeldeten.
import { useEffect, useMemo, useState } from 'react'
import { api } from '@convex/_generated/api'
import { useDirectAccounts } from '../direct/store'
import { buildAccounts, reachableDevices, type Account, type Device } from '../logic/accounts'
import { usePlenumQuery } from './convex'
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
  const devices = usePlenumQuery(api.phone.devices, {}) ?? undefined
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
  const state = usePlenumQuery(api.sync.state, {})
  const { devices, reachable, now } = useDevices()
  const reported = usePhone('accounts', reachable.length ? NO_ARGS : null)
  const direct = useDirectAccounts()
  // Liste auch ohne Verbindung: der letzte Stand vom Server
  const synced = state?.accounts ?? getLocal<NonNullable<typeof state>['accounts'] | undefined>('syncedAccounts', undefined)
  useEffect(() => {
    if (state?.accounts) setLocal('syncedAccounts', state.accounts)
  }, [state?.accounts])
  const accounts = useMemo(() => buildAccounts(synced, devices, reported.data ?? undefined, now, direct), [synced, devices, reported.data, now, direct])
  return {
    accounts,
    loading: state === undefined && !synced && !direct.length,
    reachable,
    devices,
    byKey: (key) => accounts.find((a) => a.key === key)
  }
}

// Kontofilter der Listen (Chats, Mail): null zeigt alle Konten
export function useAccountFilter(scope: 'chats' | 'mail'): [string | null, (key: string | null) => void] {
  return useLocal<string | null>(`filter.${scope}`, null)
}
