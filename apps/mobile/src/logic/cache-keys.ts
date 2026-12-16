// Schlüssel im Zwischenspeicher: Methode und Argumente mit sortierten Feldern, damit dieselbe Abfrage
// immer denselben Schlüssel hat. Getestet in test/mobile-cache-keys.test.ts.

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable)
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([, x]) => x !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, x]) => [k, stable(x)])
    )
  }
  return v
}

export function cacheKey(method: string, args: unknown): string {
  return `${method}:${JSON.stringify(stable(args ?? {}))}`
}

// Konto eines Schlüssels aus cacheKey, undefined ohne Konto (accounts) oder bei fremden Schlüsseln
export function cacheAccount(key: string): string | undefined {
  try {
    const args = JSON.parse(key.slice(key.indexOf(':') + 1)) as { account?: unknown }
    return typeof args.account === 'string' ? args.account : undefined
  } catch {
    return undefined
  }
}

// Ab wann Daten als veraltet gelten und im Hintergrund neu geladen werden
export const FRESH_MS: Record<string, number> = {
  accounts: 60_000,
  chats: 30_000,
  messages: 4_000,
  activity: 60_000,
  callHistory: 120_000,
  calendars: 6 * 3_600_000,
  calendar: 120_000,
  mailFolders: 3_600_000,
  mailList: 60_000,
  mail: 24 * 3_600_000,
  searchPeople: 3_600_000
}
