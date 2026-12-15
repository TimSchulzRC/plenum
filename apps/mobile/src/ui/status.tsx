// Hinweise über einer Liste: kein Gerät erreichbar (die Liste zeigt dann den letzten Stand) oder einzelne
// Konten, die gerade nicht antworten.
import { router } from 'expo-router'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { t } from '@shared/i18n'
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

export function StatusBanner({ reachable, at, errors = [], accounts = [] }: { reachable: boolean; at?: number; errors?: AccountError[]; accounts?: Account[] }) {
  if (!reachable) {
    return (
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
    )
  }
  const shown = errors.filter((e) => e.error && e.error !== 'no-device')
  if (!shown.length) return null
  return (
    <View style={styles.line}>
      <Icon color={C.secondary} name="exclamationmark.circle" size={15} />
      <Text numberOfLines={2} style={styles.lineText}>
        {shown
          .map((e) => {
            const a = accounts.find((x) => x.key === e.account)
            return `${a ? accountName(a) : e.account}: ${errorText(e.error)}`
          })
          .join('\n')}
      </Text>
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
