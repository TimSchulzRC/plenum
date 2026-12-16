// Mitteilungen: APNs-Token beim Server melden (push:register), Einstellungen lesen und schreiben
// (push:prefs, push:setPrefs) und ein Tipp auf eine Mitteilung öffnet ihr Ziel in der App.
import * as Application from 'expo-application'
import * as Device from 'expo-device'
import * as Notifications from 'expo-notifications'
import { router } from 'expo-router'
import { useEffect } from 'react'
import { api } from '@convex/_generated/api'
import { getLocale } from '@shared/i18n'
import { DEFAULT_PREFS, normalizePrefs, type NotificationPrefs } from '@shared/phone/push'
import { pushTarget } from '../logic/routes'
import { convexClient, usePlenumQuery, usePlenumReady } from './convex'
import { getSession, onSignOut, pushBuilt } from './session'
import { getLocal, installId, setLocal, useLocal } from './storage'

// Im Vordergrund: Banner und Ton wie im Hintergrund, Erinnerungen an Termine ebenso
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: true })
})

export type PushStatus = 'unknown' | 'off' | 'denied' | 'unavailable' | 'on'

function toHex(token: unknown): string | null {
  if (typeof token === 'string') return /^[0-9a-f]+$/i.test(token) ? token.toLowerCase() : null
  return null
}

// Sandbox oder Produktion hängt am Profil, mit dem die App signiert ist, nicht an Debug oder Release
async function apnsEnvironment(): Promise<'sandbox' | 'production'> {
  try {
    const env = await Application.getIosPushNotificationServiceEnvironmentAsync()
    if (env === 'development') return 'sandbox'
    if (env === 'production') return 'production'
  } catch {
    // Simulator ohne Profil
  }
  return __DEV__ ? 'sandbox' : 'production'
}

// Laufende Anmeldungen beim Server: Das Abmelden wartet auf alle und lässt keine neuen zu (unregisterPush)
const registering = new Set<Promise<PushStatus>>()
let closing = false
// Steigt beim Abmelden: Eine Anmeldung von davor (etwa noch beim Erlaubnis-Dialog) meldet nichts mehr an
let epoch = 0

// Erlaubnis erfragen (nur auf Wunsch) und das Token melden. Ohne Erlaubnis oder ohne APNs-Entitlement
// (Personal Team) gibt es nur lokale Erinnerungen.
export function registerPush(ask: boolean): Promise<PushStatus> {
  if (closing) return Promise.resolve('unknown')
  const p = register(ask).finally(() => registering.delete(p))
  registering.add(p)
  return p
}

async function register(ask: boolean): Promise<PushStatus> {
  const mine = epoch
  let perm = await Notifications.getPermissionsAsync()
  if (!perm.granted && ask && perm.canAskAgain) perm = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowBadge: true, allowSound: true } })
  if (!perm.granted) return perm.canAskAgain ? 'off' : 'denied'
  if (!pushBuilt || !Device.isDevice) return 'unavailable'
  // Ohne Plenum-Konto geht das Token nirgends hin, die Erlaubnis reicht für Erinnerungen an Termine
  if (getSession().status !== 'signed-in') return 'unknown'
  const client = convexClient()
  if (!client) return 'unknown'
  if (mine !== epoch) return 'unknown'
  try {
    const { data } = await Notifications.getDevicePushTokenAsync()
    const token = toHex(data)
    if (!token) return 'unavailable'
    const environment = await apnsEnvironment()
    if (mine !== epoch) return 'unknown'
    await client.mutation(api.push.register, {
      installId: installId(),
      token,
      environment,
      bundleId: Application.applicationId ?? '',
      locale: getLocale(),
      name: Device.deviceName ?? 'iPhone'
    })
    if (mine !== epoch) return 'unknown'
    setLocal('pushToken', token)
    return 'on'
  } catch {
    return 'unavailable'
  }
}

// Ohne Verbindung wartet eine Mutation, bis sie wieder steht. Das Abmelden soll nicht hängen.
const UNREGISTER_MS = 5_000

export async function unregisterPush(): Promise<void> {
  closing = true
  epoch++
  try {
    const timeout = () => new Promise<false>((r) => setTimeout(() => r(false), UNREGISTER_MS))
    // Erst laufende Anmeldungen abwarten: Sie könnten das Token sonst nach dem Abmelden beim Server eintragen
    const inFlight = [...registering]
    const settled = inFlight.length ? await Promise.race([Promise.allSettled(inFlight).then(() => true), timeout()]) : true
    // Ohne gespeichertes Token nur, wenn auch keine Anmeldung lief, die den Server schon erreicht haben könnte
    if (settled && !inFlight.length && !getLocal<string | null>('pushToken', null)) return
    const done = convexClient()?.mutation(api.push.unregister, { installId: installId() })
    const ok = (await Promise.race([done ? done.then(() => true, () => false) : Promise.resolve(false), timeout()])) && settled
    // Erreicht das den Server nicht, macht iOS das Token ungültig: APNs meldet es dem Server dann als
    // abgemeldet, und er löscht es, statt weiter Mitteilungen eines abgemeldeten Kontos zu schicken
    if (!ok) await Notifications.unregisterForNotificationsAsync().catch(() => undefined)
    setLocal('pushToken', undefined)
  } finally {
    closing = false
  }
}

onSignOut(() => unregisterPush())

// Einstellungen: mit Plenum-Konto die vom Server (er prüft sie vor jedem Push), bis sie da sind die zuletzt
// gesehenen. Ohne Plenum-Konto nur auf diesem iPhone (stumme Chats und Personen in den Listen).
export function usePrefs(): { prefs: NotificationPrefs; save: (next: NotificationPrefs) => void } {
  const ready = usePlenumReady()
  const remote = usePlenumQuery(api.push.prefs, {})
  const [local] = useLocal<NotificationPrefs>('prefs', DEFAULT_PREFS)
  useEffect(() => {
    if (remote) setLocal('prefs', remote)
  }, [remote])
  const save = (prefs: NotificationPrefs) => {
    setLocal('prefs', prefs)
    const client = convexClient()
    if (!ready || !client) return
    void client.mutation(api.push.setPrefs, { prefs }, { optimisticUpdate: (store) => store.setQuery(api.push.prefs, {}, prefs) }).catch(() => undefined)
  }
  return { prefs: normalizePrefs(remote ?? local), save }
}

// Tipp auf eine Mitteilung (auch die, mit der die App gestartet wurde, und Erinnerungen an Termine, sobald die
// App offen ist) und mit Plenum-Konto neue Tokens von iOS
export function usePushRouting(open: boolean, plenum: boolean): void {
  const last = Notifications.useLastNotificationResponse()
  useEffect(() => {
    if (!open || !last) return
    const id = last.notification.request.identifier
    if (getLocal<string | null>('lastResponse', null) === id) return
    setLocal('lastResponse', id)
    const data = last.notification.request.content.data as Record<string, unknown> | undefined
    // Erinnerung an einen Termin: data.path, Push vom Server: data.plenum
    const path = typeof data?.path === 'string' ? data.path : pushTarget(data)
    if (path) setTimeout(() => router.push(path as never), 0)
  }, [open, last])

  useEffect(() => {
    if (!plenum) return
    void registerPush(false)
    const sub = Notifications.addPushTokenListener(() => void registerPush(false))
    return () => sub.remove()
  }, [plenum])
}

export async function setBadge(n: number): Promise<void> {
  await Notifications.setBadgeCountAsync(Math.max(0, n)).catch(() => undefined)
}
