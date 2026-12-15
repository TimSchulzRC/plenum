// Verbindung zum Plenum-Server (Convex) mit der Sitzung aus session.ts. Nach jeder Anmeldung meldet sich
// das iPhone mit me:hello als Gerät, wie die Electron-App, und prüft dabei die Version.
import * as Application from 'expo-application'
import * as Device from 'expo-device'
import { ConvexProviderWithAuth, ConvexReactClient, useConvexAuth } from 'convex/react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AppState } from 'react-native'
import { api } from '@convex/_generated/api'
import { AuthError } from '../logic/auth-client'
import { API_VERSION, convexToken, setMismatch, useSession } from './session'
import { installId } from './storage'

// Ein Client je Server-Adresse, außerhalb von React: Baut React den Baum neu auf (nach einem Fehler, beim
// Fast Refresh), bekommt er denselben offenen Client zurück. Geschlossen wird nur der alte bei einem neuen Server.
let current: { url: string; client: ConvexReactClient } | undefined

function clientFor(url: string): ConvexReactClient {
  if (current?.url === url) return current.client
  void current?.client.close()
  current = { url, client: new ConvexReactClient(url, { unsavedChangesWarning: false, skipConvexDeploymentUrlCheck: !url.includes('.convex.cloud') }) }
  return current.client
}

// Für Aufrufe außerhalb von React (phone.ts, push.ts)
export function convexClient(): ConvexReactClient | undefined {
  return current?.client
}

const RETRY_MS = 15_000

function useSessionAuth() {
  const session = useSession()
  const signedIn = session.status === 'signed-in'
  // Neuer Versuch nach einem Netzfehler: eine neue Funktion lässt den Client das Token neu holen
  const [attempt, setAttempt] = useState(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const fetchAccessToken = useCallback(async () => {
    try {
      return await convexToken()
    } catch (e) {
      if (e instanceof AuthError && (e.kind === 'network' || e.kind === 'server')) {
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS)
      }
      return null
    }
    // attempt gehört dazu: Jeder Versuch ist eine neue Funktion
  }, [attempt, signedIn])
  return useMemo(() => ({ isLoading: session.status === 'loading', isAuthenticated: signedIn, fetchAccessToken }), [session.status, signedIn, fetchAccessToken])
}

function Hello() {
  const { isAuthenticated } = useConvexAuth()
  useEffect(() => {
    const client = current?.client
    if (!isAuthenticated || !client) return
    const hello = () =>
      client
        .mutation(api.me.hello, {
          deviceId: installId(),
          name: Device.deviceName ?? Device.modelName ?? 'iPhone',
          platform: 'ios',
          appVersion: Application.nativeApplicationVersion ?? '0'
        })
        .then(({ apiVersion }) => setMismatch(apiVersion === API_VERSION ? undefined : apiVersion > API_VERSION ? 'app' : 'server'))
        .catch(() => undefined)
    void hello()
    // Bei jedem Wiederverbinden und wenn die App nach vorn kommt (Gerätename, Version)
    let wasConnected = true
    const offConn = client.subscribeToConnectionState((s) => {
      if (s.isWebSocketConnected && !wasConnected) void hello()
      wasConnected = s.isWebSocketConnected
    })
    const offApp = AppState.addEventListener('change', (s) => {
      if (s === 'active') void hello()
    })
    return () => {
      offConn()
      offApp.remove()
    }
  }, [isAuthenticated])
  return null
}

export function PlenumConvexProvider({ children }: { children: ReactNode }) {
  const session = useSession()
  // Auch abgemeldet: Der Client bleibt, damit Bildschirme beim Abmelden nicht ohne ihn dastehen
  const url = session.status === 'loading' ? undefined : session.server?.url
  const client = useMemo(() => (url ? clientFor(url) : undefined), [url])
  if (!client) return <>{children}</>
  return (
    <ConvexProviderWithAuth client={client} useAuth={useSessionAuth}>
      <Hello />
      {children}
    </ConvexProviderWithAuth>
  )
}
