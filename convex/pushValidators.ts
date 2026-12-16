import { v } from 'convex/values'

// Gleiche Formen wie in src/shared/phone/push.ts

const kind = v.union(v.literal('chat'), v.literal('channel'), v.literal('activity'), v.literal('mail'), v.literal('meeting'), v.literal('call'))

const kinds = v.object({
  chat: v.boolean(),
  channel: v.boolean(),
  activity: v.boolean(),
  mail: v.boolean(),
  meeting: v.boolean(),
  call: v.boolean()
})

export const pushPrefs = v.object({
  enabled: v.boolean(),
  preview: v.boolean(),
  kinds,
  accounts: v.record(
    v.string(),
    v.object({
      muted: v.optional(v.boolean()),
      kinds: v.optional(
        v.object({
          chat: v.optional(v.boolean()),
          channel: v.optional(v.boolean()),
          activity: v.optional(v.boolean()),
          mail: v.optional(v.boolean()),
          meeting: v.optional(v.boolean()),
          call: v.optional(v.boolean())
        })
      )
    })
  ),
  mutedPeople: v.array(v.object({ id: v.string(), name: v.string() })),
  mutedConversations: v.array(v.object({ account: v.string(), id: v.string(), title: v.string() }))
})

export const pushRoute = v.union(
  v.object({ screen: v.literal('chat'), account: v.string(), conversationId: v.string() }),
  v.object({ screen: v.literal('mail'), account: v.string(), messageId: v.string() }),
  v.object({ screen: v.literal('event'), account: v.string(), eventId: v.optional(v.string()), joinUrl: v.optional(v.string()) }),
  v.object({ screen: v.literal('calls'), account: v.string() }),
  v.object({ screen: v.literal('activity'), account: v.string() })
)

export const pushEvent = v.object({
  key: v.string(),
  account: v.string(),
  kind,
  title: v.string(),
  body: v.string(),
  sender: v.optional(v.string()),
  conversationId: v.optional(v.string()),
  route: pushRoute,
  time: v.number(),
  badge: v.optional(v.number())
})

// Was der Server zum Abgleich und Filtern braucht, ohne Titel und Text
export const pushFilter = v.object({
  key: v.string(),
  account: v.string(),
  kind,
  sender: v.optional(v.string()),
  conversationId: v.optional(v.string()),
  time: v.number()
})

export const apnsEnvironment = v.union(v.literal('sandbox'), v.literal('production'))

export const pushToken = {
  userId: v.string(),
  installId: v.string(),
  // Gerätetoken von APNs als Hex
  token: v.string(),
  environment: apnsEnvironment,
  bundleId: v.string(),
  // Sprache der App, für Mitteilungen ohne Vorschau
  locale: v.string(),
  name: v.string(),
  updatedAt: v.number()
}
