// Daten des Plenum-Kontos. Die Anmeldung selbst (Nutzer, Sitzungen, Codes) liegt in der Komponente
// betterAuth. Nutzer sind hier ihre Better-Auth-ID (subject im JWT), als Zeichenkette.
//
// Alles gehört einer Organisation: Jeder Nutzer hat eine persönliche, später kommen Teams mit mehreren
// Mitgliedern dazu. Heute sieht die App nur die persönliche.
import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'
import { syncedAccountData } from './validators'

export default defineSchema({
  orgs: defineTable({
    name: v.string(),
    // Die eigene Organisation jedes Nutzers, nicht teilbar
    personal: v.boolean(),
    createdBy: v.string(),
    createdAt: v.number()
  }),

  members: defineTable({
    orgId: v.id('orgs'),
    userId: v.string(),
    role: v.union(v.literal('owner'), v.literal('admin'), v.literal('member')),
    createdAt: v.number()
  })
    .index('by_user', ['userId'])
    .index('by_org_user', ['orgId', 'userId']),

  // Geräte, auf denen der Nutzer angemeldet ist. deviceId erzeugt das Gerät selbst.
  devices: defineTable({
    userId: v.string(),
    deviceId: v.string(),
    name: v.string(),
    platform: v.string(),
    appVersion: v.string(),
    lastSeenAt: v.number()
  }).index('by_user_device', ['userId', 'deviceId']),

  // Verbundene Konten (Microsoft, iCloud) ohne Anmeldedaten. key ist auf allen Geräten gleich
  // (accountKey in src/shared/sync). Entfernte Konten bleiben als deleted stehen, sonst brächte ein Gerät,
  // das davon noch nichts weiß, sie zurück.
  accounts: defineTable({
    orgId: v.id('orgs'),
    userId: v.string(),
    key: v.string(),
    data: syncedAccountData,
    deleted: v.boolean(),
    changedAt: v.number(),
    deviceId: v.string()
  })
    .index('by_org_key', ['orgId', 'key'])
    .index('by_user', ['userId']),

  // Einstellungen, je Feld eine Zeile. account ist der Konto-Schlüssel bei Einstellungen je Konto
  // (etwa die Vorlaufzeit der Terminerinnerung), sonst leer. value null heißt: nicht gesetzt.
  settings: defineTable({
    orgId: v.id('orgs'),
    userId: v.string(),
    name: v.string(),
    account: v.string(),
    value: v.any(),
    changedAt: v.number(),
    deviceId: v.string()
  })
    .index('by_user_name', ['userId', 'name', 'account'])
    .index('by_user', ['userId'])
})
