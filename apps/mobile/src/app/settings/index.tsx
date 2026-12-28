// Einstellungen: Plenum-Konto, Geräte, Konten, Mitteilungen, Kalender und Abmelden.
import Constants from 'expo-constants'
import { router, Stack, type Href } from 'expo-router'
import { Alert } from 'react-native'
import { t } from '@shared/i18n'
import { accountName } from '../../logic/accounts'
import { useAccounts } from '../../lib/accounts'
import { signOut, useSession } from '../../lib/session'
import { Avatar } from '../../ui/avatar'
import { Badge, Row, Screen, Section } from '../../ui/list'
import { C } from '../../ui/theme'

export default function SettingsScreen() {
  const session = useSession()
  const { accounts, devices, reachable } = useAccounts()
  const email = session.status === 'signed-in' ? session.email : ''
  const server = session.status === 'signed-in' ? new URL(session.server.url).host : ''
  const instances = (devices ?? []).filter((d) => d.platform !== 'ios')
  const go = (path: string) => router.push(path as Href)

  const confirmSignOut = () =>
    Alert.alert(t('Abmelden?'), t('Die App vergisst die Daten auf diesem iPhone. Plenum auf deinen anderen Geräten bleibt angemeldet.'), [
      { text: t('Abbrechen'), style: 'cancel' },
      { text: t('Abmelden'), style: 'destructive', onPress: () => void signOut() }
    ])

  return (
    <Screen>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button accessibilityLabel={t('Fertig')} icon="xmark" onPress={() => router.back()} />
      </Stack.Toolbar>
      <Section footer={t('Plenum-Server: {host}', { host: server })} title={t('Plenum-Konto')}>
        <Row icon={<Avatar name={email} size={30} />} subtitle={t('Angemeldet')} title={email} />
      </Section>

      <Section>
        <Row
          chevron
          detail={instances.length ? t('{n} erreichbar', { n: reachable.filter((d) => d.platform !== 'ios').length }) : t('Keins')}
          icon={<Badge color={C.gray} name="desktopcomputer" />}
          onPress={() => go('/settings/devices')}
          title={t('Geräte')}
        />
        <Row chevron icon={<Badge color={C.red} name="bell.badge.fill" />} onPress={() => go('/settings/notifications')} title={t('Mitteilungen')} />
        <Row chevron icon={<Badge color={C.red} name="calendar" />} onPress={() => go('/settings/calendars')} title={t('Kalender')} />
      </Section>

      {accounts.length ? (
        <Section footer={t('Konten kommen von Plenum auf dem Mac oder PC. Dort meldest du sie an und ab.')} title={t('Konten')}>
          {accounts.map((a) => (
            <Row
              chevron
              detail={a.reachable ? undefined : t('nicht erreichbar')}
              icon={<Badge color={a.color} name={a.kind === 'icloud' ? 'icloud.fill' : 'building.2.fill'} />}
              key={a.key}
              onPress={() => go(`/settings/account/${encodeURIComponent(a.key)}`)}
              subtitle={a.label}
              subtitleLines={1}
              title={accountName(a)}
            />
          ))}
        </Section>
      ) : null}

      <Section footer={t('Version {version}', { version: Constants.expoConfig?.version ?? '' })}>
        <Row destructive onPress={confirmSignOut} title={t('Abmelden')} />
      </Section>
    </Screen>
  )
}
