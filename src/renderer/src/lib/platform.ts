// Betriebssystem der App, für Tasten, Kürzel und Funktionen, die es nur auf dem Mac gibt
import { isMacPlatform, modKey, shortcutLabel } from '@shared/platform'
import { t } from '@shared/i18n'

export const platform: string = window.teams.platform

export const isMac = isMacPlatform(platform)

// Befehlstaste auf dem Mac, Strg unter Linux und Windows
export function mod(e: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return modKey(e, platform)
}

// „⌘E“ auf dem Mac, „Strg+E“ bzw. „Ctrl+E“ sonst
export function shortcut(key: string): string {
  return shortcutLabel(key, platform, t('Strg'))
}
