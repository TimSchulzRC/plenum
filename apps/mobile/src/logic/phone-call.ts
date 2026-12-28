// Ein Aufruf an ein Gerät mit Plenum über den Server (convex/phone.ts): anlegen, auf das Ergebnis warten,
// große Ergebnisse aus dem Dateispeicher holen und den Aufruf in jedem Fall wieder löschen.
// Ohne Convex und React Native: Die Verbindung kommt als Transport herein (test/mobile-phone-call.test.ts).
import type { PhoneArgs, PhoneErrorCode, PhoneMethod, PhoneResult } from '@shared/phone/api'

export type CallState =
  | { status: 'pending' | 'running'; device?: string }
  | { status: 'done'; result?: string; url?: string; device?: string }
  | { status: 'error'; error: { code: string; message: string }; device?: string }
  | { status: 'gone' }

export interface PhoneTransport {
  request(a: { phoneId: string; method: string; account?: string; args: string }): Promise<{ status: 'queued'; callId: string } | { status: 'none' }>
  // Ruft cb bei jeder Änderung auf, undefined solange der Server noch nichts geliefert hat, null ohne Anmeldung
  watch(callId: string, cb: (state: CallState | null | undefined) => void): () => void
  ack(callId: string): Promise<void>
  fetchText(url: string): Promise<string>
}

const CODES: readonly PhoneErrorCode[] = ['no-device', 'timeout', 'account-unavailable', 'invalid', 'not-found', 'too-large', 'failed']

export class PhoneCallError extends Error {
  readonly code: PhoneErrorCode

  constructor(code: string, message: string) {
    super(message)
    this.name = 'PhoneCallError'
    this.code = (CODES as readonly string[]).includes(code) ? (code as PhoneErrorCode) : 'failed'
  }
}

// Der Server gibt nach 60 Sekunden auf, die App wartet etwas länger auf seine Meldung
export const CALL_TIMEOUT_MS = 65_000

export async function callPhone<M extends PhoneMethod>(
  transport: PhoneTransport,
  phoneId: string,
  method: M,
  args: PhoneArgs<M>,
  timeoutMs = CALL_TIMEOUT_MS
): Promise<PhoneResult<M>> {
  const account = (args as { account?: string }).account
  const queued = await transport.request({ phoneId, method, account, args: JSON.stringify(args) })
  if (queued.status === 'none') throw new PhoneCallError('no-device', '')
  const callId = queued.callId
  try {
    const state = await new Promise<CallState>((resolve, reject) => {
      let stop: (() => void) | undefined
      let settled = false
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        // watch kann cb noch vor seiner Rückgabe aufrufen
        queueMicrotask(() => stop?.())
        fn()
      }
      const timer = setTimeout(() => finish(() => reject(new PhoneCallError('timeout', ''))), timeoutMs)
      stop = transport.watch(callId, (s) => {
        if (s === null) finish(() => reject(new PhoneCallError('failed', 'signed-out')))
        else if (s && (s.status === 'done' || s.status === 'error' || s.status === 'gone')) finish(() => resolve(s))
      })
    })
    if (state.status === 'gone') throw new PhoneCallError('failed', 'gone')
    if (state.status === 'error') throw new PhoneCallError(state.error.code, state.error.message)
    if (state.status !== 'done') throw new PhoneCallError('failed', '')
    const text = state.url ? await transport.fetchText(state.url) : state.result
    return (text === undefined || text === '' ? null : JSON.parse(text)) as PhoneResult<M>
  } finally {
    transport.ack(callId).catch(() => undefined)
  }
}

export function errorCode(e: unknown): PhoneErrorCode | 'offline' {
  if (e instanceof PhoneCallError) return e.code
  return 'offline'
}
