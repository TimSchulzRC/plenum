// Zufall und SHA-256 für PKCE (AuthCrypto in silent-auth.ts). Hermes hat weder node:crypto noch crypto.subtle:
// Zufall und UUIDs kommen nativ von expo-crypto, SHA-256 aus src/shared (synchron, wie SilentAuth es braucht).
import * as Crypto from 'expo-crypto'
import type { AuthCrypto } from '@main/engine/silent-auth'
import { sha256 } from '@shared/sha256'

export const authCrypto: AuthCrypto = {
  randomBytes: (n) => Crypto.getRandomBytes(n),
  sha256: (data) => sha256(data),
  randomUUID: () => Crypto.randomUUID()
}
