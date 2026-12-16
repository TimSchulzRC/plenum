// Rahmen der App: ohne Plenum-Konto und ohne direkt angemeldetes Microsoft-Konto nur die Anmeldung, sonst die
// Tabs mit den Blättern darüber (Einstellungen, neue Mail, Datum wählen).
import '../lib/i18n'
import { DarkTheme, DefaultTheme, type ErrorBoundaryProps, SplashScreen, Stack, ThemeProvider } from 'expo-router'
import { useEffect, useState } from 'react'
import { useColorScheme } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { KeyboardProvider } from 'react-native-keyboard-controller'
import { t } from '@shared/i18n'
import { loadDirect, useDirectAccounts } from '../direct/store'
import { AuthWebViews } from '../direct/web-auth'
import { PlenumConvexProvider } from '../lib/convex'
import { usePushRouting } from '../lib/push'
import { loadSession, useSession } from '../lib/session'
import { Failure, Mismatch } from '../ui/mismatch'
import { ACCENT_HEX } from '../ui/theme'

void SplashScreen.preventAutoHideAsync()

function PushRouting({ open, plenum }: { open: boolean; plenum: boolean }) {
  usePushRouting(open, plenum)
  return null
}

export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  return <Failure error={error} retry={retry} />
}

export default function RootLayout() {
  const session = useSession()
  const direct = useDirectAccounts()
  const dark = useColorScheme() === 'dark'
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    void Promise.allSettled([loadSession(), loadDirect()]).then(() => {
      setLoaded(true)
      void SplashScreen.hide()
    })
  }, [])
  if (!loaded || session.status === 'loading') return null
  const plenum = session.status === 'signed-in'
  const signedIn = plenum || direct.length > 0
  const base = dark ? DarkTheme : DefaultTheme
  const theme = { ...base, colors: { ...base.colors, primary: dark ? ACCENT_HEX.dark : ACCENT_HEX.light } }
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardProvider>
        <PlenumConvexProvider>
          <ThemeProvider value={theme}>
            <PushRouting open={signedIn} plenum={plenum} />
            <AuthWebViews />
            {/* Mit direkten Konten geht die App auch, wenn der Plenum-Server nicht passt */}
            {plenum && session.mismatch && !direct.length ? (
              <Mismatch appTooOld={session.mismatch === 'app'} />
            ) : (
              <Stack screenOptions={{ headerShown: false }}>
                <Stack.Protected guard={signedIn}>
                  <Stack.Screen name="(tabs)" />
                  <Stack.Screen name="settings" options={{ presentation: 'modal' }} />
                  <Stack.Screen name="compose" options={{ presentation: 'modal', headerShown: true, headerTransparent: true, title: t('Neue E-Mail') }} />
                  <Stack.Screen
                    name="jump"
                    options={{
                      presentation: 'formSheet',
                      sheetAllowedDetents: [0.62, 1],
                      sheetGrabberVisible: true,
                      headerShown: true,
                      headerTransparent: true,
                      title: t('Gehe zu Datum')
                    }}
                  />
                </Stack.Protected>
                <Stack.Protected guard={!signedIn}>
                  <Stack.Screen name="sign-in" />
                </Stack.Protected>
                {/* Beim ersten Start und aus den Einstellungen */}
                <Stack.Screen name="microsoft-sign-in" options={{ presentation: 'modal', headerShown: true, title: t('Bei Microsoft anmelden') }} />
              </Stack>
            )}
          </ThemeProvider>
        </PlenumConvexProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  )
}
