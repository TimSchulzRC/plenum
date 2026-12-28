// Die native Tableiste (Liquid Glass ab iOS 26): Kalender zuerst, dann Chats, Mail, Aktivität und die Suche,
// die iOS als eigenen runden Knopf zeigt. In einem Chat, einer Mail und einem Termin verschwindet sie, dort
// stehen Eingabefeld und Werkzeugleiste unten.
import { usePathname } from 'expo-router'
import { NativeTabs } from 'expo-router/native-tabs'
import { t } from '@shared/i18n'
import { useAccounts } from '../../lib/accounts'
import { C } from '../../ui/theme'

const DETAIL = /^\/(chat|message|event)\//

export default function TabsLayout() {
  const path = usePathname()
  const { accounts } = useAccounts()
  const chats = accounts.reduce((n, a) => n + (a.info?.unread ?? 0), 0)
  const activity = accounts.reduce((n, a) => n + (a.info?.activityUnread ?? 0), 0)
  return (
    <NativeTabs hidden={DETAIL.test(path)} minimizeBehavior="never" tintColor={C.accent}>
      <NativeTabs.Trigger name="(calendar)">
        <NativeTabs.Trigger.Icon sf={{ default: 'calendar', selected: 'calendar' }} />
        <NativeTabs.Trigger.Label>{t('Kalender')}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(chats)">
        <NativeTabs.Trigger.Icon sf={{ default: 'bubble.left.and.bubble.right', selected: 'bubble.left.and.bubble.right.fill' }} />
        <NativeTabs.Trigger.Label>{t('Chats')}</NativeTabs.Trigger.Label>
        {/* Nur mit Wert: Mit 0 zeigt expo-router sonst „0“ */}
        {chats > 0 && <NativeTabs.Trigger.Badge>{String(chats)}</NativeTabs.Trigger.Badge>}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(mail)">
        <NativeTabs.Trigger.Icon sf={{ default: 'envelope', selected: 'envelope.fill' }} />
        <NativeTabs.Trigger.Label>{t('Mail')}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(activity)">
        <NativeTabs.Trigger.Icon sf={{ default: 'bell', selected: 'bell.fill' }} />
        <NativeTabs.Trigger.Label>{t('Aktivität')}</NativeTabs.Trigger.Label>
        {activity > 0 && <NativeTabs.Trigger.Badge>{String(activity)}</NativeTabs.Trigger.Badge>}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(search)" role="search">
        <NativeTabs.Trigger.Icon sf="magnifyingglass" />
        <NativeTabs.Trigger.Label>{t('Suche')}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  )
}
