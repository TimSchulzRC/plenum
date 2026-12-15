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
    lastSeenAt: v.number(),
    // MCP von überall (convex/mcpRelay.ts): Schalter „Dieses Gerät beantwortet Aufrufe“, letztes
    // Lebenszeichen dazu und ob das Gerät ohne Oberfläche läuft (Headless-Client)
    mcpAnswers: v.optional(v.boolean()),
    mcpSeenAt: v.optional(v.number()),
    headless: v.optional(v.boolean())
  })
    .index('by_user_device', ['userId', 'deviceId'])
    // Zuletzt gemeldete Geräte zuerst: Alte Anmeldungen derselben Installation verdecken keine lebenden
    .index('by_user_mcp_seen', ['userId', 'mcpSeenAt']),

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
,

  // MCP von überall: die Adresse je Nutzer. Das Geheimnis darin kennt nur das Gerät, das es erzeugt hat,
  // hier steht sein SHA-256.
  mcpRemote: defineTable({
    userId: v.string(),
    secretHash: v.string(),
    enabled: v.boolean(),
    changedAt: v.number(),
    // Gerät, das zuletzt einen Aufruf übernommen hat: Es bleibt dran, solange es erreichbar ist
    lastDeviceId: v.optional(v.string())
  })
    .index('by_user', ['userId'])
    .index('by_hash', ['secretHash']),

  // Aufrufe an die Adresse, bis ein Gerät sie beantwortet hat. body ist die JSON-RPC-Anfrage als Text
  // (MCP-Felder wie _meta sind als Feldnamen in Convex nicht erlaubt).
  mcpCalls: defineTable({
    userId: v.string(),
    // Gerät, das antworten soll, und seit wann (für retarget: hat es sich seitdem gemeldet?)
    deviceId: v.string(),
    assignedAt: v.number(),
    status: v.union(v.literal('pending'), v.literal('running')),
    body: v.string(),
    // Kopfzeilen des Clients, nur für die Nutzungsdaten auf dem Gerät
    client: v.object({
      sessionId: v.optional(v.string()),
      userAgent: v.optional(v.string()),
      vendorClient: v.optional(v.string()),
      protocolVersion: v.optional(v.string())
    }),
    claimedAt: v.optional(v.number())
  }).index('by_device_status', ['userId', 'deviceId', 'status']),

  // Antworten der Geräte. body ist die JSON-RPC-Antwort als Text, große liegen im Dateispeicher (file),
  // empty heißt: nur Benachrichtigungen, keine Antwort.
  mcpResults: defineTable({
    callId: v.id('mcpCalls'),
    userId: v.string(),
    body: v.optional(v.string()),
    file: v.optional(v.id('_storage')),
    empty: v.optional(v.boolean())
  }).index('by_call', ['callId'])
})
