import { ConvexError } from 'convex/values'
import type { Id } from './_generated/dataModel'
import type { MutationCtx, QueryCtx } from './_generated/server'

// Version der Funktionen, die die App erwartet (API_VERSION in src/main/sync/plenum-sync.ts). Neue
// Felder dazu: gleich lassen. Etwas, das ältere Apps falsch verstehen würden: erhöhen, Apps mit anderer
// Version gleichen dann nicht mehr ab und melden „App zu alt“ oder „Server zu alt“.
export const API_VERSION = 1

// Kann der Server Anmeldecodes verschicken? Better Auth meldet Fehler beim Senden nicht an die App
// (sonst ließe sich abfragen, welche Adressen es gibt), deshalb fragt sie vorher hier.
export function mailConfigured(): boolean {
  return process.env.AUTH_LOG_OTP === '1' || (!!process.env.RESEND_API_KEY && !!process.env.MAIL_FROM)
}

// Better-Auth-ID des angemeldeten Nutzers (subject im JWT)
export async function userId(ctx: QueryCtx | MutationCtx): Promise<string | null> {
  const identity = await ctx.auth.getUserIdentity()
  return identity?.subject ?? null
}

export async function requireUser(ctx: QueryCtx | MutationCtx): Promise<string> {
  const id = await userId(ctx)
  if (!id) throw new ConvexError('unauthenticated')
  return id
}

// Die persönliche Organisation des Nutzers. Jeder Nutzer hat genau eine, angelegt beim ersten hello.
export async function personalOrg(ctx: QueryCtx | MutationCtx, user: string): Promise<Id<'orgs'> | null> {
  const memberships = await ctx.db
    .query('members')
    .withIndex('by_user', (q) => q.eq('userId', user))
    .take(100)
  for (const m of memberships) {
    const org = await ctx.db.get(m.orgId)
    if (org?.personal && org.createdBy === user) return org._id
  }
  return null
}

export async function ensurePersonalOrg(ctx: MutationCtx, user: string): Promise<Id<'orgs'>> {
  const existing = await personalOrg(ctx, user)
  if (existing) return existing
  const now = Date.now()
  const orgId = await ctx.db.insert('orgs', { name: '', personal: true, createdBy: user, createdAt: now })
  await ctx.db.insert('members', { orgId, userId: user, role: 'owner', createdAt: now })
  return orgId
}

// Zeitstempel vom Gerät: nie in der Zukunft, sonst gewänne ein Gerät mit vorgehender Uhr jeden Abgleich
export function clampTime(changedAt: number): number {
  const now = Date.now()
  return Number.isFinite(changedAt) && changedAt > 0 ? Math.min(changedAt, now) : now
}

export function checkText(value: string, max: number, what: string): void {
  if (!value || value.length > max) throw new ConvexError(`invalid ${what}`)
}
