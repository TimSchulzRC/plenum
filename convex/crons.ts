import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'

const crons = cronJobs()

// MCP von überall: Aufrufe und Ergebnisse, die nach einem Abbruch liegen geblieben sind
crons.interval('mcp-relay-cleanup', { minutes: 5 }, internal.mcpRelay.cleanup, {})
// iPhone-App: Aufrufe, deren Ergebnis die App nicht abgeholt hat
crons.interval('phone-cleanup', { minutes: 5 }, internal.phone.cleanup, {})
// Mitteilungen: Schlüssel verschickter Ereignisse
crons.interval('push-cleanup', { hours: 6 }, internal.push.cleanup, {})

export default crons
