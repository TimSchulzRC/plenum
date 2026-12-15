// Abgleich der Einstellungen mit dem Plenum-Konto (Server: convex/sync.ts).
//
// SETTINGS legt für jedes Feld von AppSettings fest, ob es mitwandert. Ein neues Feld ohne Eintrag
// scheitert am Typecheck. Was nur zu diesem Gerät passt (Kamera, Pfade, Freigaben, Experimente mit
// Voraussetzungen auf dem Gerät) oder was die Sicherheit des Geräts lockern würde (Rechte des Agents),
// bleibt lokal.
//
// Je Einstellung eine Zeile auf dem Server, Einstellungen je Konto mit dem Konto-Schlüssel. Bei zwei
// Änderungen gewinnt die jüngere: Eine lokale Änderung merkt sich ihre Zeit in `pending`, bis der
// Server sie bestätigt. Beim ersten Abgleich nach der Anmeldung gilt, was schon auf dem Server liegt.
import type { AppSettings } from '../types'

type Check = (v: unknown) => boolean
type Rule =
  | { scope: 'local' }
  // Gilt für den Nutzer, auf allen Geräten gleich
  | { scope: 'profile'; check: Check; required?: boolean }
  // Je Konto (Record<lokale Konto-ID, Wert>), auf dem Server je Konto-Schlüssel
  | { scope: 'account'; check: Check }
  // Verweis auf ein Konto (lokale ID), auf dem Server der Konto-Schlüssel
  | { scope: 'accountRef' }

const bool: Check = (v) => typeof v === 'boolean'
const str: Check = (v) => typeof v === 'string' && v.length > 0 && v.length <= 200
const oneOf =
  (...values: string[]): Check =>
  (v) =>
    typeof v === 'string' && values.includes(v)
const local = { scope: 'local' } as const
const profile = (check: Check, required = false): Rule => ({ scope: 'profile', check, required })
const swipe = oneOf('delete', 'archive', 'read', 'flag', 'none')

export const SETTINGS: { [K in keyof Required<AppSettings>]: Rule } = {
  theme: profile(oneOf('system', 'light', 'dark'), true),
  language: profile(oneOf('system', 'de', 'en')),
  timeFormat: profile(oneOf('auto', '24h', '12h')),
  notifications: profile(bool, true),
  notificationSound: profile(bool, true),
  showMessagePreview: profile(bool, true),
  primaryAccountId: { scope: 'accountRef' },
  // Wie viel das Gerät gleichzeitig laufen lässt, hängt vom Gerät ab
  runAllAccounts: local,
  compactChatList: profile(bool, true),
  chatPreviews: profile(bool),
  groupMeetingChats: profile(bool),
  emojiShortcuts: profile(bool),
  preferredCamera: local,
  preferredMic: local,
  preferredSpeaker: local,
  callVideoFit: profile(oneOf('contain', 'cover')),
  groupActivityByAccount: profile(bool),
  groupCallsByAccount: profile(bool),
  orbisDesign: profile(bool),
  orbisAccent: profile(str),
  mailChatLab: profile(bool),
  // Braucht Claude Code auf dem Gerät
  agentLab: local,
  // Nur macOS
  callNotesLab: local,
  callNotesMode: local,
  callNotesLanguage: local,
  callNotesKeepAudio: local,
  mailSignatureModel: profile(bool),
  // Zwischenspeicher der Signaturen aus Outlook, jedes Gerät lädt sie selbst
  mailSignatures: local,
  mailSwipeLeft: profile(swipe),
  mailSwipeRight: profile(swipe),
  mailSendDelay: profile((v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 600),
  // Setzt den Status der Konten von diesem Gerät aus. Auf zwei Geräten zugleich würden beide setzen.
  syncPresence: local,
  eventReminders: { scope: 'account', check: (v) => v === false || (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 24 * 60) },
  // Mail oder Kalender eines Kontos aus: nur die Teile, die aus sind
  accountParts: {
    scope: 'account',
    check: (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).every(([k, x]) => (k === 'mail' || k === 'calendar') && x === false)
  },
  // Einwilligung gilt je Gerät
  usageData: local,
  agentClaudePath: local,
  agentModel: profile(str),
  agentTitleModel: profile(str),
  agentPermissionMode: local,
  // Ob dieses Gerät Aufrufe über den Plenum-Server beantwortet, entscheidet jedes Gerät selbst
  mcpRemoteAnswers: local
}

// Zeile auf dem Server. account ist der Konto-Schlüssel oder ''. value null: nicht gesetzt.
export interface SettingRow {
  name: string
  account: string
  value: unknown
  changedAt: number
}

export interface SettingsSyncState {
  // Letzter gemeinsamer Stand je Eintrag (JSON des Werts)
  known: Record<string, { json: string; changedAt: number }>
  // Lokal geändert, noch nicht vom Server bestätigt: Zeit der Änderung und der geänderte Wert. Die Zeit
  // bleibt, bis sich der Wert wieder ändert, sonst würde jedes Speichern sie verjüngen.
  pending: Record<string, { at: number; json: string }>
}

export const entryId = (name: string, account: string) => (account ? `${name}@${account}` : name)

// Zuordnung lokale Konto-ID ↔ Schlüssel
export interface AccountKeys {
  keyOf(localId: string): string | undefined
  localOf(key: string): string | undefined
}

// Lokale Einstellungen als Einträge, wie sie auf dem Server stehen
export function localEntries(settings: AppSettings, keys: AccountKeys): Map<string, { name: string; account: string; value: unknown }> {
  const out = new Map<string, { name: string; account: string; value: unknown }>()
  for (const [name, rule] of Object.entries(SETTINGS) as [keyof AppSettings, Rule][]) {
    const v = settings[name]
    if (rule.scope === 'profile') {
      out.set(name, { name, account: '', value: v ?? null })
    } else if (rule.scope === 'accountRef') {
      const key = typeof v === 'string' ? keys.keyOf(v) : undefined
      out.set(name, { name, account: '', value: key ?? null })
    } else if (rule.scope === 'account' && v && typeof v === 'object') {
      for (const [localId, value] of Object.entries(v as Record<string, unknown>)) {
        const key = keys.keyOf(localId)
        if (key) out.set(entryId(name, key), { name, account: key, value: value ?? null })
      }
    }
  }
  return out
}

const json = (v: unknown) => JSON.stringify(v ?? null)

// Lokale Änderung bemerkt (nach jedem Speichern der Einstellungen): geänderte Einträge als ausstehend
// merken. Vor dem ersten Abgleich nach der Anmeldung nicht, da entscheidet reconcileSettings.
export function noteLocalSettings(state: SettingsSyncState, entries: ReturnType<typeof localEntries>, now: number): SettingsSyncState {
  const pending = { ...state.pending }
  for (const [id, e] of entries) {
    const k = state.known[id]
    const p = pending[id]
    // Weder abgeglichen noch unterwegs: entscheidet der erste Abgleich
    if (!k && !p) continue
    const value = json(e.value)
    if (k?.json === value) delete pending[id]
    else if (p?.json !== value) pending[id] = { at: now, json: value }
  }
  return { known: state.known, pending }
}

export interface SettingsPlan {
  upload: SettingRow[]
  // Auf dieses Gerät übernehmen
  patch: Partial<AppSettings>
  state: SettingsSyncState
}

export function reconcileSettings(input: {
  settings: AppSettings
  keys: AccountKeys
  server: SettingRow[]
  state: SettingsSyncState
  now: number
}): SettingsPlan {
  const { settings, keys, server, now } = input
  const entries = localEntries(settings, keys)
  const known = { ...input.state.known }
  const pending = { ...input.state.pending }
  const upload: SettingRow[] = []
  const patch: Partial<AppSettings> = {}
  const accountMaps = new Map<keyof AppSettings, Record<string, unknown>>()

  // applied: übernommen. later: das Konto fehlt hier noch, später noch einmal. invalid: Wert passt
  // nicht (andere App-Version, beschädigt), dann gilt der lokale.
  const apply = (row: SettingRow): 'applied' | 'later' | 'invalid' => {
    const name = row.name as keyof AppSettings
    const rule = SETTINGS[name]
    if (!rule || rule.scope === 'local') return 'invalid'
    const set = (v: unknown) => ((patch as Record<string, unknown>)[name] = v)
    if (rule.scope === 'profile') {
      if (row.value === null) {
        if (rule.required) return 'invalid'
        set(undefined)
        return 'applied'
      }
      if (!rule.check(row.value)) return 'invalid'
      set(row.value)
      return 'applied'
    }
    if (rule.scope === 'accountRef') {
      if (row.value === null) {
        set(undefined)
        return 'applied'
      }
      if (typeof row.value !== 'string') return 'invalid'
      const localId = keys.localOf(row.value)
      if (!localId) return 'later'
      set(localId)
      return 'applied'
    }
    const localId = keys.localOf(row.account)
    if (!localId) return 'later'
    if (row.value !== null && !rule.check(row.value)) return 'invalid'
    const map = accountMaps.get(name) ?? { ...((settings[name] as Record<string, unknown> | undefined) ?? {}) }
    if (row.value === null) delete map[localId]
    else map[localId] = row.value
    accountMaps.set(name, map)
    return 'applied'
  }

  // Serverstand übernehmen. Passt der Wert nicht, gilt der lokale und geht hoch.
  const take = (id: string, s: SettingRow, e: { name: string; account: string; value: unknown } | undefined) => {
    const r = apply(s)
    if (r === 'applied') known[id] = { json: json(s.value), changedAt: s.changedAt }
    else if (r === 'invalid' && e && e.value !== null) {
      pending[id] = { at: now, json: json(e.value) }
      upload.push({ name: e.name, account: e.account, value: e.value, changedAt: now })
    }
  }

  const serverById = new Map(server.map((r) => [entryId(r.name, r.account), r]))
  const ids = new Set([...entries.keys(), ...serverById.keys(), ...Object.keys(pending)])
  for (const id of ids) {
    const e = entries.get(id)
    const s = serverById.get(id)
    // Unbekannt oder lokal: nicht anfassen
    const name = (e?.name ?? s?.name ?? id.split('@')[0]) as keyof AppSettings
    const rule = SETTINGS[name]
    if (!rule || rule.scope === 'local') {
      delete pending[id]
      continue
    }
    const localJson = json(e?.value)
    const p = pending[id]?.at
    if (p !== undefined) {
      if (s && s.changedAt > p) {
        delete pending[id]
        if (json(s.value) === localJson) known[id] = { json: localJson, changedAt: s.changedAt }
        else take(id, s, e)
      } else if (e) {
        upload.push({ name: e.name, account: e.account, value: e.value ?? null, changedAt: p })
      } else {
        // Konto nicht mehr da: nichts mehr zu senden
        delete pending[id]
      }
      continue
    }
    if (s) {
      if (json(s.value) === localJson) {
        known[id] = { json: localJson, changedAt: s.changedAt }
        continue
      }
      const k = known[id]
      if (!k || k.json === localJson) {
        // Erster Abgleich (der Server gilt) oder nur der Server hat sich geändert
        take(id, s, e)
        continue
      }
      // Lokal geändert, ohne dass es bemerkt wurde: als jetzt geändert hochladen
      if (e) {
        pending[id] = { at: now, json: localJson }
        upload.push({ name: e.name, account: e.account, value: e.value ?? null, changedAt: now })
      }
      continue
    }
    // Nur lokal: hochladen, wenn gesetzt
    if (e && e.value !== null) {
      pending[id] = { at: now, json: localJson }
      upload.push({ name: e.name, account: e.account, value: e.value, changedAt: now })
    }
  }
  for (const [name, map] of accountMaps) (patch as Record<string, unknown>)[name] = map
  return { upload, patch, state: { known, pending } }
}

// Der Server hat die Zeilen angenommen: als gemeinsamen Stand merken. Eine Änderung, die in der
// Zwischenzeit dazukam, bleibt ausstehend.
export function confirmSettings(state: SettingsSyncState, rows: SettingRow[]): SettingsSyncState {
  const known = { ...state.known }
  const pending = { ...state.pending }
  for (const r of rows) {
    const id = entryId(r.name, r.account)
    known[id] = { json: json(r.value), changedAt: r.changedAt }
    if (pending[id]?.at === r.changedAt) delete pending[id]
  }
  return { known, pending }
}
