import { getAuthConfigProvider } from '@convex-dev/better-auth/auth-config'
import type { AuthConfig } from 'convex/server'

// Convex nimmt die JWTs an, die Better Auth über /api/auth/convex/token ausgibt
export default {
  providers: [getAuthConfigProvider()]
} satisfies AuthConfig
