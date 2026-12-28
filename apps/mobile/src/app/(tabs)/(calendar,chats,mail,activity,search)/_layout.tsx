// Jeder Tab ist ein nativer Stapel: die erste Seite mit großem Titel, Chats, Mails und Termine darüber.
// Die Detailseiten gehören allen Tabs, so bleibt man im Tab, aus dem man kam (etwa aus der Suche).
import { Stack } from 'expo-router'
import { TabContext } from '../../../ui/tab'

const FIRST: Record<string, string> = {
  '(calendar)': 'index',
  '(chats)': 'chats',
  '(mail)': 'inbox',
  '(activity)': 'activity',
  '(search)': 'search'
}

export const unstable_settings = {
  anchor: 'index',
  chats: { anchor: 'chats' },
  mail: { anchor: 'inbox' },
  activity: { anchor: 'activity' },
  search: { anchor: 'search' }
}

export default function TabStack({ segment }: { segment: string }) {
  return (
    <TabContext.Provider value={segment}>
      <Stack
        screenOptions={{
          headerTransparent: true,
          headerShadowVisible: false,
          headerLargeTitleShadowVisible: false,
          headerBackButtonDisplayMode: 'minimal',
          headerLargeStyle: { backgroundColor: 'transparent' }
        }}
      >
        <Stack.Screen name={FIRST[segment] ?? 'index'} options={{ headerLargeTitle: true }} />
        <Stack.Screen name="chat/[account]/[id]" options={{ title: '' }} />
        <Stack.Screen name="message/[account]/[id]" options={{ title: '' }} />
        <Stack.Screen name="event/[account]/[id]" options={{ title: '' }} />
      </Stack>
    </TabContext.Provider>
  )
}
