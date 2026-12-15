// Rahmen der App: abgemeldet nur die Anmeldung, angemeldet die Tabs mit den Blättern darüber
// (Einstellungen, neue Mail, Datum wählen).
import '../lib/i18n'
import { DarkTheme, DefaultTheme, type ErrorBoundaryProps, SplashScreen, Stack, ThemeProvider } from 'expo-router'
import { useEffect } from 'react'
import { useColorScheme } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { KeyboardProvider } from 'react-native-keyboard-controller'
import { t } from '@shared/i18n'
import { PlenumConvexProvider } from '../lib/convex'
import { usePushRouting } from '../lib/push'
import { loadSession, useSession } from '../lib/session'
import { Failure, Mismatch } from '../ui/mismatch'
import { ACCENT_HEX } from '../ui/theme'

void SplashScreen.preventAutoHideAsync()

function PushRouting({ signedIn }: { signedIn: boolean }) {
  usePushRouting(signedIn)
  return null
}

export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  return <Failure error={error} retry={retry} />
}

export default function RootLayout() {
  const session = useSession()
  const dark = useColorScheme() === 'dark'
  useEffect(() => {
    void loadSession().finally(() => SplashScreen.hide())
  }, [])
  if (session.status === 'loading') return null
  const signedIn = session.status === 'signed-in'
  const base = dark ? DarkTheme : DefaultTheme
  const theme = { ...base, colors: { ...base.colors, primary: dark ? ACCENT_HEX.dark : ACCENT_HEX.light } }
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardProvider>
        <PlenumConvexProvider>
          <ThemeProvider value={theme}>
            <PushRouting signedIn={signedIn} />
            {signedIn && session.mismatch ? (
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
              </Stack>
            )}
          </ThemeProvider>
        </PlenumConvexProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  )
}
