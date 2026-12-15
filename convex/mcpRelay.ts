// MCP von überall: Der Server vermittelt zwischen einem MCP-Client irgendwo (claude.ai, Claude am Handy,
// Claude Code auf einem anderen Rechner) und einer laufenden Plenum-Instanz desselben Plenum-Kontos.
// Microsoft-Anmeldungen und Tokens bleiben auf dem Gerät, der Server sieht nur Aufrufe und Ergebnisse.
//
// 1. Der Client schickt eine JSON-RPC-Anfrage an /mcp/<geheimnis> (oder /mcp mit Bearer), siehe mcpHttp.ts.
// 2. Die HTTP-Aktion legt einen Aufruf in mcpCalls an, für ein erreichbares Gerät mit eingeschaltetem
//    Schalter (Headless-Instanzen zuerst).
// 3. Das Gerät hat `pending` abonniert, übernimmt den Aufruf mit `claim` (atomar), führt ihn über seinen
//    lokalen MCP aus und schreibt das Ergebnis mit `finish` zurück, große über `storeResult` in den
//    Dateispeicher.
// 4. Die HTTP-Aktion wartet darauf, antwortet und löscht Aufruf, Ergebnis und Datei. Was liegen bleibt,
//    räumt der Cron weg.
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from './_generated/server'
import { requireUser, userId } from './lib'
import { INLINE_RESULT_BYTES, MAX_RESULT_BYTES, STALE_MS, isSecretHash, pickDevice, secretId } from './mcpRelayLib'

const MAX_DEVICES = 50
const BATCH = 200

const byteLength = (s: string) => new TextEncoder().encode(s).length

async function remoteRow(ctx: QueryCtx | MutationCtx, user: string) {
  return await ctx.db
    .query('mcpRemote')
    .withIndex('by_user', (q) => q.eq('userId', user))
    .unique()
}

async function userDevices(ctx: QueryCtx | MutationCtx, user: string) {
  return await ctx.db
    .query('devices')
    .withIndex('by_user_device', (q) => q.eq('userId', user))
    .take(MAX_DEVICES)
}

async function deleteCall(ctx: MutationCtx, callId: Id<'mcpCalls'>): Promise<void> {
  const results = await ctx.db
    .query('mcpResults')
    .withIndex('by_call', (q) => q.eq('callId', callId))
    .take(10)
  for (const r of results) await deleteResult(ctx, r)
  if (await ctx.db.get(callId)) await ctx.db.delete(callId)
}

async function deleteResult(ctx: MutationCtx, r: { _id: Id<'mcpResults'>; file?: Id<'_storage'> }): Promise<void> {
  if (r.file) {
    // Schon weg (zweiter Aufräumer): kein Fehler
    await ctx.storage.delete(r.file).catch(() => undefined)
  }
  await ctx.db.delete(r._id)
}

// ---------- Für die App (angemeldet) ----------

// Ist die Adresse an, und welches Geheimnis gilt (nur die Kennung)? Ändert sich selten, deshalb abonniert
// jedes angemeldete Gerät sie. Lebenszeichen der Geräte stehen bewusst nicht drin.
export const config = query({
  args: {},
  handler: async (ctx) => {
    const user = await userId(ctx)
    if (!user) return null
    const row = await remoteRow(ctx, user)
    return { enabled: !!row?.enabled, secretId: row ? secretId(row.secretHash) : null }
  }
})

// Geräte mit Schalter und letztem Lebenszeichen, für die Einstellungen. Ob eins erreichbar ist, rechnet
// die App mit ihrer Uhr aus (eine Abfrage mit Date.now() würde nicht neu laufen, wenn die Zeit vergeht).
export const devices = query({
  args: {},
  handler: async (ctx) => {
    const user = await userId(ctx)
    if (!user) return null
    return (await userDevices(ctx, user)).map((d) => ({
      deviceId: d.deviceId,
      name: d.name,
      platform: d.platform,
      headless: !!d.headless,
      answers: d.mcpAnswers === true,
      seenAt: d.mcpSeenAt ?? 0
    }))
  }
})

// Neues Geheimnis (einschalten oder neu erzeugen). Das Gerät schickt nur den Hash, das Geheimnis
// verlässt es nur in der Adresse, die der Nutzer kopiert.
export const setSecret = mutation({
  args: { hash: v.string() },
  handler: async (ctx, { hash }) => {
    const user = await requireUser(ctx)
    if (!isSecretHash(hash)) throw new ConvexError('invalid-hash')
    const row = await remoteRow(ctx, user)
    const now = Date.now()
    if (row) await ctx.db.patch(row._id, { secretHash: hash, enabled: true, changedAt: now })
    else await ctx.db.insert('mcpRemote', { userId: user, secretHash: hash, enabled: true, changedAt: now })
    return { secretId: secretId(hash) }
  }
})

// An oder aus. Aus heißt: Die Adresse antwortet mit 404, das Geheimnis bleibt für das Wiedereinschalten.
export const setEnabled = mutation({
  args: { enabled: v.boolean() },
  handler: async (ctx, { enabled }) => {
    const user = await requireUser(ctx)
    const row = await remoteRow(ctx, user)
    if (!row) {
      if (enabled) throw new ConvexError('no-secret')
      return
    }
    await ctx.db.patch(row._id, { enabled, changedAt: Date.now() })
  }
})

// Schalter des Geräts und Lebenszeichen, beim Verbinden, bei jeder Änderung und alle HEARTBEAT_MS
export const announce = mutation({
  args: { deviceId: v.string(), answers: v.boolean(), headless: v.boolean() },
  handler: async (ctx, a) => {
    const user = await requireUser(ctx)
    const device = await ctx.db
      .query('devices')
      .withIndex('by_user_device', (q) => q.eq('userId', user).eq('deviceId', a.deviceId))
      .unique()
    if (!device) throw new ConvexError('unknown-device')
    await ctx.db.patch(device._id, { mcpAnswers: a.answers, headless: a.headless, mcpSeenAt: a.answers ? Date.now() : 0 })
  }
})

// Aufrufe, die auf dieses Gerät warten
export const pending = query({
  args: { deviceId: v.string() },
  handler: async (ctx, { deviceId }) => {
    const user = await userId(ctx)
    if (!user) return []
    const calls = await ctx.db
      .query('mcpCalls')
      .withIndex('by_device_status', (q) => q.eq('userId', user).eq('deviceId', deviceId).eq('status', 'pending'))
      .take(20)
    return calls.map((c) => c._id)
  }
})

// Übernimmt einen Aufruf. Nur einmal: Ein zweiter Versuch oder ein anderes Gerät bekommt null.
export const claim = mutation({
  args: { callId: v.id('mcpCalls'), deviceId: v.string() },
  handler: async (ctx, { callId, deviceId }) => {
    const user = await requireUser(ctx)
    const call = await ctx.db.get(callId)
    if (!call || call.userId !== user || call.deviceId !== deviceId || call.status !== 'pending') return null
    await ctx.db.patch(callId, { status: 'running', claimedAt: Date.now() })
    return { body: call.body, client: call.client }
  }
})

interface ResultArgs {
  callId: Id<'mcpCalls'>
  deviceId: string
  body?: string
  file?: Id<'_storage'>
  empty?: boolean
}

// Ergebnis speichern, wenn der Aufruf noch läuft und diesem Gerät gehört. Sonst (abgelaufen, schon
// beantwortet) false, eine Datei dazu wird gelöscht.
async function saveResult(ctx: MutationCtx, user: string, a: ResultArgs): Promise<boolean> {
  const call = await ctx.db.get(a.callId)
  const existing = call
    ? await ctx.db
        .query('mcpResults')
        .withIndex('by_call', (q) => q.eq('callId', a.callId))
        .first()
    : null
  if (!call || call.userId !== user || call.deviceId !== a.deviceId || call.status !== 'running' || existing) {
    if (a.file) await ctx.storage.delete(a.file).catch(() => undefined)
    return false
  }
  await ctx.db.insert('mcpResults', { callId: a.callId, userId: user, body: a.body, file: a.file, empty: a.empty })
  return true
}

export const finish = mutation({
  args: { callId: v.id('mcpCalls'), deviceId: v.string(), body: v.optional(v.string()), empty: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const user = await requireUser(ctx)
    if ((a.body === undefined) === !a.empty) throw new ConvexError('invalid-result')
    if (a.body !== undefined && byteLength(a.body) > INLINE_RESULT_BYTES) throw new ConvexError('result-too-large')
    return await saveResult(ctx, user, a)
  }
})

// Große Ergebnisse: Der Server legt sie selbst in den Dateispeicher, so gehört jede Datei zu einem Aufruf
export const storeResult = action({
  args: { callId: v.id('mcpCalls'), deviceId: v.string(), body: v.string() },
  handler: async (ctx, a): Promise<boolean> => {
    const user = (await ctx.auth.getUserIdentity())?.subject
    if (!user) throw new ConvexError('unauthenticated')
    if (byteLength(a.body) > MAX_RESULT_BYTES) throw new ConvexError('result-too-large')
    const open: boolean = await ctx.runQuery(internal.mcpRelay.isRunning, { callId: a.callId, deviceId: a.deviceId, userId: user })
    if (!open) return false
    const file = await ctx.storage.store(new Blob([a.body], { type: 'application/json' }))
    return await ctx.runMutation(internal.mcpRelay.saveFile, { callId: a.callId, deviceId: a.deviceId, userId: user, file })
  }
})

export const isRunning = internalQuery({
  args: { callId: v.id('mcpCalls'), deviceId: v.string(), userId: v.string() },
  handler: async (ctx, a) => {
    const call = await ctx.db.get(a.callId)
    return !!call && call.userId === a.userId && call.deviceId === a.deviceId && call.status === 'running'
  }
})

export const saveFile = internalMutation({
  args: { callId: v.id('mcpCalls'), deviceId: v.string(), userId: v.string(), file: v.id('_storage') },
  handler: async (ctx, a) => await saveResult(ctx, a.userId, { callId: a.callId, deviceId: a.deviceId, file: a.file })
})

// ---------- Für die HTTP-Aktion (mcpHttp.ts) ----------

export const resolve = internalQuery({
  args: { hash: v.string() },
  handler: async (ctx, { hash }) => {
    const row = await ctx.db
      .query('mcpRemote')
      .withIndex('by_hash', (q) => q.eq('secretHash', hash))
      .first()
    return row?.enabled ? { userId: row.userId } : null
  }
})

const clientInfo = v.object({
  sessionId: v.optional(v.string()),
  userAgent: v.optional(v.string()),
  vendorClient: v.optional(v.string()),
  protocolVersion: v.optional(v.string())
})

export const enqueue = internalMutation({
  args: { userId: v.string(), body: v.string(), client: clientInfo },
  handler: async (ctx, a) => {
    const device = pickDevice(await userDevices(ctx, a.userId), Date.now())
    if (!device) return null
    const callId = await ctx.db.insert('mcpCalls', { userId: a.userId, deviceId: device.deviceId, status: 'pending', body: a.body, client: a.client })
    return { callId, deviceId: device.deviceId, name: device.name }
  }
})

// Das Gerät hat den Aufruf nicht rechtzeitig übernommen: Es gilt als nicht erreichbar, bis es sich
// wieder meldet, und der Aufruf geht an das nächste.
export const retarget = internalMutation({
  args: { callId: v.id('mcpCalls'), exclude: v.array(v.string()) },
  handler: async (ctx, { callId, exclude }) => {
    const call = await ctx.db.get(callId)
    if (!call) return { status: 'gone' as const }
    if (call.status !== 'pending') return { status: 'running' as const }
    const devices = await userDevices(ctx, call.userId)
    const silent = devices.find((d) => d.deviceId === call.deviceId)
    if (silent?.mcpSeenAt) await ctx.db.patch(silent._id, { mcpSeenAt: 0 })
    const next = pickDevice(devices, Date.now(), [...exclude, call.deviceId])
    if (!next) return { status: 'none' as const }
    await ctx.db.patch(callId, { deviceId: next.deviceId })
    return { status: 'moved' as const, deviceId: next.deviceId, name: next.name }
  }
})

export const poll = internalQuery({
  args: { callId: v.id('mcpCalls') },
  handler: async (ctx, { callId }) => {
    const call = await ctx.db.get(callId)
    if (!call) return { status: 'gone' as const }
    const result = await ctx.db
      .query('mcpResults')
      .withIndex('by_call', (q) => q.eq('callId', callId))
      .first()
    if (result) return { status: 'done' as const, body: result.body, file: result.file, empty: !!result.empty }
    return { status: call.status }
  }
})

// Erledigt: Aufruf, Ergebnis und Datei sofort weg
export const drop = internalMutation({
  args: { callId: v.id('mcpCalls') },
  handler: async (ctx, { callId }) => {
    await deleteCall(ctx, callId)
  }
})

// Cron: Aufrufe und Ergebnisse, die liegen geblieben sind (HTTP-Aktion abgebrochen)
export const cleanup = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - STALE_MS
    const calls = await ctx.db
      .query('mcpCalls')
      .withIndex('by_creation_time', (q) => q.lt('_creationTime', cutoff))
      .take(BATCH)
    for (const c of calls) await deleteCall(ctx, c._id)
    const results = await ctx.db
      .query('mcpResults')
      .withIndex('by_creation_time', (q) => q.lt('_creationTime', cutoff))
      .take(BATCH)
    for (const r of results) await deleteResult(ctx, r)
    if (calls.length === BATCH || results.length === BATCH) await ctx.scheduler.runAfter(0, internal.mcpRelay.cleanup, {})
  }
})
