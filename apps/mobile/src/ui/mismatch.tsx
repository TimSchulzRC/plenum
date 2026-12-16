// Server und App sprechen verschiedene Versionen: nichts laden, bis eins von beiden aktualisiert ist
import { useEffect, useRef } from 'react'
import { AppState, View } from 'react-native'
import { t } from '@shared/i18n'
import { recheckServer, signOut, useSession } from '../lib/session'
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

// Fängt Fehler beim Zeichnen ab, statt die App zu beenden. Sie ersetzt den ganzen Rahmen, auch die Prüfung in
// convex.tsx, und fragt deshalb selbst nach, ob der Server zu alt ist: Production-Server melden eine fehlende
// Funktion nur als „Server Error“. Passt der Server wieder (aktualisiert, App im Vordergrund), lädt sie neu.
export function Failure({ retry }: { error: Error; retry: () => Promise<void> }) {
  const session = useSession()
  const mismatch = session.status === 'signed-in' ? session.mismatch : undefined
  const last = useRef(mismatch)
  useEffect(() => {
    if (last.current && !mismatch) void retry()
    last.current = mismatch
  }, [mismatch, retry])
  useEffect(() => {
    void recheckServer()
    const off = AppState.addEventListener('change', (s) => {
      if (s === 'active') void recheckServer()
    })
    return () => off.remove()
  }, [])
  if (mismatch) return <Mismatch appTooOld={mismatch === 'app'} />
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
