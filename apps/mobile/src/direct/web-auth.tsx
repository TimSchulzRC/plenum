// Anmeldung bei Microsoft im Browserfenster der App, wie das Anmeldefenster von Plenum auf dem Mac
// (src/main/sign-in.ts): Die Seite von Entra ID läuft in einer WebView, die Weiterleitung an die
// Redirect-URI der Teams-Web-App fängt die App ab und lädt sie nie. Den Code löst SilentAuth ein.
//
// Zwei WebViews teilen sich die Cookies von login.microsoftonline.com:
// - sichtbar, für die Anmeldung mit Passwort, MFA oder Firmen-Login: das Blatt app/microsoft-sign-in.tsx,
//   eine eigene Route, damit es auch über den Einstellungen aufgeht (ein Modal von React Native kann das nicht),
// - unsichtbar, für die stille Anmeldung (prompt=none), mit der SilentAuth Tokens erneuert, wenn der
//   Refresh-Token abgelaufen ist.
import { router } from 'expo-router'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { StyleSheet, View } from 'react-native'
import { WebView, type WebViewNavigation } from 'react-native-webview'
import { aadstsOf, sameRedirect as isRedirect, TEAMS_WEB_REDIRECT_URIS, type AuthorizeResult } from '@main/engine/silent-auth'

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

export interface SignInRequest {
  id: number
  url: string
  redirectUri: string
}

// Die laufende Anmeldung im sichtbaren Fenster, für app/microsoft-sign-in.tsx
export function useSignInRequest(): SignInRequest | undefined {
  useRequests()
  return interactive
}

// Weiterleitung an die Redirect-URI erreicht (location) oder Fenster geschlossen (undefined)
export function finishSignIn(id: number, location: string | undefined): void {
  if (interactive?.id === id) finish(interactive, location ? { location } : undefined)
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
  const open = !!interactive
  interactive?.resolve(undefined)
  return new Promise((resolve) => {
    interactive = { id: nextId++, url, redirectUri, interactive: true, resolve: (r) => resolve(r && 'location' in r ? r.location : undefined) }
    changed()
    // Ist das Fenster schon offen, zeigt es die neue Anmeldung
    if (!open) router.push('/microsoft-sign-in')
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

// Einmal im Rahmen der App: die unsichtbaren WebViews der stillen Anmeldungen
export function AuthWebViews() {
  useRequests()
  if (!silent.length) return null
  return (
    <View pointerEvents="none" style={styles.hiddenHost}>
      <SilentView key={silent[0].id} request={silent[0]} />
    </View>
  )
}

const styles = StyleSheet.create({
  hiddenHost: { position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden' },
  hidden: { width: 1, height: 1 }
})
