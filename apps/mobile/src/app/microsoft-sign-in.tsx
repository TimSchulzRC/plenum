// Anmeldung bei Microsoft als Blatt über allem, auch über den Einstellungen. Zeigt die laufende Anfrage aus
// direct/web-auth.tsx. Die Weiterleitung an die Redirect-URI fängt es ab und lädt sie nie. Schließen, auch per
// Wischen, bricht die Anmeldung ab.
import { router, Stack } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, StyleSheet, View } from 'react-native'
import { WebView, type WebViewNavigation } from 'react-native-webview'
import { sameRedirect } from '@main/engine/silent-auth'
import { t } from '@shared/i18n'
import { finishSignIn, useSignInRequest } from '../direct/web-auth'
import { C } from '../ui/theme'

export default function MicrosoftSignInScreen() {
  const request = useSignInRequest()
  const [loading, setLoading] = useState(true)
  // Beim Schließen: die zuletzt gezeigte Anfrage abbrechen, falls sie noch läuft
  const shown = useRef<number | undefined>(undefined)
  shown.current = request?.id ?? shown.current
  useEffect(() => () => {
    if (shown.current !== undefined) finishSignIn(shown.current, undefined)
  }, [])
  // Keine Anfrage (mehr): Blatt schließen
  useEffect(() => {
    if (!request && router.canGoBack()) router.back()
  }, [request])

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: t('Bei Microsoft anmelden') }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button accessibilityLabel={t('Abbrechen')} icon="xmark" onPress={() => router.back()} />
      </Stack.Toolbar>
      {request ? (
        <WebView
          key={request.id}
          onLoadEnd={() => setLoading(false)}
          onLoadStart={() => setLoading(true)}
          onShouldStartLoadWithRequest={(nav: WebViewNavigation) => {
            if (!sameRedirect(nav.url, request.redirectUri)) return true
            finishSignIn(request.id, nav.url)
            return false
          }}
          source={{ uri: request.url }}
          style={styles.web}
        />
      ) : null}
      {loading ? <ActivityIndicator style={styles.spinner} /> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.plain },
  web: { flex: 1, backgroundColor: C.plain },
  spinner: { position: 'absolute', top: 140, alignSelf: 'center' }
})
