// Einstellungen als Blatt mit eigenem Stapel, wie die Einstellungen in den Apps von Apple
import { Stack } from 'expo-router'
import { t } from '@shared/i18n'

export default function SettingsLayout() {
  return (
    <Stack screenOptions={{ headerTransparent: true, headerShadowVisible: false, headerBackButtonDisplayMode: 'minimal', headerLargeStyle: { backgroundColor: 'transparent' } }}>
      <Stack.Screen name="index" options={{ title: t('Einstellungen'), headerLargeTitle: true }} />
      <Stack.Screen name="devices" options={{ title: t('Geräte') }} />
      <Stack.Screen name="notifications" options={{ title: t('Mitteilungen') }} />
      <Stack.Screen name="account/[key]" options={{ title: '' }} />
      <Stack.Screen name="people" options={{ title: t('Stumme Personen') }} />
      <Stack.Screen name="add-person" options={{ title: t('Person hinzufügen') }} />
      <Stack.Screen name="muted-chats" options={{ title: t('Stumme Chats') }} />
      <Stack.Screen name="calendars" options={{ title: t('Kalender') }} />
      <Stack.Screen name="plenum" options={{ title: '' }} />
    </Stack>
  )
}

