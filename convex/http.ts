import { httpRouter } from 'convex/server'
import { authComponent, createAuth } from './betterAuth/auth'

const http = httpRouter()
// Better Auth unter /api/auth/* auf der Site-Adresse des Deployments (….convex.site)
authComponent.registerRoutes(http, createAuth)

export default http
