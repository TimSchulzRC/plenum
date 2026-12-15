// Vermittlung für die iPhone-App: Die App fragt, ein Gerät mit Plenum antwortet. Microsoft-Anmeldungen
// bleiben auf dem Gerät, der Server sieht Aufruf und Ergebnis nur, bis die App es gelesen hat.
//
// 1. Die App ruft `request` auf. Der Server sucht ein erreichbares Gerät, das die Schnittstelle kann und das
//    Konto angemeldet hat (Headless-Instanzen zuerst), und legt den Aufruf in phoneCalls an.
// 2. Das Gerät hat `pending` abonniert, übernimmt den Aufruf mit `claim` (atomar), führt ihn aus
//    (src/main/phone/) und schreibt das Ergebnis mit `finish` zurück, große in den Dateispeicher.
// 3. Die App hat `result` abonniert, liest das Ergebnis und löscht den Aufruf mit `ack`.
// 4. Übernimmt das Gerät nicht innerhalb von PHONE_CLAIM_MS, geht der Aufruf an das nächste (`checkClaim`).
//    Nach PHONE_CALL_MS gibt `expire` auf. Was liegen bleibt, räumt der Cron weg.
//
// Lebenszeichen und Schalter „Dieses Gerät beantwortet Aufrufe“ teilen sich die Felder mit dem
// MCP-Vermittler (devices.mcpAnswers, mcpSeenAt), `announce` hier setzt sie mit.
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from './_generated/server'
import { checkText, requireUser, userId } from './lib'
import { INLINE_RESULT_BYTES, MAX_RESULT_BYTES, STALE_MS } from './mcpRelayLib'
import { PHONE_CALL_MS, PHONE_CLAIM_MS, PHONE_MAX_TRIES, pickPhoneDevice } from './phoneLib'
import { MAX_PHONE_ARGS_BYTES, PHONE_API_VERSION, isPhoneMethod } from '../src/shared/phone/api'

const MAX_DEVICES = 50
const MAX_ACCOUNTS = 100
// Ergebnisse bis 800 KB je Zeile: so viele je Lauf bleiben unter den Lesegrenzen einer Transaktion
const BATCH = 8

const bytes = (s: string) => new TextEncoder().encode(s).length

async function userDevices(ctx: QueryCtx | MutationCtx, user: string) {
  return await ctx.db
    .query('devices')
    .withIndex('by_user_mcp_seen', (q) => q.eq('userId', user))
    .order('desc')
    .take(MAX_DEVICES)
}

async function deleteCall(ctx: MutationCtx, call: Doc<'phoneCalls'>): Promise<void> {
  if (call.file && (await ctx.db.system.get('_storage', call.file))) await ctx.storage.delete(call.file)
  await ctx.db.delete(call._id)
}

async function ownCall(ctx: QueryCtx | MutationCtx, user: string, callId: Id<'phoneCalls'>) {
  const call = await ctx.db.get(callId)
  return call && call.userId === user ? call : null
}

// ---------- Für die App ----------

// Geräte, die der App antworten können, mit Konten und letztem Lebenszeichen. Ob eins erreichbar ist,
// rechnet die App mit ihrer Uhr aus (wie mcpRelay:devices).
export const devices = query({
  args: {},
  handler: async (ctx) => {
    const user = await userId(ctx)
    if (!user) return null
    return (await userDevices(ctx, user))
      .filter((d) => (d.phoneApi ?? 0) > 0)
      .map((d) => ({
        deviceId: d.deviceId,
        name: d.name,
        platform: d.platform,
        headless: !!d.headless,
        answers: d.mcpAnswers === true,
        seenAt: d.mcpSeenAt ?? 0,
        api: d.phoneApi ?? 0,
        accounts: d.relayAccounts ?? []
      }))
  }
})

export const request = mutation({
  args: { phoneId: v.string(), method: v.string(), account: v.optional(v.string()), args: v.string() },
  handler: async (ctx, a) => {
    const user = await requireUser(ctx)
    checkText(a.phoneId, 100, 'phoneId')
    if (!isPhoneMethod(a.method)) throw new ConvexError('invalid-method')
    if (a.account !== undefined) checkText(a.account, 300, 'account')
    if (bytes(a.args) > MAX_PHONE_ARGS_BYTES) throw new ConvexError('args-too-large')
    const device = pickPhoneDevice(await userDevices(ctx, user), Date.now(), PHONE_API_VERSION, a.account)
    if (!device) return { status: 'none' as const }
    const now = Date.now()
    const callId = await ctx.db.insert('phoneCalls', {
      userId: user,
      phoneId: a.phoneId,
      deviceId: device.deviceId,
      deviceName: device.name,
      assignedAt: now,
      tried: [device.deviceId],
      status: 'pending',
      method: a.method,
      account: a.account,
      args: a.args
    })
    await ctx.scheduler.runAfter(PHONE_CLAIM_MS, internal.phone.checkClaim, { callId })
    await ctx.scheduler.runAfter(PHONE_CALL_MS, internal.phone.expire, { callId })
    return { status: 'queued' as const, callId }
  }
})

// Stand eines Aufrufs. Die App abonniert ihn und liest das Ergebnis, sobald status 'done' ist.
export const result = query({
  args: { callId: v.id('phoneCalls') },
  handler: async (ctx, { callId }) => {
    const user = await userId(ctx)
    if (!user) return null
    const call = await ownCall(ctx, user, callId)
    if (!call) return { status: 'gone' as const }
    if (call.status === 'done') {
      const url = call.file ? await ctx.storage.getUrl(call.file) : null
      return { status: 'done' as const, result: call.result, url: url ?? undefined, device: call.deviceName }
    }
    if (call.status === 'error') return { status: 'error' as const, error: call.error ?? { code: 'failed', message: '' }, device: call.deviceName }
    return { status: call.status, device: call.deviceName }
  }
})

// Gelesen oder nicht mehr gebraucht: Aufruf, Ergebnis und Datei sofort weg
export const ack = mutation({
  args: { callId: v.id('phoneCalls') },
  handler: async (ctx, { callId }) => {
    const user = await requireUser(ctx)
    const call = await ownCall(ctx, user, callId)
    if (call) await deleteCall(ctx, call)
  }
})

// ---------- Für das Gerät ----------

// Lebenszeichen mit Schalter, Version der Schnittstelle und angemeldeten Konten. Beim Verbinden, bei jeder
// Änderung und alle HEARTBEAT_MS. Ersetzt mcpRelay:announce, setzt dieselben Felder.
export const announce = mutation({
  args: { deviceId: v.string(), answers: v.boolean(), headless: v.boolean(), api: v.number(), accounts: v.array(v.string()) },
  handler: async (ctx, a) => {
    const user = await requireUser(ctx)
    if (a.accounts.length > MAX_ACCOUNTS) throw new ConvexError('too-many-accounts')
    const device = await ctx.db
      .query('devices')
      .withIndex('by_user_device', (q) => q.eq('userId', user).eq('deviceId', a.deviceId))
      .unique()
    if (!device) throw new ConvexError('unknown-device')
    await ctx.db.patch(device._id, {
      mcpAnswers: a.answers,
      headless: a.headless,
      mcpSeenAt: a.answers ? Date.now() : 0,
      phoneApi: a.api,
      relayAccounts: a.accounts.map((k) => k.slice(0, 300))
    })
  }
})

// Aufrufe, die auf dieses Gerät warten
export const pending = query({
  args: { deviceId: v.string() },
  handler: async (ctx, { deviceId }) => {
    const user = await userId(ctx)
    if (!user) return []
    const calls = await ctx.db
      .query('phoneCalls')
      .withIndex('by_device_status', (q) => q.eq('userId', user).eq('deviceId', deviceId).eq('status', 'pending'))
      .take(20)
    return calls.map((c) => c._id)
  }
})

// Übernimmt einen Aufruf. Nur einmal: Ein zweiter Versuch oder ein anderes Gerät bekommt null.
export const claim = mutation({
  args: { callId: v.id('phoneCalls'), deviceId: v.string() },
  handler: async (ctx, { callId, deviceId }) => {
    const user = await requireUser(ctx)
    const call = await ownCall(ctx, user, callId)
    if (!call || call.deviceId !== deviceId || call.status !== 'pending') return null
    await ctx.db.patch(callId, { status: 'running' })
    return { method: call.method, account: call.account, args: call.args }
  }
})

// Ergebnis oder Fehler speichern, wenn der Aufruf noch läuft und diesem Gerät gehört, sonst false
// (abgelaufen, die App hat aufgegeben). Große Ergebnisse landen im Dateispeicher.
export const finish = mutation({
  args: {
    callId: v.id('phoneCalls'),
    deviceId: v.string(),
    result: v.optional(v.string()),
    error: v.optional(v.object({ code: v.string(), message: v.string() }))
  },
  handler: async (ctx, a) => {
    const user = await requireUser(ctx)
    if ((a.result === undefined) === (a.error === undefined)) throw new ConvexError('invalid-result')
    const call = await ownCall(ctx, user, a.callId)
    if (!call || call.deviceId !== a.deviceId || call.status !== 'running') return false
    if (a.error) {
      await ctx.db.patch(a.callId, { status: 'error', error: { code: a.error.code.slice(0, 40), message: a.error.message.slice(0, 1000) } })
      return true
    }
    const blob = new Blob([a.result as string], { type: 'application/json' })
    if (blob.size > MAX_RESULT_BYTES) throw new ConvexError('result-too-large')
    if (blob.size > INLINE_RESULT_BYTES) {
      const file = await ctx.storage.store(blob)
      await ctx.db.patch(a.callId, { status: 'done', file, args: '' })
    } else {
      await ctx.db.patch(a.callId, { status: 'done', result: a.result, args: '' })
    }
    return true
  }
})

// ---------- Intern ----------

// Das Gerät hat nicht rechtzeitig übernommen: Es gilt als nicht erreichbar, bis es sich wieder meldet
// (hat es sich seit der Zuweisung gemeldet, etwa nach einem Verbindungsabbruch, bleibt es erreichbar), und
// der Aufruf geht an das nächste Gerät mit dem Konto.
export const checkClaim = internalMutation({
  args: { callId: v.id('phoneCalls') },
  handler: async (ctx, { callId }) => {
    const call = await ctx.db.get(callId)
    if (!call || call.status !== 'pending') return
    const devices = await userDevices(ctx, call.userId)
    const silent = devices.find((d) => d.deviceId === call.deviceId)
    if (silent?.mcpSeenAt && silent.mcpSeenAt < call.assignedAt) await ctx.db.patch(silent._id, { mcpSeenAt: 0 })
    const next = call.tried.length < PHONE_MAX_TRIES ? pickPhoneDevice(devices, Date.now(), PHONE_API_VERSION, call.account, call.tried) : undefined
    if (!next) {
      await ctx.db.patch(callId, {
        status: 'error',
        error: { code: 'no-device', message: `Plenum auf „${call.deviceName}“ hat den Aufruf nicht angenommen.` }
      })
      return
    }
    await ctx.db.patch(callId, { deviceId: next.deviceId, deviceName: next.name, assignedAt: Date.now(), tried: [...call.tried, next.deviceId] })
    await ctx.scheduler.runAfter(PHONE_CLAIM_MS, internal.phone.checkClaim, { callId })
  }
})

export const expire = internalMutation({
  args: { callId: v.id('phoneCalls') },
  handler: async (ctx, { callId }) => {
    const call = await ctx.db.get(callId)
    if (!call || call.status === 'done' || call.status === 'error') return
    await ctx.db.patch(callId, {
      status: 'error',
      error: { code: 'timeout', message: `Plenum auf „${call.deviceName}“ hat nicht innerhalb von ${PHONE_CALL_MS / 1000} Sekunden geantwortet.` }
    })
  }
})

// Cron: Aufrufe, deren Ergebnis die App nie abgeholt hat (beendet, offline)
export const cleanup = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - STALE_MS
    const calls = await ctx.db
      .query('phoneCalls')
      .withIndex('by_creation_time', (q) => q.lt('_creationTime', cutoff))
      .take(BATCH)
    for (const c of calls) await deleteCall(ctx, c)
    if (calls.length === BATCH) await ctx.scheduler.runAfter(0, internal.phone.cleanup, {})
  }
})
