// Aufrufe für ein Konto: direkt angemeldete beantwortet die App selbst (direct/store.ts), alle anderen ein Gerät
// mit Plenum über den verbundenen Convex-Client (Ablauf in logic/phone-call.ts).
import type { Id } from '@convex/_generated/dataModel'
import { api } from '@convex/_generated/api'
import type { PhoneArgs, PhoneMethod, PhoneResult } from '@shared/phone/api'
import { callPhone, PhoneCallError, type CallState, type PhoneTransport } from '../logic/phone-call'
import { isDirect, runDirect } from '../direct/store'
import { convexClient } from './convex'
import { installId } from './storage'

const transport: PhoneTransport = {
  request: async (a) => {
    const client = convexClient()
    if (!client) throw new PhoneCallError('failed', 'offline')
    const { account, ...rest } = a
    return await client.mutation(api.phone.request, account === undefined ? rest : { ...rest, account })
  },
  watch: (callId, cb) => {
    const client = convexClient()
    if (!client) {
      cb(null)
      return () => undefined
    }
    const watch = client.watchQuery(api.phone.result, { callId: callId as Id<'phoneCalls'> })
    const read = () => {
      try {
        cb(watch.localQueryResult() as CallState | null | undefined)
      } catch {
        cb({ status: 'gone' })
      }
    }
    const off = watch.onUpdate(read)
    read()
    return off
  },
  ack: async (callId) => {
    await convexClient()?.mutation(api.phone.ack, { callId: callId as Id<'phoneCalls'> })
  },
  fetchText: async (url) => {
    const res = await fetch(url)
    if (!res.ok) throw new PhoneCallError('failed', `HTTP ${res.status}`)
    return await res.text()
  }
}

// accounts fragt nur die Geräte, die direkten Konten liest useAccounts selbst
export function phone<M extends PhoneMethod>(method: M, args: PhoneArgs<M>): Promise<PhoneResult<M>> {
  if (method !== 'accounts' && isDirect((args as { account?: string }).account)) return runDirect(method, args)
  return callPhone(transport, installId(), method, args)
}
