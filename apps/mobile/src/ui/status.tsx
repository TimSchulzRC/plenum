// Hinweise über einer Liste: ein direkt angemeldetes Konto braucht eine neue Anmeldung bei Microsoft, kein Gerät
// erreichbar (die Liste zeigt dann den letzten Stand) oder einzelne Konten, die gerade nicht antworten.
import { router } from 'expo-router'
import { useState } from 'react'
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native'
import { t } from '@shared/i18n'
import { signInAgain } from '../direct/store'
import { accountName, type Account } from '../logic/accounts'
import { ago } from '../logic/format'
import type { LoadError } from '../lib/use-phone'
import { Icon } from './list'
import { C, GUTTER } from './theme'

export interface AccountError {
  account: string
  error: LoadError | undefined
}

export function errorText(error: LoadError | undefined): string {
  switch (error) {
    case 'no-device':
      return t('Kein Gerät mit Plenum erreichbar.')
    case 'timeout':
      return t('Das Gerät hat nicht rechtzeitig geantwortet.')
    case 'account-unavailable':
      return t('Das Konto ist auf dem Gerät nicht angemeldet.')
    case 'not-found':
      return t('Nicht mehr vorhanden.')
    case 'too-large':
      return t('Zu groß für den Plenum-Server.')
    case 'offline':
      return t('Keine Verbindung zum Plenum-Server.')
    default:
      return t('Das hat nicht geklappt.')
  }
}

// Direktes Konto: Microsoft will eine Eingabe. Tippen öffnet die Anmeldung.
function SignInBanner({ account }: { account: Account }) {
  const [busy, setBusy] = useState(false)
  const signIn = () => {
    if (busy) return
    setBusy(true)
    void signInAgain(account.key)
      .catch((e: Error) => {
        Alert.alert(t('Anmeldung fehlgeschlagen'), e.message)
        return false
      })
      .finally(() => setBusy(false))
  }
  return (
    <Pressable accessibilityRole="button" onPress={signIn} style={({ pressed }) => [styles.banner, (pressed || busy) && { opacity: 0.7 }]}>
      <Icon color={C.orange} name="person.crop.circle.badge.exclamationmark" size={26} />
      <View style={styles.texts}>
        <Text style={styles.title}>{t('Anmeldung bei Microsoft erforderlich')}</Text>
        <Text style={styles.text}>{t('{account}: Tippe, um dich erneut anzumelden.', { account: account.label })}</Text>
      </View>
      <Icon color={C.tertiary} name="chevron.right" size={13} weight="semibold" />
    </Pressable>
  )
}

export function StatusBanner({ reachable, at, errors = [], accounts = [] }: { reachable: boolean; at?: number; errors?: AccountError[]; accounts?: Account[] }) {
  const signIn = accounts.filter((a) => a.direct && a.info?.status === 'login-required')
  // Konten über Plenum-Geräte: keins davon erreichbar. Direkte Konten zählen nicht, sie lädt die App selbst.
  const relayed = accounts.filter((a) => !a.direct)
  const noDevice = !reachable || (relayed.length > 0 && !relayed.some((a) => a.reachable))
  const showDevice = noDevice && relayed.length > 0
  const shown = [
    ...errors.filter((e) => e.error && e.error !== 'no-device' && !(e.error === 'account-unavailable' && accounts.find((a) => a.key === e.account)?.direct)),
    ...accounts.filter((a) => a.direct && a.info?.status === 'error').map((a) => ({ account: a.key, error: 'direct-error' as const }))
  ]
  if (!signIn.length && !showDevice && !shown.length) return null
  return (
    <View>
      {signIn.map((a) => (
        <SignInBanner account={a} key={a.key} />
      ))}
      {showDevice ? (
        <Pressable accessibilityRole="button" onPress={() => router.push('/settings/devices')} style={({ pressed }) => [styles.banner, pressed && { opacity: 0.7 }]}>
          <Icon color={C.orange} name="desktopcomputer.trianglebadge.exclamationmark" size={26} />
          <View style={styles.texts}>
            <Text style={styles.title}>{t('Kein Gerät erreichbar')}</Text>
            <Text style={styles.text}>
              {t('Plenum auf dem Mac, PC oder Server lädt die Daten. Sobald es läuft, geht es weiter.')}
              {at ? ` ${t('Stand: {time}', { time: ago(at) })}` : ''}
            </Text>
          </View>
          <Icon color={C.tertiary} name="chevron.right" size={13} weight="semibold" />
        </Pressable>
      ) : null}
      {shown.length ? (
        <View style={styles.line}>
          <Icon color={C.secondary} name="exclamationmark.circle" size={15} />
          <Text numberOfLines={2} style={styles.lineText}>
            {shown
              .map((e) => {
                const a = accounts.find((x) => x.key === e.account)
                const text = e.error === 'direct-error' ? t('Keine Verbindung zu Microsoft.') : errorText(e.error)
                return `${a ? accountName(a) : e.account}: ${text}`
              })
              .join('\n')}
          </Text>
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  banner: {
    alignItems: 'center',
    backgroundColor: C.plainSecondary,
    borderCurve: 'continuous',
    borderRadius: 20,
    flexDirection: 'row',
    gap: 12,
    marginHorizontal: GUTTER,
    marginTop: 8,
    marginBottom: 4,
    padding: 14
  },
  texts: { flex: 1, gap: 2 },
  title: { color: C.label, fontSize: 15, fontWeight: '600' },
  text: { color: C.secondary, fontSize: 13, lineHeight: 18 },
  line: { alignItems: 'center', flexDirection: 'row', gap: 6, marginHorizontal: GUTTER + 4, marginVertical: 6 },
  lineText: { color: C.secondary, flex: 1, fontSize: 13 }
})
