// Mitteilungen: an oder aus, mit oder ohne Vorschau, welche Arten, je Konto, stumme Personen und Chats.
// Die Einstellungen liegen auf dem Plenum-Server, der vor jedem Push prüft. Ohne Plenum-Konto gibt es nur
// Erinnerungen an Termine.
import { router, type Href } from 'expo-router'
import { useEffect, useState } from 'react'
import { Linking, Switch } from 'react-native'
import { t } from '@shared/i18n'
import { PUSH_KINDS } from '@shared/phone/push'
import { accountName } from '../../logic/accounts'
import { setKind } from '../../logic/prefs'
import { useAccounts } from '../../lib/accounts'
import { usePlenumReady } from '../../lib/convex'
import { registerPush, usePrefs, type PushStatus } from '../../lib/push'
import { Badge, Row, Screen, Section } from '../../ui/list'
import { KIND_INFO } from '../../ui/push-kinds'
import { C } from '../../ui/theme'

export default function NotificationsScreen() {
  const { prefs, save } = usePrefs()
  const { accounts } = useAccounts()
  const plenum = usePlenumReady()
  const [status, setStatus] = useState<PushStatus>('unknown')
  useEffect(() => {
    void registerPush(false).then(setStatus)
  }, [])

  const statusFooter =
    status === 'denied'
      ? t('Mitteilungen sind in den iOS-Einstellungen aus.')
      : status === 'unavailable'
        ? t('Dieser Build oder der Simulator empfängt keine Pushes. Erinnerungen an Termine kommen trotzdem.')
        : status === 'off'
          ? t('Die App darf noch keine Mitteilungen zeigen.')
          : undefined

  return (
    <Screen>
      {status === 'off' || status === 'denied' ? (
        <Section footer={statusFooter}>
          <Row
            onPress={() => (status === 'off' ? void registerPush(true).then(setStatus) : void Linking.openSettings())}
            tint
            title={status === 'off' ? t('Mitteilungen erlauben') : t('iOS-Einstellungen öffnen')}
          />
        </Section>
      ) : null}

      {!plenum ? (
        <Section footer={t('Mitteilungen zu Chats und Mails kommen nur mit einem Plenum-Konto: Plenum auf einem deiner Geräte meldet Neues, auch wenn diese App geschlossen ist.')}>
          <Row title={t('Nur Erinnerungen an Termine')} />
          <Row chevron onPress={() => router.push('/settings/plenum' as Href)} tint title={t('Bei Plenum anmelden')} />
        </Section>
      ) : null}

      {plenum ? (
        <>
          <Section footer={status === 'unavailable' ? statusFooter : t('Plenum auf einem deiner Geräte meldet Neues an den Plenum-Server, der schickt die Mitteilung an dieses iPhone.')}>
            <Row right={<Switch onValueChange={(enabled) => save({ ...prefs, enabled })} value={prefs.enabled} />} title={t('Mitteilungen')} />
            <Row right={<Switch disabled={!prefs.enabled} onValueChange={(preview) => save({ ...prefs, preview })} value={prefs.preview} />} subtitle={t('Aus: nur „Neue Nachricht“, der Inhalt geht nicht an Apple.')} title={t('Vorschau zeigen')} />
          </Section>

          <Section title={t('Arten')}>
            {PUSH_KINDS.map((k) => (
              <Row
                icon={<Badge color={KIND_INFO[k].color} name={KIND_INFO[k].icon} />}
                key={k}
                right={<Switch disabled={!prefs.enabled} onValueChange={(on) => save(setKind(prefs, k, on))} value={prefs.kinds[k]} />}
                title={KIND_INFO[k].label()}
              />
            ))}
          </Section>
        </>
      ) : null}

      {plenum && accounts.length ? (
        <Section title={t('Konten')}>
          {accounts.map((a) => (
            <Row
              chevron
              detail={prefs.accounts[a.key]?.muted ? t('Aus') : t('Ein')}
              icon={<Badge color={a.color} name={a.kind === 'icloud' ? 'icloud.fill' : 'building.2.fill'} />}
              key={a.key}
              onPress={() => router.push(`/settings/account/${encodeURIComponent(a.key)}` as Href)}
              subtitle={a.label}
              title={accountName(a)}
            />
          ))}
        </Section>
      ) : null}

      <Section footer={t('Stumme Personen und Chats lösen keine Mitteilung aus, Nachrichten kommen trotzdem an.')} title={t('Stummgeschaltet')}>
        <Row chevron detail={String(prefs.mutedPeople.length)} icon={<Badge color={C.gray} name="person.crop.circle.badge.minus" />} onPress={() => router.push('/settings/people' as Href)} title={t('Personen')} />
        <Row chevron detail={String(prefs.mutedConversations.length)} icon={<Badge color={C.gray} name="bell.slash.fill" />} onPress={() => router.push('/settings/muted-chats' as Href)} title={t('Chats')} />
      </Section>
    </Screen>
  )
}
