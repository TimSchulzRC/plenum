// Termine aller Konten für einen Zeitraum, zusammengeführt, mit Farben und den Erinnerungen dazu.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { CalendarInfo } from '@shared/types'
import type { Account } from '../logic/accounts'
import { eventColor, mergeEvents, windowAround, type AccountEvent } from '../logic/calendar'
import { startOfDay } from '../logic/format'
import { useAccounts } from './accounts'
import { syncReminders } from './reminders'
import { useLocal } from './storage'
import { usePhoneList, type ListItem } from './use-phone'

// Je Konto die Kalender, die die Liste zeigt. Fehlt ein Konto: bei Microsoft der Hauptkalender, bei iCloud alle.
export function useCalendarSelection(): [Record<string, string[]>, (v: Record<string, string[]>) => void] {
  return useLocal<Record<string, string[]>>('calendarSelection', {})
}

export function useCalendars(accounts: Account[], live: (key: string) => boolean): ListItem<CalendarInfo[]>[] {
  const list = useMemo(() => accounts.map((a) => ({ account: a.key, args: { account: a.key } })), [accounts.map((a) => a.key).join()])
  return usePhoneList('calendars', list, { live }).items
}

export interface CalendarData {
  accounts: Account[]
  reachable: boolean
  events: AccountEvent[]
  colorOf: (e: AccountEvent) => string
  start: number
  end: number
  at: number | undefined
  loading: boolean
  errors: { account: string; error: ListItem<unknown>['error'] }[]
  refresh: () => Promise<void>
}

const REMINDER_DAYS = 28

export function useCalendarData(anchor: number): CalendarData {
  const { accounts, reachable } = useAccounts()
  const [selection] = useCalendarSelection()
  const liveKeys = new Set(reachable.flatMap((d) => d.accounts))
  const live = (key: string) => liveKeys.has(key)
  const { start, end } = windowAround(anchor)
  const calendars = useCalendars(accounts, live)
  const list = useMemo(
    () =>
      accounts.map((a) => {
        const ids = selection[a.key]
        return { account: a.key, args: { account: a.key, start, end, ...(ids?.length ? { calendarIds: ids } : {}) } }
      }),
    [accounts.map((a) => a.key).join(), start, end, JSON.stringify(selection)]
  )
  const { items, loading, refresh } = usePhoneList('calendar', list, { live })
  const events = useMemo(
    () =>
      mergeEvents(
        items.map((i) => {
          const ids = selection[i.account]
          const all = i.data ?? []
          return { account: i.account, events: ids?.length ? all.filter((e) => ids.includes(e.calendarId ?? 'default')) : all }
        })
      ),
    [items, selection]
  )
  // Erinnerungen nur aus einem Zeitraum, der die nächsten Wochen ganz enthält: Der Plan ersetzt alle
  // geplanten, ein Blick auf einen anderen Monat würde sonst die der nächsten Wochen löschen. Auch nach
  // Mitternacht mit dem Tag von gestern.
  const now = Date.now()
  const aroundToday = start <= now && end >= now + REMINDER_DAYS * 86_400_000
  useEffect(() => {
    // Konten ohne Daten (lädt noch, offline) behalten ihre geplanten Erinnerungen
    const covered = items.filter((i) => i.data).map((i) => i.account)
    if (aroundToday && covered.length) void syncReminders(events, covered, accounts.map((a) => a.key))
  }, [events, aroundToday])
  const colors = new Map(accounts.map((a) => [a.key, a.color]))
  const cals = new Map(calendars.map((c) => [c.account, c.data ?? undefined]))
  const known = items.map((i) => i.at).filter((x): x is number => !!x)
  return {
    accounts,
    reachable: reachable.length > 0,
    events,
    colorOf: (e) => eventColor(e.event, cals.get(e.account), colors.get(e.account) ?? '#8e8e93'),
    start,
    end,
    at: known.length ? Math.min(...known) : undefined,
    loading,
    errors: items.filter((i) => i.error).map((i) => ({ account: i.account, error: i.error })),
    refresh
  }
}

// Der Tag, um den die Liste lädt (Heute oder ein gewählter). Gilt für Liste und Datumsblatt, nicht gespeichert.
let anchor = startOfDay(Date.now())
const anchorListeners = new Set<() => void>()

export function setAnchor(day: number): void {
  anchor = startOfDay(day)
  for (const l of anchorListeners) l()
}

export function useAnchor(): number {
  return useSyncExternalStore(
    (cb) => {
      anchorListeners.add(cb)
      return () => anchorListeners.delete(cb)
    },
    () => anchor
  )
}
