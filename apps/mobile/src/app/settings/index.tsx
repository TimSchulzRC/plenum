// Einstellungen: Plenum-Konto, Geräte, Konten, Mitteilungen, Kalender und Abmelden. Microsoft-Konten lassen
// sich hier direkt auf diesem iPhone anmelden, mit oder ohne Plenum-Konto.
import Constants from 'expo-constants'
import { router, Stack, type Href } from 'expo-router'
import { useState } from 'react'
import { ActivityIndicator, Alert } from 'react-native'
import { t } from '@shared/i18n'
import { addMicrosoftAccount } from '../../direct/store'
import { accountName, type Account } from '../../logic/accounts'
import { useAccounts } from '../../lib/accounts'
import { signOut, useSession } from '../../lib/session'
import { Avatar } from '../../ui/avatar'
import { Badge, Row, Screen, Section } from '../../ui/list'
import { C } from '../../ui/theme'

function accountDetail(a: Account, plenum: boolean): string | undefined {
  if (a.direct && a.info?.status === 'login-required') return t('Anmeldung nötig')
  if (!a.reachable) return t('nicht erreichbar')
  // Mit Plenum-Konto gibt es beide Arten: die direkten kennzeichnen
  return a.direct && plenum ? t('direkt') : undefined
}

export default function SettingsScreen() {
  const session = useSession()
  const plenum = session.status === 'signed-in'
  const { accounts, devices, reachable } = useAccounts()
  const [adding, setAdding] = useState(false)
  const email = session.status === 'signed-in' ? session.email : ''
  const server = session.status === 'signed-in' ? new URL(session.server.url).host : ''
  const instances = (devices ?? []).filter((d) => d.platform !== 'ios')
  const go = (path: string) => router.push(path as Href)
  const version = t('Version {version}', { version: Constants.expoConfig?.version ?? '' })

  const add = async () => {
    if (adding) return
    setAdding(true)
    try {
      if ((await addMicrosoftAccount()) === 'exists') Alert.alert(t('Schon angemeldet'), t('Dieses Konto ist auf diesem iPhone schon angemeldet.'))
    } catch (e) {
      Alert.alert(t('Anmeldung fehlgeschlagen'), (e as Error).message)
    } finally {
      setAdding(false)
    }
  }

  const confirmSignOut = () =>
    Alert.alert(
      t('Abmelden?'),
      accounts.some((a) => a.direct)
        ? t('Die App vergisst die Daten des Plenum-Kontos auf diesem iPhone. Direkt angemeldete Microsoft-Konten und Plenum auf deinen anderen Geräten bleiben angemeldet.')
        : t('Die App vergisst die Daten auf diesem iPhone. Plenum auf deinen anderen Geräten bleibt angemeldet.'),
      [
        { text: t('Abbrechen'), style: 'cancel' },
        { text: t('Abmelden'), style: 'destructive', onPress: () => void signOut() }
      ]
    )

  return (
    <Screen>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button accessibilityLabel={t('Fertig')} icon="xmark" onPress={() => router.back()} />
      </Stack.Toolbar>
      {plenum ? (
        <Section footer={t('Plenum-Server: {host}', { host: server })} title={t('Plenum-Konto')}>
          <Row icon={<Avatar name={email} size={30} />} subtitle={t('Angemeldet')} title={email} />
        </Section>
      ) : null}

      <Section>
        {plenum ? (
          <Row
            chevron
            detail={instances.length ? t('{n} erreichbar', { n: reachable.filter((d) => d.platform !== 'ios').length }) : t('Keins')}
            icon={<Badge color={C.gray} name="desktopcomputer" />}
            onPress={() => go('/settings/devices')}
            title={t('Geräte')}
          />
        ) : null}
        <Row chevron icon={<Badge color={C.red} name="bell.badge.fill" />} onPress={() => go('/settings/notifications')} title={t('Mitteilungen')} />
        <Row chevron icon={<Badge color={C.red} name="calendar" />} onPress={() => go('/settings/calendars')} title={t('Kalender')} />
      </Section>

      <Section
        footer={
          plenum
            ? t('Microsoft-Konten meldest du hier direkt auf diesem iPhone an. Konten von Plenum auf dem Mac oder PC meldest du dort an und ab.')
            : t('Die App meldet sich selbst bei Microsoft an und lädt neue Daten, solange sie offen ist.')
        }
        title={t('Konten')}
      >
        {accounts.map((a) => (
          <Row
            chevron
            detail={accountDetail(a, plenum)}
            icon={<Badge color={a.color} name={a.kind === 'icloud' ? 'icloud.fill' : 'building.2.fill'} />}
            key={a.key}
            onPress={() => go(`/settings/account/${encodeURIComponent(a.key)}`)}
            subtitle={a.label}
            subtitleLines={1}
            title={accountName(a)}
          />
        ))}
        <Row onPress={() => void add()} right={adding ? <ActivityIndicator /> : undefined} tint title={t('Microsoft-Konto hinzufügen')} />
      </Section>

      {plenum ? (
        <Section footer={version}>
          <Row destructive onPress={confirmSignOut} title={t('Vom Plenum-Konto abmelden')} />
        </Section>
      ) : (
        <Section footer={`${t('Mit einem Plenum-Konto kommen Mitteilungen auch, wenn die App geschlossen ist.')}\n\n${version}`} title={t('Plenum-Konto')}>
          <Row chevron onPress={() => go('/settings/plenum')} tint title={t('Bei Plenum anmelden')} />
        </Section>
      )}
    </Screen>
  )
}
