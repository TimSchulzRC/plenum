// Log der direkten Anmeldung (Logger der portablen Module). Tokens und Codes schreiben die Module nie hinein.
// Nur in der Entwicklung auf der Konsole von Metro.
import type { Logger } from '@main/engine/logger'

const write = (...args: unknown[]) => {
  if (__DEV__) console.log('[direkt]', ...args)
}

export const log: Logger = { info: write, warn: write, error: write }
