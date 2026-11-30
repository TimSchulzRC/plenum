// Sprache der Oberfläche: kommt vom Hauptprozess, der die Einstellung und die Systemsprache kennt.
import { useSyncExternalStore } from 'react'
import { getLocale, setLocale, type Locale } from '@shared/i18n'
import { api, onEvent } from './api'

const listeners = new Set<() => void>()

function apply(locale: Locale): void {
  setLocale(locale)
  document.documentElement.lang = locale
  for (const l of listeners) l()
}

// Vor dem ersten Rendern aufrufen, damit nichts erst in der falschen Sprache erscheint
export async function initLocale(): Promise<void> {
  const { locale } = await api.getLocale()
  apply(locale)
  onEvent('locale', apply)
}

// Rendert neu, wenn die Sprache wechselt
export function useLocale(): Locale {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    getLocale
  )
}
