// Format gespeicherter Geheimnisse (secrets.ts), ohne Electron, damit `pnpm test` es prüfen kann.
// Verschlüsselt: Base64 von safeStorage. Klartext (Headless-Client ohne Schlüsselbund): „plain:“ und der Text.
// Base64 enthält keinen Doppelpunkt, die beiden Formen lassen sich nicht verwechseln.

export type SecretStorage = 'keyring' | 'file' | 'none'

const PLAIN = 'plain:'

export const sealed = {
  seal(text: string, storage: Exclude<SecretStorage, 'none'>, encrypt: (text: string) => string): string {
    return storage === 'file' ? PLAIN + text : encrypt(text)
  },
  // Ein Klartext-Wert bleibt lesbar, auch wenn inzwischen ein Schlüsselbund da ist
  open(data: string, decrypt: (data: string) => string): string {
    return data.startsWith(PLAIN) ? data.slice(PLAIN.length) : decrypt(data)
  }
}
