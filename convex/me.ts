import { v } from 'convex/values'
import { mutation, query } from './_generated/server'
import { authComponent } from './betterAuth/auth'
import { API_VERSION, checkText, ensurePersonalOrg, requireUser, userId } from './lib'

// Wer angemeldet ist und in welchen Organisationen. Teams zeigt die App noch nicht.
export const me = query({
  args: {},
  handler: async (ctx) => {
    const user = await userId(ctx)
    if (!user) return null
    const authUser = await authComponent.safeGetAuthUser(ctx)
    const memberships = await ctx.db
      .query('members')
      .withIndex('by_user', (q) => q.eq('userId', user))
      .take(100)
    const orgs = []
    for (const m of memberships) {
      const org = await ctx.db.get(m.orgId)
      if (org) orgs.push({ id: org._id, name: org.name, personal: org.personal, role: m.role })
    }
    return { userId: user, email: authUser?.email ?? null, orgs }
  }
})

// Erster Aufruf jedes Geräts nach der Anmeldung (und bei jedem Verbinden): legt die persönliche
// Organisation an, falls es sie noch nicht gibt, und trägt das Gerät ein.
export const hello = mutation({
  args: {
    deviceId: v.string(),
    name: v.string(),
    platform: v.string(),
    appVersion: v.string()
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx)
    checkText(args.deviceId, 100, 'deviceId')
    const orgId = await ensurePersonalOrg(ctx, user)
    const now = Date.now()
    const device = {
      userId: user,
      deviceId: args.deviceId,
      name: args.name.slice(0, 200),
      platform: args.platform.slice(0, 50),
      appVersion: args.appVersion.slice(0, 50),
      lastSeenAt: now
    }
    const existing = await ctx.db
      .query('devices')
      .withIndex('by_user_device', (q) => q.eq('userId', user).eq('deviceId', args.deviceId))
      .unique()
    if (existing) await ctx.db.patch(existing._id, device)
    else await ctx.db.insert('devices', device)
    return { apiVersion: API_VERSION, orgId }
  }
})
