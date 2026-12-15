import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'

const crons = cronJobs()

// MCP von überall: Aufrufe und Ergebnisse, die nach einem Abbruch liegen geblieben sind
crons.interval('mcp-relay-cleanup', { minutes: 5 }, internal.mcpRelay.cleanup, {})

export default crons
