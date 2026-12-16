// Verbindung zum Plenum-Server (Convex) mit der Sitzung aus session.ts. Nach jeder Anmeldung meldet sich
// das iPhone mit me:hello als Gerät, wie die Electron-App, und prüft mit server:info, ob der Server passt.
// Ohne Plenum-Konto (nur direkt angemeldete Microsoft-Konten) gibt es keinen Client: usePlenumQuery liefert dann nichts.
import * as Application from 'expo-application'
import * as Device from 'expo-device'
import { ConvexProviderWithAuth, ConvexReactClient, useConvexAuth } from 'convex/react'
import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from 'convex/server'
import { convexToJson, type Value } from 'convex/values'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AppState } from 'react-native'
import { api } from '@convex/_generated/api'
import { AuthError } from '../logic/auth-client'
import { convexToken, recheckServer, useSession } from './session'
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
      Promise.all([
        recheckServer(),
        client
          .mutation(api.me.hello, {
            deviceId: installId(),
            name: Device.deviceName ?? Device.modelName ?? 'iPhone',
            platform: 'ios',
            appVersion: Application.nativeApplicationVersion ?? '0'
          })
          .catch(() => undefined)
      ])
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

// Der Client, solange er angemeldet ist und der Server passt, sonst undefined
const Ready = createContext<ConvexReactClient | undefined>(undefined)

function ReadyProvider({ client, children }: { client: ConvexReactClient; children: ReactNode }) {
  const { isAuthenticated } = useConvexAuth()
  const session = useSession()
  const ready = isAuthenticated && session.status === 'signed-in' && !session.mismatch
  return <Ready.Provider value={ready ? client : undefined}>{children}</Ready.Provider>
}

// Ist die App beim Plenum-Konto angemeldet (und passt der Server)?
export function usePlenumReady(): boolean {
  return !!useContext(Ready)
}

const NOTHING = () => () => undefined

// Wie useQuery, aber ohne Plenum-Sitzung undefined statt eines Fehlers. Fehler des Servers wirft es wie
// useQuery beim Rendern (ErrorBoundary).
export function usePlenumQuery<Q extends FunctionReference<'query'>>(query: Q, args: FunctionArgs<Q> | 'skip'): FunctionReturnType<Q> | undefined {
  const client = useContext(Ready)
  // Wie bei useQuery: Name und Inhalt der Argumente zählen. api.x.y ist bei jedem Zugriff ein neues Objekt, und
  // ein neues Argument-Objekt mit demselben Inhalt soll keine neue Abfrage starten.
  const name = getFunctionName(query)
  const key = args === 'skip' ? 'skip' : JSON.stringify(convexToJson(args as Value))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const watch = useMemo(() => (client && args !== 'skip' ? client.watchQuery(query, args) : undefined), [client, name, key])
  const subscribe = useMemo(() => (watch ? (cb: () => void) => watch.onUpdate(cb) : NOTHING), [watch])
  const snapshot = useCallback(() => watch?.localQueryResult(), [watch])
  return useSyncExternalStore(subscribe, snapshot)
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
      <ReadyProvider client={client}>{children}</ReadyProvider>
    </ConvexProviderWithAuth>
  )
}
