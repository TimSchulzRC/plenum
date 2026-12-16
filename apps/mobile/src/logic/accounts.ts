// Die Konten, wie die App sie zeigt: aus dem Abgleich des Plenum-Kontos (sync:state, auch ohne Gerät da),
// ergänzt um das, was erreichbare Geräte melden, und um die Konten, die auf diesem iPhone direkt bei Microsoft
// angemeldet sind. Ein direktes Konto beantwortet die App selbst, auch wenn ein Gerät es ebenfalls kennt.
// Reine Funktionen, getestet in test/mobile-accounts.test.ts.
import type { PhoneAccount } from '@shared/phone/api'
import type { SyncedAccountData } from '@shared/sync/accounts'
import { ACCOUNT_COLORS } from './calendar'

// Wie REACHABLE_MS in convex/mcpRelayLib.ts: so lange gilt ein Lebenszeichen
export const REACHABLE_MS = 150_000

export interface Device {
  deviceId: string
  name: string
  platform: string
  headless: boolean
  answers: boolean
  seenAt: number
  api: number
  accounts: string[]
}

export interface Account {
  key: string
  kind: 'microsoft' | 'icloud'
  // Adresse bzw. Apple-ID
  label: string
  displayName?: string
  tenantName?: string
  parentKey?: string
  // Ein erreichbares Gerät hat das Konto angemeldet, oder es ist direkt angemeldet und bereit
  reachable: boolean
  // Auf diesem iPhone direkt bei Microsoft angemeldet
  direct: boolean
  // Stand vom Gerät, fehlt ohne Antwort
  info?: PhoneAccount
  chats: boolean
  mail: boolean
  color: string
}

export function deviceReachable(d: Device, now: number): boolean {
  return d.answers && d.seenAt > 0 && now - d.seenAt < REACHABLE_MS
}

export function reachableDevices(devices: Device[] | null | undefined, now: number): Device[] {
  return (devices ?? []).filter((d) => deviceReachable(d, now))
}

interface SyncedRow {
  key: string
  data: SyncedAccountData
  deleted: boolean
}

export function buildAccounts(
  synced: SyncedRow[] | undefined,
  devices: Device[] | null | undefined,
  reported: PhoneAccount[] | undefined,
  now: number,
  direct: PhoneAccount[] = []
): Account[] {
  const live = new Set(reachableDevices(devices, now).flatMap((d) => d.accounts))
  const byKey = new Map((reported ?? []).map((a) => [a.key, a]))
  const here = new Map(direct.map((a) => [a.key, a]))
  const state = (key: string) => {
    const d = here.get(key)
    return d ? { info: d, reachable: d.status === 'ready', direct: true } : { info: byKey.get(key), reachable: live.has(key), direct: false }
  }
  const rows: Omit<Account, 'color'>[] = []
  const seen = new Set<string>()
  for (const s of synced ?? []) {
    if (s.deleted || seen.has(s.key)) continue
    seen.add(s.key)
    const { info, reachable, direct: isDirect } = state(s.key)
    const d = s.data
    rows.push(
      d.kind === 'icloud'
        ? { key: s.key, kind: 'icloud', label: d.address ?? d.appleId, displayName: d.displayName, reachable, direct: isDirect, info, chats: false, mail: info?.mail ?? true }
        : { key: s.key, kind: 'microsoft', label: d.upn, displayName: d.displayName, tenantName: d.tenantName, parentKey: d.parentKey, reachable, direct: isDirect, info, chats: info?.chats ?? true, mail: info?.mail ?? !d.parentKey }
    )
  }
  // Ein Gerät oder dieses iPhone kennt ein Konto, das (noch) nicht abgeglichen ist
  for (const listed of [...direct, ...(reported ?? [])]) {
    if (seen.has(listed.key)) continue
    seen.add(listed.key)
    const { info, reachable, direct: isDirect } = state(listed.key)
    const a = info ?? listed
    rows.push({ key: a.key, kind: a.kind, label: a.label, displayName: a.displayName, tenantName: a.tenantName, parentKey: a.parentKey, reachable, direct: isDirect, info, chats: a.chats, mail: a.mail })
  }
  // Farben wie in der Electron-App: erst die Hauptkonten, dann die Gastmandanten
  const order = [...rows.filter((a) => !a.parentKey), ...rows.filter((a) => a.parentKey)]
  return order.map((a, i) => ({ ...a, color: ACCOUNT_COLORS[i % ACCOUNT_COLORS.length] }))
}

// Kurzer Name eines Kontos für Menüs und Zeilen: Mandant oder Domain vorn, damit zwei Konten derselben
// Person unterscheidbar sind
export function accountName(a: Pick<Account, 'kind' | 'label' | 'tenantName' | 'parentKey'>): string {
  if (a.kind === 'icloud') return 'iCloud'
  if (a.tenantName) return a.tenantName
  return a.label.split('@')[1] ?? a.label
}
