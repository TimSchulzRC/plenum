// Abgleich von Konten und Einstellungen. Die App abonniert state und schickt ihre Änderungen mit
// pushAccounts und pushSettings. Bei zwei Änderungen am selben Eintrag gewinnt die jüngere (changedAt
// vom Gerät, nie später als jetzt).
import { ConvexError, v } from 'convex/values'
import { mutation, query } from './_generated/server'
import { checkText, clampTime, personalOrg, requireUser, userId } from './lib'
import { syncedAccountData } from './validators'

const MAX_ACCOUNTS = 200
const MAX_SETTINGS = 500
const MAX_CHANGES = 100
// Eine Einstellung als JSON, großzügig für Listen, aber kein Speicher für Dateien
const MAX_VALUE_BYTES = 16 * 1024
const SETTING_NAME = /^[a-zA-Z][a-zA-Z0-9]{0,63}$/

export const state = query({
  args: {},
  handler: async (ctx) => {
    const user = await userId(ctx)
    if (!user) return null
    const orgId = await personalOrg(ctx, user)
    if (!orgId) return { accounts: [], settings: [] }
    const accounts = await ctx.db
      .query('accounts')
      .withIndex('by_org_key', (q) => q.eq('orgId', orgId))
      .take(MAX_ACCOUNTS + 1)
    const settings = await ctx.db
      .query('settings')
      .withIndex('by_user', (q) => q.eq('userId', user))
      .take(MAX_SETTINGS + 1)
    return {
      accounts: accounts.map((a) => ({ key: a.key, data: a.data, deleted: a.deleted, changedAt: a.changedAt })),
      settings: settings.map((s) => ({ name: s.name, account: s.account, value: s.value, changedAt: s.changedAt }))
    }
  }
})

export const pushAccounts = mutation({
  args: {
    deviceId: v.string(),
    changes: v.array(
      v.object({
        key: v.string(),
        data: syncedAccountData,
        deleted: v.boolean(),
        changedAt: v.number()
      })
    )
  },
  handler: async (ctx, { deviceId, changes }) => {
    const user = await requireUser(ctx)
    const orgId = await personalOrg(ctx, user)
    if (!orgId) throw new ConvexError('no-org')
    if (changes.length > MAX_CHANGES) throw new ConvexError('too-many-changes')
    let count: number | undefined
    for (const c of changes) {
      checkText(c.key, 300, 'key')
      const changedAt = clampTime(c.changedAt)
      const existing = await ctx.db
        .query('accounts')
        .withIndex('by_org_key', (q) => q.eq('orgId', orgId).eq('key', c.key))
        .unique()
      if (existing) {
        if (existing.changedAt > changedAt) continue
        await ctx.db.patch(existing._id, { data: c.data, deleted: c.deleted, changedAt, deviceId })
        continue
      }
      count ??= (await ctx.db
        .query('accounts')
        .withIndex('by_org_key', (q) => q.eq('orgId', orgId))
        .take(MAX_ACCOUNTS + 1)).length
      if (count >= MAX_ACCOUNTS) throw new ConvexError('too-many-accounts')
      await ctx.db.insert('accounts', { orgId, userId: user, key: c.key, data: c.data, deleted: c.deleted, changedAt, deviceId })
      count++
    }
  }
})

export const pushSettings = mutation({
  args: {
    deviceId: v.string(),
    changes: v.array(
      v.object({
        name: v.string(),
        account: v.string(),
        value: v.any(),
        changedAt: v.number()
      })
    )
  },
  handler: async (ctx, { deviceId, changes }) => {
    const user = await requireUser(ctx)
    const orgId = await personalOrg(ctx, user)
    if (!orgId) throw new ConvexError('no-org')
    if (changes.length > MAX_CHANGES) throw new ConvexError('too-many-changes')
    let count: number | undefined
    for (const c of changes) {
      if (!SETTING_NAME.test(c.name)) throw new ConvexError('invalid name')
      if (c.account.length > 300) throw new ConvexError('invalid account')
      const value = c.value === undefined ? null : c.value
      if (JSON.stringify(value).length > MAX_VALUE_BYTES) throw new ConvexError('value-too-large')
      const changedAt = clampTime(c.changedAt)
      const existing = await ctx.db
        .query('settings')
        .withIndex('by_user_name', (q) => q.eq('userId', user).eq('name', c.name).eq('account', c.account))
        .unique()
      if (existing) {
        if (existing.changedAt > changedAt) continue
        await ctx.db.patch(existing._id, { value, changedAt, deviceId })
        continue
      }
      count ??= (await ctx.db
        .query('settings')
        .withIndex('by_user', (q) => q.eq('userId', user))
        .take(MAX_SETTINGS + 1)).length
      if (count >= MAX_SETTINGS) throw new ConvexError('too-many-settings')
      await ctx.db.insert('settings', { orgId, userId: user, name: c.name, account: c.account, value, changedAt, deviceId })
      count++
    }
  }
})
