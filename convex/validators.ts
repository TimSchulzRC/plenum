import { v } from 'convex/values'

// Ein verbundenes Konto, wie es zwischen den Geräten wandert. Nie mit Passwort, Token oder Cookies:
// Die Anmeldung bei Microsoft und das iCloud-Passwort bleiben auf jedem Gerät.
// Gleiche Form wie SyncedAccountData in src/shared/sync/accounts.ts.
export const syncedAccountData = v.union(
  v.object({
    kind: v.literal('microsoft'),
    upn: v.string(),
    tenantId: v.optional(v.string()),
    homeTenantId: v.optional(v.string()),
    tenantName: v.optional(v.string()),
    displayName: v.optional(v.string()),
    mri: v.optional(v.string()),
    // Gastmandant: Schlüssel des Hauptkontos, über das er sich anmeldet
    parentKey: v.optional(v.string())
  }),
  v.object({
    kind: v.literal('icloud'),
    appleId: v.string(),
    displayName: v.optional(v.string()),
    address: v.optional(v.string()),
    mailUser: v.optional(v.string())
  })
)
