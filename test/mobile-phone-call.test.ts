import assert from 'node:assert/strict'
import { test } from 'node:test'
import { callPhone, errorCode, PhoneCallError, type CallState, type PhoneTransport } from '../apps/mobile/src/logic/phone-call.ts'

function transport(states: (CallState | null | undefined)[], opts: { none?: boolean; files?: Record<string, string> } = {}) {
  const acks: string[] = []
  const requests: unknown[] = []
  const t: PhoneTransport = {
    async request(a) {
      requests.push(a)
      return opts.none ? { status: 'none' } : { status: 'queued', callId: 'call-1' }
    },
    watch(_id, cb) {
      let stopped = false
      void (async () => {
        for (const s of states) {
          await new Promise((r) => setTimeout(r, 1))
          if (!stopped) cb(s)
        }
      })()
      return () => {
        stopped = true
      }
    },
    async ack(id) {
      acks.push(id)
    },
    async fetchText(url) {
      return opts.files?.[url] ?? ''
    }
  }
  return { t, acks, requests }
}

test('Ergebnis direkt oder aus dem Dateispeicher, danach immer quittiert', async () => {
  const a = transport([undefined, { status: 'pending' }, { status: 'done', result: JSON.stringify([{ id: '1' }]) }])
  assert.deepEqual(await callPhone(a.t, 'phone-1', 'activity', { account: 'k' }), [{ id: '1' }])
  assert.deepEqual(a.acks, ['call-1'])
  assert.deepEqual(a.requests, [{ phoneId: 'phone-1', method: 'activity', account: 'k', args: '{"account":"k"}' }])

  const b = transport([{ status: 'done', url: 'https://files/1' }], { files: { 'https://files/1': '{"ok":true}' } })
  assert.deepEqual(await callPhone(b.t, 'p', 'mail', { account: 'k', messageId: 'm' }), { ok: true })

  const c = transport([{ status: 'done' }])
  assert.equal(await callPhone(c.t, 'p', 'markRead', { account: 'k', conversationId: 'c', messageId: 'm' }), null)
})

test('Fehler: kein Gerät, Fehlercode vom Gerät, abgemeldet, Zeitüberschreitung', async () => {
  await assert.rejects(callPhone(transport([], { none: true }).t, 'p', 'accounts', {}), (e) => errorCode(e) === 'no-device')
  const failed = transport([{ status: 'error', error: { code: 'account-unavailable', message: 'x' } }])
  await assert.rejects(callPhone(failed.t, 'p', 'chats', { account: 'k' }), (e) => errorCode(e) === 'account-unavailable')
  assert.deepEqual(failed.acks, ['call-1'])
  await assert.rejects(callPhone(transport([null]).t, 'p', 'chats', { account: 'k' }), (e) => e instanceof PhoneCallError && e.code === 'failed')
  const slow = transport([{ status: 'running' }])
  await assert.rejects(callPhone(slow.t, 'p', 'chats', { account: 'k' }, 20), (e) => errorCode(e) === 'timeout')
  assert.deepEqual(slow.acks, ['call-1'])
  assert.equal(errorCode(new Error('netz')), 'offline')
})
