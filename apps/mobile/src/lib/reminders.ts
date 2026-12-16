// Erinnerungen an Termine als lokale Mitteilungen. Plant nach jedem neuen Stand des Kalenders neu: Neue
// Termine kommen dazu, verschobene und abgesagte fallen weg. Funktioniert ohne Push und ohne Netz.
import * as Notifications from 'expo-notifications'
import { t } from '@shared/i18n'
import { isDirect, onDirectRemoved } from '../direct/store'
import { MAX_REMINDERS, reminderPlan, type AccountEvent } from '../logic/calendar'
import { clock } from '../logic/format'
import { eventPath } from '../logic/routes'
import { onSignOut } from './session'
import { getLocal, setLocal, useLocal } from './storage'

// Minuten vorher, null: aus
export const LEAD_OPTIONS: (number | null)[] = [null, 0, 5, 10, 15, 30, 60]
const DEFAULT_LEAD = 15

export function useReminderLead(): [number | null, (v: number | null) => void] {
  return useLocal<number | null>('reminderLead', DEFAULT_LEAD)
}

let running: Promise<void> = Promise.resolve()

// covered: Konten, deren Termine in events vollständig sind. Erinnerungen anderer Konten bleiben stehen,
// außer das Konto ist nicht mehr unter known (entfernt).
export function syncReminders(events: AccountEvent[], covered?: string[], known?: string[]): Promise<void> {
  running = running.then(() => sync(events, covered, known)).catch(() => undefined)
  return running
}

async function sync(events: AccountEvent[], covered?: string[], known?: string[]): Promise<void> {
  const perm = await Notifications.getPermissionsAsync()
  if (!perm.granted) return
  const lead = getLocal<number | null>('reminderLead', DEFAULT_LEAD)
  const plan = reminderPlan(events, lead)
  const wanted = new Map(plan.map((r) => [r.id, r]))
  const scheduled = await Notifications.getAllScheduledNotificationsAsync()
  const have = new Set<string>()
  for (const n of scheduled) {
    const id = n.identifier
    if (!id.startsWith('reminder:')) continue
    const account = (n.content.data as { account?: unknown } | undefined)?.account
    const keep = wanted.has(id) || (covered && typeof account === 'string' && !covered.includes(account) && (!known || known.includes(account)))
    if (keep) have.add(id)
    else await Notifications.cancelScheduledNotificationAsync(id)
  }
  // iOS hält höchstens 64 geplante Mitteilungen: Behaltene zählen mit
  let room = MAX_REMINDERS - have.size
  for (const r of plan) {
    if (have.has(r.id)) continue
    if (room-- <= 0) break
    const when = lead === 0 ? t('Jetzt') : t('In {n} Min.', { n: lead ?? 0 })
    await Notifications.scheduleNotificationAsync({
      identifier: r.id,
      content: {
        title: r.title || t('Termin'),
        body: [`${when} · ${clock(r.start)} – ${clock(r.end)}`, r.location].filter(Boolean).join('\n'),
        sound: 'default',
        interruptionLevel: 'timeSensitive',
        data: { path: eventPath(r.account, r.eventId), account: r.account }
      },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(r.at) }
    })
  }
  setLocal('remindersAt', Date.now())
}

// Beim Ändern der Vorlaufzeit: alle neu planen
export async function resetReminders(events: AccountEvent[]): Promise<void> {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync()
  for (const n of scheduled) if (n.identifier.startsWith('reminder:')) await Notifications.cancelScheduledNotificationAsync(n.identifier)
  await syncReminders(events)
}

// Ohne drop alle, sonst die Erinnerungen der Konten, auf die drop passt
export async function cancelReminders(drop?: (account: string | undefined) => boolean): Promise<void> {
  if (!drop) {
    await Notifications.cancelAllScheduledNotificationsAsync().catch(() => undefined)
    return
  }
  const scheduled = await Notifications.getAllScheduledNotificationsAsync().catch(() => [])
  for (const n of scheduled) {
    const account = (n.content.data as { account?: unknown } | undefined)?.account
    if (drop(typeof account === 'string' ? account : undefined)) await Notifications.cancelScheduledNotificationAsync(n.identifier).catch(() => undefined)
  }
}

// Abmelden vom Plenum-Konto: Erinnerungen der direkt angemeldeten Konten bleiben
onSignOut(() => cancelReminders((account) => !isDirect(account)))
onDirectRemoved((key) => void cancelReminders((account) => account === key))
