// Server und App sprechen verschiedene Versionen: nichts laden, bis eins von beiden aktualisiert ist
import { View } from 'react-native'
import { t } from '@shared/i18n'
import { signOut } from '../lib/session'
import { Empty } from './list'
import { C } from './theme'

export function Mismatch({ appTooOld }: { appTooOld: boolean }) {
  return (
    <View style={{ flex: 1, backgroundColor: C.plain }}>
      <Empty
        action={{ label: t('Abmelden'), onPress: () => void signOut() }}
        symbol="arrow.triangle.2.circlepath"
        text={appTooOld ? t('Der Plenum-Server ist neuer als diese App. Aktualisiere Plenum auf dem iPhone.') : t('Diese App ist neuer als der Plenum-Server. Aktualisiere den Server.')}
        title={appTooOld ? t('App zu alt') : t('Server zu alt')}
      />
    </View>
  )
}

// Fängt Fehler beim Zeichnen ab, statt die App zu beenden. Fehlt eine Funktion auf dem Server, ist er älter als
// die App, auch wenn die API-Version gleich ist (neue Funktionen erhöhen sie nicht).
export function Failure({ error, retry }: { error: Error; retry: () => Promise<void> }) {
  if (/Could not find public function/i.test(error.message)) return <Mismatch appTooOld={false} />
  return (
    <View style={{ flex: 1, backgroundColor: C.plain }}>
      <Empty
        action={{ label: t('Erneut versuchen'), onPress: () => void retry() }}
        symbol="exclamationmark.triangle"
        text={t('Plenum konnte diese Ansicht nicht laden.')}
        title={t('Etwas ist schiefgelaufen')}
      />
    </View>
  )
}
