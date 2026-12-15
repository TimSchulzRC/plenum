import { httpRouter } from 'convex/server'
import { authComponent, createAuth } from './betterAuth/auth'
import { mcpEndpoint } from './mcpHttp'

const http = httpRouter()
// Better Auth unter /api/auth/* auf der Site-Adresse des Deployments (….convex.site)
authComponent.registerRoutes(http, createAuth)

// MCP von überall (mcpHttp.ts): /mcp/<geheimnis> oder /mcp mit Bearer. GET und DELETE beantwortet die
// Aktion mit 405, sie hat keinen SSE-Strom und keine Sitzungen zum Beenden.
for (const method of ['POST', 'GET', 'DELETE'] as const) {
  http.route({ path: '/mcp', method, handler: mcpEndpoint })
  http.route({ pathPrefix: '/mcp/', method, handler: mcpEndpoint })
}

export default http
