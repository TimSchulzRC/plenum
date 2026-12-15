// Abgleich der verbundenen Konten mit dem Plenum-Konto (Server: convex/sync.ts).
//
// Jedes Konto hat einen Schlüssel, der auf allen Geräten gleich ist (accountKey), die lokalen IDs
// unterscheiden sich je Gerät. Auf den Server gehen nur Adresse, Mandant und Name, nie Anmeldedaten.
//
// reconcileAccounts vergleicht drei Stände: lokal, Server und `known`, den letzten Stand, auf den sich
// dieses Gerät und der Server geeinigt haben. Daran sieht es, wer etwas geändert hat:
// - lokal da, auf dem Server nicht: hochladen
// - auf dem Server da, lokal nicht: Kannte das Gerät das Konto schon, wurde es hier entfernt (Löschung
//   hochladen), sonst ist es neu (hier anlegen)
// - auf dem Server gelöscht, lokal da: Kannte das Gerät es lebend, wurde es woanders entfernt (hier
//   entfernen), sonst wurde es hier neu hinzugefügt (wieder hochladen)
// Beim ersten Abgleich ist `known` leer: Dann kommt alles zusammen, nichts wird entfernt.

export type SyncedAccountData =
  | {
      kind: 'microsoft'
      upn: string
      tenantId?: string
      homeTenantId?: string
      tenantName?: string
      displayName?: string
      mri?: string
      // Gastmandant: Schlüssel des Hauptkontos, über das er sich anmeldet
      parentKey?: string
    }
  | {
      kind: 'icloud'
      appleId: string
      displayName?: string
      address?: string
      mailUser?: string
    }

export interface ServerAccount {
  key: string
  data: SyncedAccountData
  deleted: boolean
  changedAt: number
}

export interface LocalAccount {
  localId: string
  key: string
  data: SyncedAccountData
}

// Letzter gemeinsamer Stand je Schlüssel
export type KnownAccounts = Record<string, { deleted: boolean }>

// Felder der Microsoft-Konten (AccountRecord im Hauptprozess), die der Abgleich braucht
export interface MicrosoftRecordLike {
  id: string
  upn?: string
  tenantId?: string
  homeTenantId?: string
  tenantName?: string
  displayName?: string
  mri?: string
  parentId?: string
}

export interface ICloudRecordLike {
  id: string
  appleId: string
  displayName?: string
  address?: string
  mailUser?: string
}

const lower = (s: string) => s.trim().toLowerCase()

// Hauptkonto: die Anmeldeadresse, sie gehört in Entra ID genau einem Heimatmandanten.
// Gastmandant: dieselbe Adresse plus der fremde Mandant.
export function accountKey(data: SyncedAccountData): string {
  if (data.kind === 'icloud') return `icloud:${lower(data.appleId)}`
  const base = `ms:${lower(data.upn)}`
  return data.parentKey ? `${base}:${lower(data.tenantId ?? '')}` : base
}

// Lokale Konten, die sich abgleichen lassen. Ein Microsoft-Konto braucht seine Adresse (die kennt es
// erst nach der ersten Anmeldung), ein Gastmandant dazu seinen Mandanten und ein Hauptkonto mit Adresse.
// Doppelte Gastmandanten (Mandant = Heimatmandant des Hauptkontos) gehen nicht mit.
export function localAccounts(microsoft: MicrosoftRecordLike[], icloud: ICloudRecordLike[]): LocalAccount[] {
  const out: LocalAccount[] = []
  const seen = new Set<string>()
  const add = (localId: string, data: SyncedAccountData) => {
    const key = accountKey(data)
    if (seen.has(key)) return
    seen.add(key)
    out.push({ localId, key, data })
  }
  const byId = new Map(microsoft.map((r) => [r.id, r]))
  for (const r of microsoft) {
    if (r.parentId || !r.upn) continue
    add(r.id, clean({ kind: 'microsoft', upn: r.upn, tenantId: r.homeTenantId ?? r.tenantId, homeTenantId: r.homeTenantId, tenantName: r.tenantName, displayName: r.displayName, mri: r.mri }))
  }
  for (const r of microsoft) {
    if (!r.parentId || !r.tenantId) continue
    const parent = byId.get(r.parentId)
    if (!parent?.upn || parent.parentId) continue
    const home = parent.homeTenantId ?? parent.tenantId
    if (home && lower(home) === lower(r.tenantId)) continue
    add(r.id, clean({ kind: 'microsoft', upn: parent.upn, tenantId: r.tenantId, tenantName: r.tenantName, displayName: r.displayName ?? parent.displayName, parentKey: `ms:${lower(parent.upn)}` }))
  }
  for (const r of icloud) {
    if (!r.appleId) continue
    add(r.id, clean({ kind: 'icloud', appleId: r.appleId, displayName: r.displayName, address: r.address, mailUser: r.mailUser }))
  }
  return out
}

// Ohne leere Felder: Convex nimmt undefined in Objekten nicht an
function clean<T extends SyncedAccountData>(data: T): T {
  return Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined && v !== '')) as T
}

export interface AccountChange {
  key: string
  data: SyncedAccountData
  deleted: boolean
  changedAt: number
}

export interface AccountPlan {
  // An den Server
  upload: AccountChange[]
  // Hier anlegen, Hauptkonten vor ihren Gastmandanten
  add: { key: string; data: SyncedAccountData }[]
  // Hier entfernen (lokale IDs)
  remove: string[]
  // Neuer gemeinsamer Stand, wenn das Hochladen klappt
  known: KnownAccounts
}

export function reconcileAccounts(input: { local: LocalAccount[]; server: ServerAccount[]; known: KnownAccounts; now: number }): AccountPlan {
  const { local, server, known, now } = input
  const localByKey = new Map(local.map((a) => [a.key, a]))
  const serverByKey = new Map(server.map((a) => [a.key, a]))
  const keys = new Set([...localByKey.keys(), ...serverByKey.keys(), ...Object.keys(known)])
  const plan: AccountPlan = { upload: [], add: [], remove: [], known: {} }
  const adds: { key: string; data: SyncedAccountData }[] = []
  for (const key of keys) {
    const l = localByKey.get(key)
    const s = serverByKey.get(key)
    const k = known[key]
    if (l && !s) {
      plan.upload.push({ key, data: l.data, deleted: false, changedAt: now })
      plan.known[key] = { deleted: false }
    } else if (l && s && !s.deleted) {
      // Name oder Profilbild können je Gerät abweichen, das gleicht die Anmeldung bei Microsoft an
      plan.known[key] = { deleted: false }
    } else if (l && s && s.deleted) {
      if (k && !k.deleted) {
        plan.remove.push(l.localId)
        plan.known[key] = { deleted: true }
      } else {
        plan.upload.push({ key, data: l.data, deleted: false, changedAt: now })
        plan.known[key] = { deleted: false }
      }
    } else if (!l && s && !s.deleted) {
      if (k && !k.deleted) {
        plan.upload.push({ key, data: s.data, deleted: true, changedAt: now })
        plan.known[key] = { deleted: true }
      } else {
        adds.push({ key, data: s.data })
        plan.known[key] = { deleted: false }
      }
    } else if (!l && s && s.deleted) {
      plan.known[key] = { deleted: true }
    }
    // Weder lokal noch auf dem Server: nicht mehr merken
  }
  // Gastmandanten nur, wenn ihr Hauptkonto hier ist oder mit angelegt wird. Sonst beim nächsten Mal.
  const parents = new Set([...localByKey.keys(), ...adds.filter((a) => a.data.kind !== 'microsoft' || !a.data.parentKey).map((a) => a.key)])
  for (const a of adds) {
    if (a.data.kind === 'microsoft' && a.data.parentKey && !parents.has(a.data.parentKey)) {
      delete plan.known[a.key]
      continue
    }
    plan.add.push(a)
  }
  plan.add.sort((a, b) => Number(isGuest(a.data)) - Number(isGuest(b.data)))
  return plan
}

function isGuest(data: SyncedAccountData): boolean {
  return data.kind === 'microsoft' && !!data.parentKey
}

// Stand, wenn das Hochladen scheitert: Für hochgeladene Schlüssel gilt der alte, alles andere bleibt.
// Beim nächsten Abgleich ergeben sich dieselben Änderungen noch einmal.
export function knownAfterFailedUpload(plan: AccountPlan, previous: KnownAccounts): KnownAccounts {
  const known = { ...plan.known }
  for (const c of plan.upload) {
    if (previous[c.key]) known[c.key] = previous[c.key]
    else delete known[c.key]
  }
  return known
}
