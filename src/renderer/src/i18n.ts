// Sprache der Oberfläche: kommt vom Hauptprozess, der die Einstellung und die Systemsprache kennt.
// Das Zeitformat kommt aus den Einstellungen und gilt unabhängig von der Sprache.
import { useSyncExternalStore } from 'react'
import { getLocale, getTimeFormat, setLocale, setTimeFormat, type Locale, type TimeFormat } from '@shared/i18n'
import { api, onEvent } from './api'

const listeners = new Set<() => void>()

function notify(): void {
  for (const l of listeners) l()
}

function apply(locale: Locale): void {
  setLocale(locale)
  document.documentElement.lang = locale
  notify()
}

function applyTimeFormat(format: TimeFormat | undefined): void {
  const before = getTimeFormat()
  setTimeFormat(format)
  if (getTimeFormat() !== before) notify()
}

// Vor dem ersten Rendern aufrufen, damit nichts erst in der falschen Sprache erscheint
export async function initLocale(): Promise<void> {
  let changed = false
  onEvent('locale', (l) => {
    changed = true
    apply(l)
  })
  onEvent('settings', (s) => applyTimeFormat(s.timeFormat))
  const [{ locale }, settings] = await Promise.all([api.getLocale(), api.getSettings().catch(() => undefined)])
  applyTimeFormat(settings?.timeFormat)
  if (!changed) apply(locale)
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

// Rendert neu, wenn die Sprache wechselt
export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale)
}

// Rendert neu, wenn das Zeitformat wechselt
export function useTimeFormat(): TimeFormat {
  return useSyncExternalStore(subscribe, getTimeFormat)
}
