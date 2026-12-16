// Die Konten des Plenum-Kontos, wie die App sie zeigt: aus dem Abgleich (sync:state, auch ohne Gerät da),
// ergänzt um das, was erreichbare Geräte melden. Reine Funktionen, getestet in test/mobile-accounts.test.ts.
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
  // Ein erreichbares Gerät hat das Konto angemeldet
  reachable: boolean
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

export function buildAccounts(synced: SyncedRow[] | undefined, devices: Device[] | null | undefined, reported: PhoneAccount[] | undefined, now: number): Account[] {
  const live = new Set(reachableDevices(devices, now).flatMap((d) => d.accounts))
  const byKey = new Map((reported ?? []).map((a) => [a.key, a]))
  const rows: Omit<Account, 'color'>[] = []
  const seen = new Set<string>()
  for (const s of synced ?? []) {
    if (s.deleted || seen.has(s.key)) continue
    seen.add(s.key)
    const info = byKey.get(s.key)
    const d = s.data
    rows.push(
      d.kind === 'icloud'
        ? { key: s.key, kind: 'icloud', label: d.address ?? d.appleId, displayName: d.displayName, reachable: live.has(s.key), info, chats: false, mail: info?.mail ?? true }
        : { key: s.key, kind: 'microsoft', label: d.upn, displayName: d.displayName, tenantName: d.tenantName, parentKey: d.parentKey, reachable: live.has(s.key), info, chats: info?.chats ?? true, mail: info?.mail ?? !d.parentKey }
    )
  }
  // Ein Gerät kennt ein Konto, das (noch) nicht abgeglichen ist
  for (const info of reported ?? []) {
    if (seen.has(info.key)) continue
    seen.add(info.key)
    rows.push({ key: info.key, kind: info.kind, label: info.label, displayName: info.displayName, tenantName: info.tenantName, parentKey: info.parentKey, reachable: live.has(info.key), info, chats: info.chats, mail: info.mail })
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
