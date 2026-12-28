// Lädt die TypeScript-Quellen in den Tests so, wie Vite sie auflöst:
// Pfade ohne Endung, Ordner mit index.ts und die Aliase @shared/* und @/*.
import { registerHooks } from 'node:module'
import { resolve } from './resolve.mjs'

registerHooks({ resolve })
