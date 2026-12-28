// Der Tab, in dessen Stapel eine Seite liegt: Details öffnen dort. Nicht die Route auf dem Bildschirm
// (useSegments), die anderen Tabs bleiben geladen, und ihre Links sollen sich nicht ändern.
import { router, Stack } from 'expo-router'
import { createContext, useContext } from 'react'
import { t } from '@shared/i18n'
import type { Tab } from '../logic/routes'

export const TabContext = createContext('(calendar)')

export function useTab(): Tab {
  return useContext(TabContext).replace(/[()]/g, '') as Tab
}

// Links oben auf jeder ersten Seite: Einstellungen als Blatt
export function SettingsButton() {
  return (
    <Stack.Toolbar placement="left">
      <Stack.Toolbar.Button accessibilityLabel={t('Einstellungen')} icon="person.crop.circle" onPress={() => router.push('/settings')} />
    </Stack.Toolbar>
  )
}
