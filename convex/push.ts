// Mitteilungen auf dem iPhone (Überblick in src/shared/phone/push.ts).
//
// - Die App meldet ihr APNs-Token (`register`) und speichert die Einstellungen (`setPrefs`).
// - Eine laufende Plenum-Instanz abonniert `config`. Nur wenn ein iPhone Mitteilungen will, meldet sie
//   neue Nachrichten, Mails und Anrufe mit der Aktion `apns:notify`. Ohne iPhone geht nichts an den Server.
// - `accept` verwirft schon Gemeldetes (pushSent, nur der Schlüssel) und prüft die Einstellungen. Es sieht
//   nur Schlüssel, Konto, Art, Absender und Chat, nie Titel oder Text. Die Aktion schickt danach direkt an
//   Apple. Der Inhalt liegt so nie in der Datenbank, auch nicht in den Argumenten geplanter Funktionen
//   (die hebt Convex bis zu sieben Tage auf).
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from './_generated/server'
import { checkText, requireUser, userId } from './lib'
import { MAX_EVENTS, SENT_KEEP_MS, freshEvent } from './pushLib'
import { apnsEnvironment, pushFilter, pushPrefs } from './pushValidators'
import { MAX_MUTED, normalizePrefs, wantsPush, type NotificationPrefs } from '../src/shared/phone/push'

const MAX_TOKENS = 20
const TOKEN = /^[0-9a-f]{32,200}$/i
const CLEANUP_BATCH = 500

async function prefsOf(ctx: QueryCtx, user: string): Promise<NotificationPrefs> {
  const row = await ctx.db
    .query('notificationPrefs')
    .withIndex('by_user', (q) => q.eq('userId', user))
    .unique()
  return normalizePrefs(row?.prefs)
}

async function tokensOf(ctx: QueryCtx, user: string) {
  return await ctx.db
    .query('pushTokens')
    .withIndex('by_user', (q) => q.eq('userId', user))
    .take(MAX_TOKENS)
}

// ---------- Für die App ----------

export const register = mutation({
  args: { installId: v.string(), token: v.string(), environment: apnsEnvironment, bundleId: v.string(), locale: v.string(), name: v.string() },
  handler: async (ctx, a) => {
    const user = await requireUser(ctx)
    checkText(a.installId, 100, 'installId')
    checkText(a.bundleId, 200, 'bundleId')
    if (!TOKEN.test(a.token)) throw new ConvexError('invalid-token')
    const token = a.token.toLowerCase()
    // Dasselbe Token bei einem anderen Plenum-Konto (Abmelden und mit anderem Konto anmelden): dort weg
    for (const other of await ctx.db
      .query('pushTokens')
      .withIndex('by_token', (q) => q.eq('token', token))
      .take(10)) {
      if (other.userId !== user || other.installId !== a.installId) await ctx.db.delete(other._id)
    }
    const row = {
      userId: user,
      installId: a.installId,
      token,
      environment: a.environment,
      bundleId: a.bundleId,
      locale: a.locale.slice(0, 20),
      name: a.name.slice(0, 200),
      updatedAt: Date.now()
    }
    const existing = await ctx.db
      .query('pushTokens')
      .withIndex('by_user_install', (q) => q.eq('userId', user).eq('installId', a.installId))
      .unique()
    if (existing) await ctx.db.patch(existing._id, row)
    else {
      if ((await tokensOf(ctx, user)).length >= MAX_TOKENS) throw new ConvexError('too-many-devices')
      await ctx.db.insert('pushTokens', row)
    }
  }
})

// Abmelden oder Mitteilungen in iOS ausgeschaltet
export const unregister = mutation({
  args: { installId: v.string() },
  handler: async (ctx, { installId }) => {
    const user = await requireUser(ctx)
    const existing = await ctx.db
      .query('pushTokens')
      .withIndex('by_user_install', (q) => q.eq('userId', user).eq('installId', installId))
      .unique()
    if (existing) await ctx.db.delete(existing._id)
  }
})

export const prefs = query({
  args: {},
  handler: async (ctx) => {
    const user = await userId(ctx)
    if (!user) return null
    return await prefsOf(ctx, user)
  }
})

export const setPrefs = mutation({
  args: { prefs: pushPrefs },
  handler: async (ctx, a) => {
    const user = await requireUser(ctx)
    if (a.prefs.mutedPeople.length > MAX_MUTED || a.prefs.mutedConversations.length > MAX_MUTED) throw new ConvexError('too-many-muted')
    if (Object.keys(a.prefs.accounts).length > 200) throw new ConvexError('too-many-accounts')
    const prefs = normalizePrefs(a.prefs)
    prefs.mutedPeople = prefs.mutedPeople.map((p) => ({ id: p.id.toLowerCase().slice(0, 300), name: p.name.slice(0, 200) }))
    const existing = await ctx.db
      .query('notificationPrefs')
      .withIndex('by_user', (q) => q.eq('userId', user))
      .unique()
    if (existing) await ctx.db.patch(existing._id, { prefs, changedAt: Date.now() })
    else await ctx.db.insert('notificationPrefs', { userId: user, prefs, changedAt: Date.now() })
  }
})

// ---------- Für das Gerät ----------

// Will ein iPhone Mitteilungen? Mit den Einstellungen, damit das Gerät Stummgeschaltetes gar nicht erst schickt.
export const config = query({
  args: {},
  handler: async (ctx) => {
    const user = await userId(ctx)
    if (!user) return null
    const prefs = await prefsOf(ctx, user)
    const phones = (await tokensOf(ctx, user)).length
    return { active: phones > 0 && prefs.enabled, prefs }
  }
})

// ---------- Für convex/apns.ts ----------

// Welche der gemeldeten Ereignisse eine Mitteilung werden. Merkt sich jeden Schlüssel, auch verworfene: Ein
// zweites Gerät meldet dieselbe Nachricht dann nicht noch einmal.
export const accept = internalMutation({
  args: { userId: v.string(), events: v.array(pushFilter) },
  handler: async (ctx, a) => {
    if (a.events.length > MAX_EVENTS) throw new ConvexError('too-many-events')
    const prefs = await prefsOf(ctx, a.userId)
    if (!prefs.enabled || !(await tokensOf(ctx, a.userId)).length) return { keys: [], preview: prefs.preview }
    const now = Date.now()
    const keys: string[] = []
    for (const e of a.events) {
      checkText(e.key, 500, 'key')
      if (!freshEvent(e, now)) continue
      const seen = await ctx.db
        .query('pushSent')
        .withIndex('by_user_key', (q) => q.eq('userId', a.userId).eq('key', e.key))
        .first()
      if (seen) continue
      await ctx.db.insert('pushSent', { userId: a.userId, key: e.key, at: now })
      if (wantsPush(prefs, e)) keys.push(e.key)
    }
    return { keys, preview: prefs.preview }
  }
})

export const tokens = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId: user }) => {
    const rows = await tokensOf(ctx, user)
    const accounts = await ctx.db
      .query('accounts')
      .withIndex('by_user', (q) => q.eq('userId', user))
      .take(200)
    // Ohne Vorschau steht das Konto in der Mitteilung: Anzeigename oder Adresse
    const labels: Record<string, string> = {}
    for (const a of accounts) {
      if (a.deleted) continue
      labels[a.key] = a.data.kind === 'icloud' ? (a.data.address ?? a.data.appleId) : (a.data.tenantName && a.data.parentKey ? `${a.data.upn} (${a.data.tenantName})` : a.data.upn)
    }
    return { tokens: rows.map((r) => ({ token: r.token, environment: r.environment, bundleId: r.bundleId, locale: r.locale })), labels }
  }
})

export const dropToken = internalMutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    for (const row of await ctx.db
      .query('pushTokens')
      .withIndex('by_token', (q) => q.eq('token', token))
      .take(10)) {
      await ctx.db.delete(row._id)
    }
  }
})

export const apnsJwt = internalQuery({
  args: {},
  handler: async (ctx) => await ctx.db.query('apnsAuth').first()
})

export const saveApnsJwt = internalMutation({
  args: { keyId: v.string(), jwt: v.string(), issuedAt: v.number() },
  handler: async (ctx, a) => {
    const existing = await ctx.db.query('apnsAuth').first()
    if (existing) await ctx.db.patch(existing._id, a)
    else await ctx.db.insert('apnsAuth', a)
  }
})

// Cron: Schlüssel verschickter Ereignisse nach zwei Tagen weg
export const cleanup = internalMutation({
  args: {},
  handler: async (ctx) => {
    const old = await ctx.db
      .query('pushSent')
      .withIndex('by_at', (q) => q.lt('at', Date.now() - SENT_KEEP_MS))
      .take(CLEANUP_BATCH)
    for (const r of old) await ctx.db.delete(r._id)
    if (old.length === CLEANUP_BATCH) await ctx.scheduler.runAfter(0, internal.push.cleanup, {})
  }
})
