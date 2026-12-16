// Ein Konto: wer, auf welchen Geräten, und welche Mitteilungen aus ihm kommen. Ein direkt angemeldetes Konto
// lässt sich hier neu anmelden oder von diesem iPhone entfernen.
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useState } from 'react'
import { ActivityIndicator, Alert, Switch } from 'react-native'
import { t } from '@shared/i18n'
import { removeDirectAccount, signInAgain } from '../../../direct/store'
import { PUSH_KINDS } from '@shared/phone/push'
import { accountName } from '../../../logic/accounts'
import { accountKindOn, setAccountKind, setAccountMuted } from '../../../logic/prefs'
import { useAccounts } from '../../../lib/accounts'
import { usePlenumReady } from '../../../lib/convex'
import { usePrefs } from '../../../lib/push'
import { Badge, Row, Screen, Section } from '../../../ui/list'
import { KIND_INFO } from '../../../ui/push-kinds'

export default function AccountScreen() {
  const key = String(useLocalSearchParams<{ key: string }>().key)
  const { byKey, devices } = useAccounts()
  const { prefs, save } = usePrefs()
  const plenum = usePlenumReady()
  const [busy, setBusy] = useState(false)
  const a = byKey(key)
  const muted = !!prefs.accounts[key]?.muted
  const on = (devices ?? []).filter((d) => d.accounts.includes(key)).map((d) => d.name)

  const signIn = () => {
    if (busy) return
    setBusy(true)
    void signInAgain(key)
      .catch((e: Error) => {
        Alert.alert(t('Anmeldung fehlgeschlagen'), e.message)
        return false
      })
      .finally(() => setBusy(false))
  }

  const remove = () =>
    Alert.alert(t('Konto entfernen?'), t('Die App meldet das Konto auf diesem iPhone ab. Auf deinen anderen Geräten bleibt es angemeldet.'), [
      { text: t('Abbrechen'), style: 'cancel' },
      {
        text: t('Entfernen'),
        style: 'destructive',
        onPress: () => {
          router.back()
          void removeDirectAccount(key)
        }
      }
    ])
  return (
    <Screen>
      <Stack.Screen options={{ title: a ? accountName(a) : '' }} />
      {a ? (
        <Section footer={on.length ? t('Angemeldet auf: {devices}', { devices: on.join(', ') }) : undefined}>
          <Row icon={<Badge color={a.color} name={a.kind === 'icloud' ? 'icloud.fill' : 'building.2.fill'} />} subtitle={a.displayName} title={a.label} />
          {a.tenantName ? <Row detail={a.tenantName} title={t('Organisation')} /> : null}
          <Row detail={a.reachable ? t('Ja') : t('Nein')} title={t('Erreichbar')} />
        </Section>
      ) : null}
      {a?.direct ? (
        <Section footer={t('Direkt auf diesem iPhone bei Microsoft angemeldet.')}>
          {a.info?.status === 'login-required' ? <Row onPress={signIn} right={busy ? <ActivityIndicator /> : undefined} tint title={t('Erneut anmelden')} /> : null}
          <Row destructive onPress={remove} title={t('Von diesem iPhone entfernen')} />
        </Section>
      ) : null}
      {!plenum ? null : a?.kind === 'icloud' ? (
        // Plenum erkennt bei iCloud keine neuen Mails, Mitteilungen gibt es nur als Terminerinnerung vom iPhone selbst
        <Section footer={t('Plenum erkennt bei iCloud keine neuen Mails.')} title={t('Mitteilungen')}>
          <Row title={t('Nur Erinnerungen an Termine')} />
        </Section>
      ) : (
        <Section footer={!prefs.enabled ? t('Mitteilungen sind insgesamt aus.') : undefined} title={t('Mitteilungen')}>
          <Row right={<Switch onValueChange={(v) => save(setAccountMuted(prefs, key, !v))} value={!muted} />} title={t('Aus diesem Konto')} />
          {!muted
            ? PUSH_KINDS.map((k) => (
                <Row
                  icon={<Badge color={KIND_INFO[k].color} name={KIND_INFO[k].icon} />}
                  key={k}
                  right={<Switch disabled={!prefs.kinds[k]} onValueChange={(v) => save(setAccountKind(prefs, key, k, v))} value={prefs.kinds[k] && accountKindOn(prefs, key, k)} />}
                  title={KIND_INFO[k].label()}
                />
              ))
            : null}
        </Section>
      )}
    </Screen>
  )
}
