// Anmeldung bei Microsoft im Browserfenster der App, wie das Anmeldefenster von Plenum auf dem Mac
// (src/main/sign-in.ts): Die Seite von Entra ID läuft in einer WebView, die Weiterleitung an die
// Redirect-URI der Teams-Web-App fängt die App ab und lädt sie nie. Den Code löst SilentAuth ein.
//
// Zwei WebViews teilen sich die Cookies von login.microsoftonline.com:
// - sichtbar, für die Anmeldung mit Passwort, MFA oder Firmen-Login,
// - unsichtbar, für die stille Anmeldung (prompt=none), mit der SilentAuth Tokens erneuert, wenn der
//   Refresh-Token abgelaufen ist.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import { WebView, type WebViewNavigation } from 'react-native-webview'
import { aadstsOf, sameRedirect as isRedirect, TEAMS_WEB_REDIRECT_URIS, type AuthorizeResult } from '@main/engine/silent-auth'
import { t } from '@shared/i18n'
import { C, GUTTER } from '../ui/theme'

const SILENT_TIMEOUT_MS = 30_000

interface Request {
  id: number
  url: string
  redirectUri: string
  interactive: boolean
  resolve: (r: AuthorizeResult | undefined) => void
}

let nextId = 1
let silent: Request[] = []
let interactive: Request | undefined
const listeners = new Set<() => void>()
let version = 0

function changed() {
  version++
  for (const l of listeners) l()
}

function useRequests(): number {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => version
  )
}

// Stille Anmeldung: lädt url unsichtbar mit den gespeicherten Anmelde-Cookies und hält bei der Redirect-URI an.
// Bleibt Entra ID auf einer Seite stehen, will es eine Eingabe.
export function authorizeSilently(url: string, redirectUri: string): Promise<AuthorizeResult> {
  return new Promise((resolve) => {
    silent = [...silent, { id: nextId++, url, redirectUri, interactive: false, resolve: (r) => resolve(r ?? { failed: 'abgebrochen' }) }]
    changed()
  })
}

// Bei Microsoft abmelden: löscht die Anmelde-Cookies aller Konten in den WebViews
const LOGOUT_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/logout'

export async function signOutWeb(): Promise<void> {
  await authorizeSilently(LOGOUT_URL, TEAMS_WEB_REDIRECT_URIS[0])
}

// Anmeldung im sichtbaren Fenster. undefined: abgebrochen.
export function authorizeInteractively(url: string, redirectUri: string): Promise<string | undefined> {
  interactive?.resolve(undefined)
  return new Promise((resolve) => {
    interactive = { id: nextId++, url, redirectUri, interactive: true, resolve: (r) => resolve(r && 'location' in r ? r.location : undefined) }
    changed()
  })
}

function finish(r: Request, result: AuthorizeResult | undefined) {
  if (r.interactive) {
    if (interactive?.id !== r.id) return
    interactive = undefined
  } else {
    if (!silent.some((s) => s.id === r.id)) return
    silent = silent.filter((s) => s.id !== r.id)
  }
  r.resolve(result)
  changed()
}

// Bleibt eine Seite so lange stehen, ohne weiterzuleiten, will Entra ID eine Eingabe. Manche Zwischenseiten
// schicken sich per Skript selbst weiter, deshalb nicht schon beim ersten fertigen Laden aufgeben.
const SETTLE_MS = 3_000

function SilentView({ request }: { request: Request }) {
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    const timer = setTimeout(() => finish(request, { failed: 'timeout' }), SILENT_TIMEOUT_MS)
    return () => {
      clearTimeout(timer)
      clearTimeout(settle.current)
    }
  }, [request])
  return (
    <WebView
      onError={(e) => finish(request, { failed: e.nativeEvent.description })}
      onLoadEnd={(e) => {
        if (e.nativeEvent.loading || isRedirect(e.nativeEvent.url, request.redirectUri)) return
        const title = e.nativeEvent.title
        clearTimeout(settle.current)
        settle.current = setTimeout(() => finish(request, { page: 200, aadsts: aadstsOf(title) }), SETTLE_MS)
      }}
      onLoadStart={() => clearTimeout(settle.current)}
      onShouldStartLoadWithRequest={(nav: WebViewNavigation) => {
        if (isRedirect(nav.url, request.redirectUri)) {
          finish(request, { location: nav.url })
          return false
        }
        return true
      }}
      source={{ uri: request.url }}
      style={styles.hidden}
    />
  )
}

// Einmal im Rahmen der App: die unsichtbaren WebViews der stillen Anmeldungen und das Anmeldefenster
export function AuthWebViews() {
  useRequests()
  const [loading, setLoading] = useState(true)
  const current = interactive
  return (
    <>
      {silent.length ? (
        <View pointerEvents="none" style={styles.hiddenHost}>
          <SilentView key={silent[0].id} request={silent[0]} />
        </View>
      ) : null}
      <Modal animationType="slide" onRequestClose={() => current && finish(current, undefined)} presentationStyle="pageSheet" visible={!!current}>
        {current ? (
          <View style={styles.sheet}>
            <View style={styles.bar}>
              <Text style={styles.title}>{t('Bei Microsoft anmelden')}</Text>
              <Pressable accessibilityRole="button" hitSlop={12} onPress={() => finish(current, undefined)}>
                <Text style={styles.cancel}>{t('Abbrechen')}</Text>
              </Pressable>
            </View>
            <WebView
              key={current.id}
              onLoadEnd={() => setLoading(false)}
              onLoadStart={() => setLoading(true)}
              onShouldStartLoadWithRequest={(nav: WebViewNavigation) => {
                if (isRedirect(nav.url, current.redirectUri)) {
                  finish(current, { location: nav.url })
                  return false
                }
                return true
              }}
              source={{ uri: current.url }}
              style={styles.web}
            />
            {loading ? <ActivityIndicator style={styles.spinner} /> : null}
          </View>
        ) : null}
      </Modal>
    </>
  )
}

const styles = StyleSheet.create({
  hiddenHost: { position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden' },
  hidden: { width: 1, height: 1 },
  sheet: { flex: 1, backgroundColor: C.plain },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: GUTTER, paddingVertical: 14 },
  title: { fontSize: 17, fontWeight: '600', color: C.label },
  cancel: { fontSize: 17, color: C.accent },
  web: { flex: 1 },
  spinner: { position: 'absolute', top: 80, alignSelf: 'center' }
})
