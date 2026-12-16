// Die direkt angemeldeten Microsoft-Konten dieses iPhones: gespeichert im Schlüsselbund (nur die Angaben zum
// Konto, keine Tokens), beantworten die Aufrufe der App selbst (PhoneApi wie am Desktop, ohne Plenum-Server).
// Plenum-Konto und direkte Konten sind unabhängig: Abmelden vom einen lässt die anderen angemeldet.
import * as SecureStore from 'expo-secure-store'
import { useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import { defaultSignature, PhoneApi, PhoneFailure, teamsImage, teamsPhoto, type PhoneDeps } from '@main/phone/api'
import type { AccountRecord } from '@main/teams-account'
import type { PhoneAccount, PhoneArgs, PhoneMethod, PhoneResult } from '@shared/phone/api'
import { localAccounts } from '@shared/sync/accounts'
import type { MailSignatures } from '@shared/types'
import { PhoneCallError } from '../logic/phone-call'
import { DirectAccount } from './account'
import { authCrypto } from './crypto'
import { identify } from './identify'
import { log } from './log'
import { signOutWeb } from './web-auth'

const KEY = 'plenum.direct'

const accounts = new Map<string, DirectAccount>()
// Konto entfernt: Zwischenspeicher und Erinnerungen räumen ihre Einträge dazu weg (use-phone.ts, reminders.ts)
const removedHooks = new Set<(key: string) => void>()
const signatures = new Map<string, Promise<MailSignatures | undefined>>()
const listeners = new Set<() => void>()
let snapshot: PhoneAccount[] = []

function changed() {
  snapshot = api.accounts()
  for (const l of listeners) l()
}

function save() {
  const records = [...accounts.values()].map((a) => a.record)
  void SecureStore.setItemAsync(KEY, JSON.stringify(records)).catch((e: Error) => log.warn('Konten nicht gespeichert', e.message))
  changed()
}

function create(record: AccountRecord): DirectAccount {
  const account = new DirectAccount(record, { save, changed })
  accounts.set(record.id, account)
  account.begin()
  return account
}

// Kontoschlüssel wie bei Plenum Sync (ms:<adresse>), damit dasselbe Konto direkt und über ein Gerät eins bleibt
function locals() {
  return localAccounts(
    [...accounts.values()].map((a) => a.record),
    []
  )
}

const deps: PhoneDeps = {
  accounts: () => locals().map((a) => ({ key: a.key, localId: a.localId, kind: 'microsoft' as const })),
  microsoft: (id) => accounts.get(id),
  icloud: () => undefined,
  photo: async (id, mri) => {
    const a = accounts.get(id)
    return a ? teamsPhoto(a, mri) : null
  },
  amsImage: async (id, url) => {
    const a = accounts.get(id)
    return a ? teamsImage(a, url) : null
  },
  signature: async (id, reply) => {
    const a = accounts.get(id)
    if (!a) return undefined
    let sigs = signatures.get(id)
    if (!sigs) {
      sigs = a.getMailSignatures().catch((e: Error) => {
        log.warn('Signaturen nicht geladen', e.name)
        signatures.delete(id)
        return undefined
      })
      signatures.set(id, sigs)
    }
    return defaultSignature(await sigs, reply)
  },
  log
}

const api = new PhoneApi(deps)

// Beim Start der App: gespeicherte Konten laden und anmelden
export async function loadDirect(): Promise<void> {
  const raw = await SecureStore.getItemAsync(KEY).catch(() => null)
  if (raw) {
    try {
      for (const r of JSON.parse(raw) as AccountRecord[]) if (r?.id && !accounts.has(r.id)) create(r)
    } catch {
      // kaputter Eintrag: ohne Konten weiter
    }
  }
  changed()
}

AppState.addEventListener('change', (s) => {
  for (const a of accounts.values()) {
    if (s === 'active') a.resume()
    else if (s === 'background') a.pause()
  }
})

export function useDirectAccounts(): PhoneAccount[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => snapshot
  )
}

export function hasDirectAccounts(): boolean {
  return accounts.size > 0
}

export function isDirect(key: string | undefined): boolean {
  return !!key && locals().some((a) => a.key === key)
}

function byKey(key: string): DirectAccount | undefined {
  const local = locals().find((a) => a.key === key)
  return local ? accounts.get(local.localId) : undefined
}

export type AddResult = 'added' | 'exists' | 'cancelled'

// Neues Konto: Anmeldung im Fenster, danach holt das Konto seine Tokens still. Wirft, wenn Microsoft ablehnt.
export async function addMicrosoftAccount(): Promise<AddResult> {
  const id = await identify()
  if (!id) return 'cancelled'
  const existing = [...accounts.values()].find((a) => a.record.upn?.toLowerCase() === id.upn.toLowerCase())
  if (existing) {
    // Schon da: Die neue Anmeldung im Fenster gilt auch für dieses Konto
    existing.retry()
    return 'exists'
  }
  create({ id: authCrypto.randomUUID(), upn: id.upn, displayName: id.displayName, tenantId: id.tenantId, homeTenantId: id.tenantId, mri: `8:orgid:${id.oid}`, createdAt: Date.now() })
  save()
  return 'added'
}

// Microsoft will eine neue Anmeldung: im Fenster, für dieses Konto
export async function signInAgain(key: string): Promise<boolean> {
  return (await byKey(key)?.signIn()) ?? false
}

export function onDirectRemoved(hook: (key: string) => void): () => void {
  removedHooks.add(hook)
  return () => removedHooks.delete(hook)
}

// Konto von diesem iPhone entfernen, mit seinen geladenen Daten und Erinnerungen. Beim letzten auch die
// Anmeldung bei Microsoft in der WebView beenden.
export async function removeDirectAccount(key: string): Promise<void> {
  const a = byKey(key)
  if (!a) return
  a.destroy()
  accounts.delete(a.id)
  signatures.delete(a.id)
  save()
  for (const hook of removedHooks) hook(key)
  if (!accounts.size) await signOutWeb()
}

// Brauchen Postfach und Kalender (Tokens für Graph oder Outlook). Die kommen kurz nach denen für Teams, mit
// denen das Konto schon bereit ist: Gleich nach dem Anmelden darauf warten statt einen Fehler zu zeigen.
const MAIL_METHODS: ReadonlySet<PhoneMethod> = new Set<PhoneMethod>([
  'calendars',
  'calendar',
  'respondToEvent',
  'mailFolders',
  'mailList',
  'mail',
  'setMailRead',
  'setMailFlag',
  'archiveMail',
  'deleteMail',
  'sendMail'
])
const MAIL_WAIT_MS = 20_000

// Aufruf der App für ein direktes Konto, Fehler wie vom Plenum-Server (PhoneCallError)
export async function runDirect<M extends PhoneMethod>(method: M, args: PhoneArgs<M>): Promise<PhoneResult<M>> {
  const key = (args as { account?: string }).account
  const account = key ? byKey(key) : undefined
  if (account && account.engine.status !== 'ready') throw new PhoneCallError('account-unavailable', account.engine.statusDetail ?? '')
  if (account && MAIL_METHODS.has(method)) await account.engine.until(() => account.api.hasMailToken(), MAIL_WAIT_MS)
  try {
    return (await api.run(method, undefined, args)) as PhoneResult<M>
  } catch (e) {
    log.warn(`${method} ging nicht`, (e as Error).name, (e as Error).message)
    if (e instanceof PhoneFailure) throw new PhoneCallError(e.code, e.message)
    throw new PhoneCallError('failed', (e as Error).message)
  }
}
