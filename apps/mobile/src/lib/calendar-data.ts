// Termine aller Konten für einen Zeitraum, zusammengeführt, mit Farben und den Erinnerungen dazu.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { CalendarEvent, CalendarInfo } from '@shared/types'
import type { Account } from '../logic/accounts'
import { FRESH_MS } from '../logic/cache-keys'
import { eventColor, mergeEvents, type AccountEvent } from '../logic/calendar'
import { blockRange, blocksFor, type Range } from '../logic/calendar-views'
import { addDays, startOfDay } from '../logic/format'
import { useAccounts } from './accounts'
import { syncReminders } from './reminders'
import { useLocal } from './storage'
import { load, usePhoneList, type ListItem } from './use-phone'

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
  at: number | undefined
  loading: boolean
  errors: { account: string; error: ListItem<unknown>['error'] }[]
  refresh: () => Promise<void>
}

const REMINDER_DAYS = 28

// Heute und die nächsten vier Wochen. Auch nach Mitternacht mit dem Tag von gestern ganz enthalten.
export function reminderRange(now = Date.now()): Range {
  const today = startOfDay(now)
  return { start: addDays(today, -1), end: addDays(today, REMINDER_DAYS + 1) }
}

// Blöcke eines Kontos, die zu verschiedenen Zeiten geladen wurden (mehr als die Frische des Kalenders auseinander)
function uneven(items: (ListItem<unknown> | undefined)[]): boolean {
  const at = items.map((i) => i?.at).filter((x): x is number => !!x)
  return at.length > 1 && Math.max(...at) - Math.min(...at) > FRESH_MS.calendar
}

// Termine aller Konten für einen Zeitraum. Geladen wird in festen Blöcken (blocksFor), damit Blättern und
// Wechseln der Ansicht die Blöcke im Zwischenspeicher wiederfinden.
export function useCalendarData(range: Range): CalendarData {
  const { accounts } = useAccounts()
  const [selection] = useCalendarSelection()
  const live = (key: string) => !!accounts.find((a) => a.key === key)?.reachable
  // Dazu immer die nächsten vier Wochen: Aus ihnen kommen die Erinnerungen, auch wenn ein anderer Monat offen ist
  const soon = blocksFor(reminderRange())
  const blocks = [...new Set([...blocksFor(range), ...soon])].sort((a, b) => a - b)
  const calendars = useCalendars(accounts, live)
  const list = useMemo(
    () =>
      accounts.flatMap((a) => {
        const ids = selection[a.key]
        return blocks.map((b) => ({ account: a.key, args: { account: a.key, ...blockRange(b), ...(ids?.length ? { calendarIds: ids } : {}) } }))
      }),
    [accounts.map((a) => a.key).join(), blocks.join(), JSON.stringify(selection)]
  )
  const { items, loading, refresh } = usePhoneList('calendar', list, { live })
  const events = useMemo(() => {
    // Ein Termin über eine Blockgrenze kommt aus beiden Blöcken: je Konto nur einmal
    const byAccount = new Map<string, Map<string, CalendarEvent>>()
    for (const i of items) {
      const ids = selection[i.account]
      let seen = byAccount.get(i.account)
      if (!seen) byAccount.set(i.account, (seen = new Map()))
      for (const e of i.data ?? []) {
        if (ids?.length && !ids.includes(e.calendarId ?? 'default')) continue
        seen.set(`${e.id}|${e.start}`, e)
      }
    }
    return mergeEvents([...byAccount].map(([account, all]) => ({ account, events: [...all.values()] })))
  }, [items, selection])
  // Erinnerungen erst, wenn die nächsten Wochen eines Kontos ganz geladen sind: Der Plan ersetzt alle geplanten.
  // Konten, bei denen ein Block fehlt (lädt noch, offline), behalten ihre geplanten Erinnerungen. Termine aus
  // einem anderen offenen Monat zählen nicht, sonst hinge der Plan davon ab, was gerade zu sehen ist.
  useEffect(() => {
    // list ist Konto für Konto je alle Blöcke. Gleich alt müssen sie auch sein (siehe unten).
    const covered = accounts
      .map((a) => a.key)
      .filter((_, n) => {
        const mine = soon.map((b) => items[n * blocks.length + blocks.indexOf(b)])
        return mine.every((i) => i?.data) && !uneven(mine)
      })
    const until = reminderRange().end
    if (covered.length) void syncReminders(events.filter((e) => e.event.start < until), covered, accounts.map((a) => a.key))
  }, [events])
  // Ein verschobener Termin steht im alten Block, bis der neu lädt: doppelt, mit der Erinnerung zur alten Zeit. Lud
  // ein Block eines Kontos deutlich später als die anderen, laden die anderen nach.
  useEffect(() => {
    accounts.forEach((a, n) => {
      const mine = items.slice(n * blocks.length, (n + 1) * blocks.length)
      if (!a.reachable || !uneven(mine)) return
      const newest = Math.max(...mine.map((i) => i.at ?? 0))
      mine.forEach((i, k) => {
        // Nach einem Fehler nicht gleich wieder: Das übernimmt usePhoneList beim nächsten Öffnen
        if (!i.loading && !i.error && (i.at ?? 0) < newest - FRESH_MS.calendar) void load('calendar', list[n * blocks.length + k].args)
      })
    })
  }, [items])
  const colors = new Map(accounts.map((a) => [a.key, a.color]))
  const cals = new Map(calendars.map((c) => [c.account, c.data ?? undefined]))
  const known = items.map((i) => i.at).filter((x): x is number => !!x)
  // Ein Fehler je Konto, auch wenn mehrere Blöcke scheitern
  const errors = new Map<string, ListItem<unknown>['error']>()
  for (const i of items) if (i.error && !errors.has(i.account)) errors.set(i.account, i.error)
  return {
    accounts,
    reachable: accounts.some((a) => a.reachable),
    events,
    colorOf: (e) => eventColor(e.event, cals.get(e.account), colors.get(e.account) ?? '#8e8e93'),
    at: known.length ? Math.min(...known) : undefined,
    loading,
    errors: [...errors].map(([account, error]) => ({ account, error })),
    refresh
  }
}

// Der Tag, den der Kalender zeigt (Heute oder ein gewählter). Gilt für alle Ansichten und das Datumsblatt, nicht
// gespeichert.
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
