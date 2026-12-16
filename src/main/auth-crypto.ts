// Zufall und SHA-256 für die stille Anmeldung (SilentAuth) am Desktop, aus node:crypto
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { AuthCrypto } from './engine/silent-auth'

export const nodeAuthCrypto: AuthCrypto = {
  randomBytes: (n) => randomBytes(n),
  sha256: (data) => createHash('sha256').update(data).digest(),
  randomUUID: () => randomUUID()
}
