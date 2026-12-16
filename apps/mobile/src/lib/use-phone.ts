// Daten von einem Gerät mit Plenum, zwischengespeichert und im Hintergrund erneuert: Eine Liste steht nach
// dem Start sofort mit dem letzten Stand da, ein Gerät liefert den neuen nach. Gleiche Abfragen laufen nur
// einmal, Abfragen alle paar Sekunden nur, solange der Bildschirm sichtbar und die App vorn ist.
import { useIsFocused } from 'expo-router'
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import type { PhoneArgs, PhoneMethod, PhoneResult } from '@shared/phone/api'
import { cacheAccount, cacheKey, FRESH_MS } from '../logic/cache-keys'
import { isDirect, onDirectRemoved } from '../direct/store'
import { errorCode } from '../logic/phone-call'
import { phone } from './phone'
import { onSignOut } from './session'
import { clearCache, readCache, writeCache } from './storage'

export type LoadError = ReturnType<typeof errorCode>

interface Entry {
  data?: unknown
  at?: number
  error?: LoadError
  message?: string
  loading: boolean
  promise?: Promise<void>
}

const entries = new Map<string, Entry>()
// Steigt beim Abmelden: Antworten auf Anfragen von davor landen nicht mehr im Speicher der neuen Sitzung
let generation = 0
const listeners = new Map<string, Set<() => void>>()
const allListeners = new Set<() => void>()

function entry(key: string): Entry {
  let e = entries.get(key)
  if (!e) {
    const cached = readCache<unknown>(key)
    e = { data: cached?.value, at: cached?.at, loading: false }
    entries.set(key, e)
  }
  return e
}

let storeVersion = 0

function update(key: string, patch: Partial<Entry>) {
  entries.set(key, { ...entry(key), ...patch })
  storeVersion++
  for (const l of listeners.get(key) ?? []) l()
  for (const l of allListeners) l()
}

function subscribe(key: string, cb: () => void): () => void {
  const set = listeners.get(key) ?? new Set()
  set.add(cb)
  listeners.set(key, set)
  return () => set.delete(cb)
}

export function load<M extends PhoneMethod>(method: M, args: PhoneArgs<M>): Promise<void> {
  const key = cacheKey(method, args)
  const e = entry(key)
  if (e.promise) return e.promise
  const gen = generation
  const promise = phone(method, args).then(
    (data) => {
      if (gen !== generation) return
      const at = Date.now()
      update(key, { data, at, error: undefined, message: undefined, loading: false, promise: undefined })
      writeCache(key, data, at)
    },
    (err: unknown) => {
      if (gen !== generation) return
      update(key, { error: errorCode(err), message: (err as Error)?.message, loading: false, promise: undefined })
    }
  )
  update(key, { loading: true, promise })
  return promise
}

export function peek<M extends PhoneMethod>(method: M, args: PhoneArgs<M>): PhoneResult<M> | undefined {
  return entry(cacheKey(method, args)).data as PhoneResult<M> | undefined
}

// Ändert zwischengespeicherte Daten sofort (gelesen, gelöscht, gesendet), bevor das Gerät antwortet
export function mutate<M extends PhoneMethod>(method: M, args: PhoneArgs<M>, fn: (prev: PhoneResult<M> | undefined) => PhoneResult<M> | undefined): void {
  const key = cacheKey(method, args)
  const data = fn(entry(key).data as PhoneResult<M> | undefined)
  update(key, { data })
  if (data !== undefined) writeCache(key, data, entry(key).at ?? Date.now())
}

// Alle Einträge einer Methode, etwa jede geladene Mailliste nach dem Löschen einer Mail
export function mutateAll<M extends PhoneMethod>(method: M, fn: (prev: PhoneResult<M>, args: PhoneArgs<M>) => PhoneResult<M>): void {
  for (const [key, e] of entries) {
    if (!key.startsWith(`${method}:`) || e.data === undefined) continue
    const args = JSON.parse(key.slice(method.length + 1)) as PhoneArgs<M>
    const data = fn(e.data as PhoneResult<M>, args)
    if (data === e.data) continue
    update(key, { data })
    writeCache(key, data, e.at ?? Date.now())
  }
}

// Sucht in allen geladenen Einträgen einer Methode, etwa einen Termin aus irgendeinem geladenen Zeitraum
export function findCached<M extends PhoneMethod, T>(method: M, pick: (data: PhoneResult<M>, args: PhoneArgs<M>) => T | undefined): T | undefined {
  for (const [key, e] of entries) {
    if (!key.startsWith(`${method}:`) || e.data === undefined) continue
    const found = pick(e.data as PhoneResult<M>, JSON.parse(key.slice(method.length + 1)) as PhoneArgs<M>)
    if (found !== undefined) return found
  }
  return undefined
}

// Alles aus allen geladenen Einträgen einer Methode, etwa Termine aus jedem geladenen Zeitraum für die Suche
export function useCollectCached<M extends PhoneMethod, T>(method: M, pick: (data: PhoneResult<M>, args: PhoneArgs<M>) => T[], deps: unknown[]): T[] {
  const version = useSyncExternalStore(
    (cb) => {
      allListeners.add(cb)
      return () => allListeners.delete(cb)
    },
    () => storeVersion
  )
  return useMemo(() => {
    const out: T[] = []
    for (const [key, e] of entries) {
      if (!key.startsWith(`${method}:`) || e.data === undefined) continue
      out.push(...pick(e.data as PhoneResult<M>, JSON.parse(key.slice(method.length + 1)) as PhoneArgs<M>))
    }
    return out
  }, [version, method, ...deps])
}

// Wie findCached, zeichnet neu, sobald sich ein Eintrag ändert
export function useFindCached<M extends PhoneMethod, T>(method: M, pick: (data: PhoneResult<M>, args: PhoneArgs<M>) => T | undefined, deps: unknown[]): T | undefined {
  const version = useSyncExternalStore(
    (cb) => {
      allListeners.add(cb)
      return () => allListeners.delete(cb)
    },
    () => storeVersion
  )
  return useMemo(() => findCached(method, pick), [version, method, ...deps])
}

// Lädt alle geladenen Einträge einer Methode neu, auf die pred passt (etwa nach einem Fehler beim Löschen)
export function reloadMatching<M extends PhoneMethod>(method: M, pred: (args: PhoneArgs<M>) => boolean): void {
  for (const key of entries.keys()) {
    if (!key.startsWith(`${method}:`)) continue
    const args = JSON.parse(key.slice(method.length + 1)) as PhoneArgs<M>
    if (pred(args)) void load(method, args)
  }
}

// Abmelden vom Plenum-Konto: Die Daten der direkt angemeldeten Konten bleiben
onSignOut(() => forget((account) => !isDirect(account)))
onDirectRemoved((key) => forget((account) => account === key))

// Vergisst die geladenen Daten der Konten, auf die drop passt (undefined: Einträge ohne Konto)
export function forget(drop: (account: string | undefined) => boolean): void {
  generation++
  const hit = (key: string) => drop(cacheAccount(key))
  for (const key of [...entries.keys()]) if (hit(key)) entries.delete(key)
  // Vor dem Benachrichtigen: Offene Bildschirme lesen sonst sofort wieder den alten Stand aus SQLite
  clearCache(hit)
  for (const set of listeners.values()) for (const l of set) l()
  for (const l of allListeners) l()
}

export function forgetAll(): void {
  forget(() => true)
}

function useActive(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const sub = AppState.addEventListener('change', cb)
      return () => sub.remove()
    },
    () => AppState.currentState === 'active'
  )
}

export interface PhoneOptions {
  // Neu laden alle n ms, solange sichtbar
  poll?: number
  // Älter als das: beim Öffnen neu laden (Standard je Methode)
  maxAge?: number
  // Nur diese Konten neu laden (die übrigen hat gerade kein Gerät), zwischengespeicherte Daten bleiben
  live?: (account: string) => boolean
}

export interface PhoneState<T> {
  data: T | undefined
  at: number | undefined
  error: LoadError | undefined
  message: string | undefined
  loading: boolean
  refresh: () => Promise<void>
}

export function usePhone<M extends PhoneMethod>(method: M, args: PhoneArgs<M> | null, opts: PhoneOptions = {}): PhoneState<PhoneResult<M>> {
  const list = useMemo(() => (args ? [{ account: '', args }] : []), [args && cacheKey(method, args)])
  const many = usePhoneList(method, list, opts)
  const one = many.items[0]
  return { data: one?.data, at: one?.at, error: one?.error, message: one?.message, loading: one?.loading ?? false, refresh: many.refresh }
}

export interface ListItem<T> {
  account: string
  data: T | undefined
  at: number | undefined
  error: LoadError | undefined
  message: string | undefined
  loading: boolean
}

// Dieselbe Methode für mehrere Konten nebeneinander (Kalender, Chats und Mails aller Konten)
export function usePhoneList<M extends PhoneMethod>(
  method: M,
  list: { account: string; args: PhoneArgs<M> }[],
  opts: PhoneOptions = {}
): { items: ListItem<PhoneResult<M>>[]; loading: boolean; refresh: () => Promise<void> } {
  const keys = list.map((l) => cacheKey(method, l.args))
  const joined = keys.join('\n')
  const focused = useIsFocused()
  const active = useActive()
  const maxAge = opts.maxAge ?? FRESH_MS[method] ?? 60_000
  const listRef = useRef(list)
  listRef.current = list

  // Ein Schnappschuss je Änderung, damit React nur bei echten Änderungen neu zeichnet
  const snapshot = useRef<{ joined: string; entries: Entry[] } | undefined>(undefined)
  const entriesNow = useSyncExternalStore(
    (cb) => {
      const offs = joined.split('\n').filter(Boolean).map((k) => subscribe(k, cb))
      return () => offs.forEach((off) => off())
    },
    () => {
      const now = keys.map(entry)
      const prev = snapshot.current
      if (prev && prev.joined === joined && prev.entries.length === now.length && prev.entries.every((e, i) => e === now[i])) return prev.entries
      snapshot.current = { joined, entries: now }
      return now
    }
  )

  const liveRef = useRef(opts.live)
  liveRef.current = opts.live
  const loadable = () => listRef.current.filter((l) => !liveRef.current || liveRef.current(l.account))
  const liveKey = list.map((l) => (opts.live && !opts.live(l.account) ? 0 : 1)).join('')

  const refresh = useCallback(async () => {
    await Promise.all(loadable().map((l) => load(method, l.args)))
  }, [method])

  // Beim Öffnen und wenn die App nach vorn kommt: veraltete Einträge neu laden
  useEffect(() => {
    if (!focused || !active) return
    const now = Date.now()
    for (const l of loadable()) {
      const e = entry(cacheKey(method, l.args))
      if (!e.at || now - e.at > maxAge || e.error) void load(method, l.args)
    }
  }, [joined, liveKey, focused, active, maxAge, method])

  useEffect(() => {
    if (!opts.poll || !focused || !active) return
    const timer = setInterval(() => {
      for (const l of loadable()) void load(method, l.args)
    }, opts.poll)
    return () => clearInterval(timer)
  }, [joined, liveKey, focused, active, opts.poll, method])

  // Gleiche Einträge, gleiches Array: Listen darüber zeichnen dann nicht bei jedem Render neu
  const items = useMemo(
    () =>
      list.map((l, i) => {
        const e = entriesNow[i] ?? { loading: false }
        return { account: l.account, data: e.data as PhoneResult<M> | undefined, at: e.at, error: e.error, message: e.message, loading: e.loading }
      }),
    [entriesNow, list]
  )
  return { items, loading: items.some((i) => i.loading), refresh }
}
