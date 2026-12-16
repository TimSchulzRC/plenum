// Anmeldung am Plenum-Konto: Server, Sitzungstoken im Schlüsselbund und der Zustand, den die App zeigt.
// Abmelden löscht Sitzung, Zwischenspeicher, Erinnerungen und das Push-Token auf dem Server. Was zu direkt
// angemeldeten Microsoft-Konten gehört, bleibt.
import Constants from 'expo-constants'
import * as SecureStore from 'expo-secure-store'
import { ConvexHttpClient } from 'convex/browser'
import { useSyncExternalStore } from 'react'
import { api } from '@convex/_generated/api'
import { AuthClient, AuthError, normalizeServerUrl, siteUrlFor, type ServerEndpoints } from '../logic/auth-client'
import { serverMismatch, type Mismatch, type ServerInfo } from '../logic/server-check'
import { hasDirectAccounts } from '../direct/store'
import { clearCache, clearLocal } from './storage'

// Version der Server-Funktionen, die diese App versteht (API_VERSION in convex/lib.ts)
export const API_VERSION = 1

const SESSION_KEY = 'plenum.session'
// Lokale Einträge, die nur zum Plenum-Konto gehören
const PLENUM_LOCAL = ['syncedAccounts', 'pushToken', 'lastResponse']
const SERVER_KEY = 'plenum.server'

interface StoredSession {
  token: string
  userId: string
  email: string
}

export type SessionState =
  | { status: 'loading' }
  | { status: 'signed-out'; server?: ServerEndpoints; expired?: boolean }
  | { status: 'signed-in'; server: ServerEndpoints; email: string; userId: string; mismatch?: Mismatch }

const extra = (Constants.expoConfig?.extra ?? {}) as { serverUrl?: string; serverSiteUrl?: string; push?: boolean }

// Server aus dem Build, ohne Angabe keiner (dann nur „Anderer Server“)
export function builtInServer(): ServerEndpoints | undefined {
  const url = extra.serverUrl?.trim()
  if (!url) return undefined
  const siteUrl = extra.serverSiteUrl?.trim() || siteUrlFor(url)
  return siteUrl ? { url, siteUrl } : undefined
}

export const pushBuilt = extra.push !== false

let state: SessionState = { status: 'loading' }
let session: StoredSession | undefined
let auth: AuthClient | undefined
const listeners = new Set<() => void>()
const signOutHooks = new Set<() => Promise<void> | void>()

function set(next: SessionState) {
  state = next
  for (const l of listeners) l()
}

export function getSession(): SessionState {
  return state
}

export function useSession(): SessionState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => state
  )
}

async function storedServer(): Promise<ServerEndpoints | undefined> {
  const raw = await SecureStore.getItemAsync(SERVER_KEY)
  if (!raw) return builtInServer()
  try {
    const s = JSON.parse(raw) as ServerEndpoints
    return s.url && s.siteUrl ? s : builtInServer()
  } catch {
    return builtInServer()
  }
}

export async function loadSession(): Promise<void> {
  const server = await storedServer()
  const raw = await SecureStore.getItemAsync(SESSION_KEY)
  if (raw && server) {
    try {
      session = JSON.parse(raw) as StoredSession
      auth = new AuthClient(server)
      set({ status: 'signed-in', server, email: session.email, userId: session.userId })
      return
    } catch {
      // kaputter Eintrag: neu anmelden
    }
  }
  set({ status: 'signed-out', server })
}

// Server für die Anmeldung wählen (null: der aus dem Build)
export async function chooseServer(server: ServerEndpoints | null): Promise<void> {
  if (server) await SecureStore.setItemAsync(SERVER_KEY, JSON.stringify(server))
  else await SecureStore.deleteItemAsync(SERVER_KEY)
  set({ status: 'signed-out', server: server ?? builtInServer() })
}

export class VersionMismatch extends Error {
  readonly appTooOld: boolean

  constructor(info: ServerInfo, mismatch: Mismatch) {
    super(`API ${info.apiVersion}, App ${API_VERSION}, phone ${info.phone === true}`)
    this.appTooOld = mismatch === 'app'
  }
}

function serverInfo(url: string): Promise<ServerInfo> {
  return new ConvexHttpClient(url, { skipConvexDeploymentUrlCheck: !url.includes('.convex.cloud') }).query(api.server.info, {})
}

// „Anderer Server“: Die Site-Adresse (Anmeldung) nennt der Server selbst, bei Convex Cloud folgt sie aus der
// Adresse. undefined, wenn der Server keine nennt und sie sich nicht ableiten lässt.
export async function resolveServer(url: string): Promise<ServerEndpoints | undefined> {
  let info: ServerInfo
  try {
    info = await serverInfo(url)
  } catch (e) {
    throw new AuthError('network', (e as Error).message)
  }
  const siteUrl = (info.siteUrl && normalizeServerUrl(info.siteUrl)) || siteUrlFor(url)
  return siteUrl ? { url, siteUrl } : undefined
}

// Vor dem Anmelden: passende Version, und kann der Server Codes senden?
export async function checkServer(server: ServerEndpoints): Promise<void> {
  let info: ServerInfo
  try {
    info = await serverInfo(server.url)
  } catch (e) {
    throw new AuthError('network', (e as Error).message)
  }
  const mismatch = serverMismatch(info, API_VERSION)
  if (mismatch) throw new VersionMismatch(info, mismatch)
  if (info.mail === false) throw new AuthError('mail', 'mail-not-configured')
}

// Angemeldet: Passt der Server noch? Merkt sich das Ergebnis im Zustand. false, wenn er nicht antwortet.
export async function recheckServer(): Promise<boolean> {
  if (state.status !== 'signed-in') return false
  try {
    setMismatch(serverMismatch(await serverInfo(state.server.url), API_VERSION))
    return true
  } catch {
    return false
  }
}

export async function requestCode(server: ServerEndpoints, email: string): Promise<void> {
  await checkServer(server)
  await new AuthClient(server).requestCode(email)
}

export async function verifyCode(server: ServerEndpoints, email: string, code: string): Promise<void> {
  const client = new AuthClient(server)
  const s = await client.verifyCode(email, code)
  session = { token: s.token, userId: s.userId, email: s.email }
  auth = client
  await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session))
  await SecureStore.setItemAsync(SERVER_KEY, JSON.stringify(server))
  set({ status: 'signed-in', server, email: s.email, userId: s.userId })
}

// Für ConvexProviderWithAuth: JWT aus der Sitzung, null wenn sie nicht mehr gilt
export async function convexToken(): Promise<string | null> {
  if (!session || !auth) return null
  const token = await auth.convexToken(session.token)
  if (token === null) void endSession(true)
  return token
}

function setMismatch(mismatch: Mismatch | undefined): void {
  if (state.status === 'signed-in' && state.mismatch !== mismatch) set({ ...state, mismatch })
}

// Läuft vor dem Abmelden, solange die Verbindung noch angemeldet ist (Push-Token abmelden)
export function onSignOut(hook: () => Promise<void> | void): () => void {
  signOutHooks.add(hook)
  return () => signOutHooks.delete(hook)
}

async function endSession(expired: boolean): Promise<void> {
  const server = state.status === 'signed-in' ? state.server : undefined
  for (const hook of signOutHooks) await Promise.resolve(hook()).catch(() => undefined)
  const old = session
  const client = auth
  session = undefined
  auth = undefined
  await SecureStore.deleteItemAsync(SESSION_KEY)
  // Mit direkten Konten bleibt die App in Gebrauch: nur, was zum Plenum-Konto gehört (Zwischenspeicher und
  // Erinnerungen räumen die Hooks oben je Konto weg)
  if (hasDirectAccounts()) clearLocal(PLENUM_LOCAL)
  else {
    clearCache()
    clearLocal()
  }
  set({ status: 'signed-out', server, expired })
  if (old && client && !expired) await client.signOut(old.token).catch(() => undefined)
}

export function signOut(): Promise<void> {
  return endSession(false)
}
