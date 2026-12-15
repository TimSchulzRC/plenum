// MCP von überall: Der Server vermittelt zwischen einem MCP-Client irgendwo (claude.ai, Claude am Handy,
// Claude Code auf einem anderen Rechner) und einer laufenden Plenum-Instanz desselben Plenum-Kontos.
// Microsoft-Anmeldungen und Tokens bleiben auf dem Gerät, der Server sieht nur Aufrufe und Ergebnisse.
//
// 1. Der Client schickt eine JSON-RPC-Anfrage an /mcp/<geheimnis> (oder /mcp mit Bearer), siehe mcpHttp.ts.
// 2. Die HTTP-Aktion legt einen Aufruf in mcpCalls an, für ein erreichbares Gerät mit eingeschaltetem
//    Schalter (Headless-Instanzen zuerst).
// 3. Das Gerät hat `pending` abonniert, übernimmt den Aufruf mit `claim` (atomar), führt ihn über seinen
//    lokalen MCP aus und schreibt das Ergebnis mit `finish` zurück, große in den Dateispeicher.
// 4. Die HTTP-Aktion wartet darauf, antwortet und löscht Aufruf, Ergebnis und Datei. Was liegen bleibt,
//    räumt der Cron weg.
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from './_generated/server'
import { requireUser, userId } from './lib'
import { INLINE_RESULT_BYTES, MAX_RESULT_BYTES, STALE_MS, isSecretHash, pickDevice, secretId } from './mcpRelayLib'

const MAX_DEVICES = 50
// Aufrufe bis 512 KB und Ergebnisse bis 800 KB: 4 je Lauf bleiben sicher unter 16 MiB gelesenen Daten je Transaktion
const BATCH = 4

async function remoteRow(ctx: QueryCtx | MutationCtx, user: string) {
  return await ctx.db
    .query('mcpRemote')
    .withIndex('by_user', (q) => q.eq('userId', user))
    .unique()
}

// Die zuletzt gemeldeten zuerst. Jede neue Anmeldung bei Plenum Sync legt eine neue Zeile an, die alten bleiben.
async function userDevices(ctx: QueryCtx | MutationCtx, user: string) {
  return await ctx.db
    .query('devices')
    .withIndex('by_user_mcp_seen', (q) => q.eq('userId', user))
    .order('desc')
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
  // Datei und Zeile entstehen und verschwinden in derselben Transaktion. Fehlt die Datei trotzdem (im
  // Dashboard gelöscht), soll das den Cron nicht dauerhaft aufhalten.
  if (r.file && (await ctx.db.system.get('_storage', r.file))) await ctx.storage.delete(r.file)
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
    const row = await remoteRow(ctx, user)
    if (row && row.lastDeviceId !== deviceId) await ctx.db.patch(row._id, { lastDeviceId: deviceId })
    return { body: call.body, client: call.client }
  }
})

// Ergebnis speichern, wenn der Aufruf noch läuft und diesem Gerät gehört, sonst (abgelaufen, schon
// beantwortet) false. Große Ergebnisse landen im Dateispeicher, in derselben Transaktion wie die Zeile.
export const finish = mutation({
  args: { callId: v.id('mcpCalls'), deviceId: v.string(), body: v.optional(v.string()), empty: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const user = await requireUser(ctx)
    if ((a.body === undefined) === !a.empty) throw new ConvexError('invalid-result')
    const blob = a.body === undefined ? undefined : new Blob([a.body], { type: 'application/json' })
    if (blob && blob.size > MAX_RESULT_BYTES) throw new ConvexError('result-too-large')
    const call = await ctx.db.get(a.callId)
    if (!call || call.userId !== user || call.deviceId !== a.deviceId || call.status !== 'running') return false
    const existing = await ctx.db
      .query('mcpResults')
      .withIndex('by_call', (q) => q.eq('callId', a.callId))
      .first()
    if (existing) return false
    if (blob && blob.size > INLINE_RESULT_BYTES) {
      const file = await ctx.storage.store(blob)
      await ctx.db.insert('mcpResults', { callId: a.callId, userId: user, file })
    } else {
      await ctx.db.insert('mcpResults', { callId: a.callId, userId: user, body: a.body, empty: a.empty })
    }
    return true
  }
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

// Prüft das Geheimnis noch einmal: Zwischen resolve und hier kann die Adresse aus- oder neu erzeugt worden
// sein, etwa während ein Client den Inhalt langsam schickt.
export const enqueue = internalMutation({
  args: { hash: v.string(), body: v.string(), client: clientInfo },
  handler: async (ctx, a) => {
    const row = await ctx.db
      .query('mcpRemote')
      .withIndex('by_hash', (q) => q.eq('secretHash', a.hash))
      .first()
    if (!row?.enabled) return { status: 'denied' as const }
    const device = pickDevice(await userDevices(ctx, row.userId), Date.now(), [], row.lastDeviceId)
    if (!device) return { status: 'none' as const }
    const callId = await ctx.db.insert('mcpCalls', { userId: row.userId, deviceId: device.deviceId, assignedAt: Date.now(), status: 'pending', body: a.body, client: a.client })
    return { status: 'queued' as const, callId, deviceId: device.deviceId, name: device.name }
  }
})

// Das Gerät hat den Aufruf nicht rechtzeitig übernommen: Es gilt als nicht erreichbar, bis es sich
// wieder meldet, und der Aufruf geht an das nächste (move). Gibt es keins, ist der Aufruf in derselben
// Transaktion weg, damit ihn kein Gerät mehr spät übernimmt, während der Client schon den Fehler hat.
// Hat sich das Gerät seit der Zuweisung gemeldet, etwa nach einem Verbindungsabbruch, bleibt es erreichbar.
export const retarget = internalMutation({
  args: { callId: v.id('mcpCalls'), exclude: v.array(v.string()), move: v.boolean() },
  handler: async (ctx, { callId, exclude, move }) => {
    const call = await ctx.db.get(callId)
    if (!call) return { status: 'gone' as const }
    if (call.status !== 'pending') return { status: 'running' as const }
    const devices = await userDevices(ctx, call.userId)
    const silent = devices.find((d) => d.deviceId === call.deviceId)
    if (silent?.mcpSeenAt && silent.mcpSeenAt < call.assignedAt) await ctx.db.patch(silent._id, { mcpSeenAt: 0 })
    const next = move ? pickDevice(devices, Date.now(), [...exclude, call.deviceId], (await remoteRow(ctx, call.userId))?.lastDeviceId) : null
    if (!next) {
      await deleteCall(ctx, callId)
      return { status: 'none' as const }
    }
    await ctx.db.patch(callId, { deviceId: next.deviceId, assignedAt: Date.now() })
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
