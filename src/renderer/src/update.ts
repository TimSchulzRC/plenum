// Texte und Aktionen für den Update-Button, angelehnt an T3 Code.
import type { UpdateState } from '@shared/types'
import { t } from '@shared/i18n'
import { fmt } from './lib/format'

export type UpdateAction = 'download' | 'install' | 'none'

export function resolveUpdateAction(u: UpdateState): UpdateAction {
  if (u.downloadedVersion && (u.status === 'downloaded' || (u.status === 'error' && u.errorContext === 'install'))) return 'install'
  if (u.status === 'available') return 'download'
  if (u.status === 'error' && u.errorContext === 'download' && u.availableVersion) return 'download'
  return 'none'
}

export function showUpdateButton(u: UpdateState | null): boolean {
  return !!u && (resolveUpdateAction(u) !== 'none' || u.status === 'downloading' || u.status === 'installing')
}

export function updateTooltip(u: UpdateState): string {
  if (u.status === 'error' && u.errorContext === 'download' && u.message) return t('{message}. Klicken für neuen Versuch.', { message: u.message })
  if (u.status === 'error' && u.errorContext === 'install' && u.message) return t('{message}. Klicken für neuen Versuch.', { message: u.message })
  if (u.status === 'available') return t('Version {version} ist verfügbar. Klicken zum Herunterladen.', { version: u.availableVersion ?? '' })
  if (u.status === 'downloading') return t('Update wird geladen ({percent} %)', { percent: u.downloadPercent ?? 0 })
  if (u.status === 'downloaded') return t('Version {version} ist geladen. Klicken, um neu zu starten und zu installieren.', { version: u.downloadedVersion ?? '' })
  if (u.status === 'installing') return t('Update wird installiert …')
  return t('Plenum ist aktuell.')
}

export function updateStatusText(u: UpdateState): string {
  switch (u.status) {
    case 'disabled':
      return u.message ?? t('Updates sind nicht verfügbar.')
    case 'idle':
      return t('Noch nicht geprüft.')
    case 'checking':
      return t('Suche nach Updates …')
    case 'up-to-date':
      return t('Plenum ist aktuell.')
    case 'available':
      return t('Version {version} ist verfügbar.', { version: u.availableVersion ?? '' })
    case 'downloading':
      return t('Version {version} wird geladen ({percent} %).', { version: u.availableVersion ?? '', percent: u.downloadPercent ?? 0 })
    case 'downloaded':
      return t('Version {version} ist bereit. Ein Neustart installiert sie.', { version: u.downloadedVersion ?? '' })
    case 'installing':
      return t('Update wird installiert, die App startet gleich neu.')
    case 'error':
      return u.message ?? t('Beim Update ist ein Fehler aufgetreten.')
  }
}

export function updateLastChecked(u: UpdateState): string | null {
  if (!u.lastChecked) return null
  return t('Zuletzt geprüft um {time} Uhr', { time: fmt(u.lastChecked, 'time') })
}

// Während eines Anrufs fragt die App vor dem Neustart nach.
export function confirmInstall(u: UpdateState, inCall: boolean): boolean {
  if (!inCall) return true
  return window.confirm(t('Plenum startet neu, um Version {version} zu installieren. Der laufende Anruf wird dabei beendet. Jetzt neu starten?', { version: u.downloadedVersion ?? '' }))
}
