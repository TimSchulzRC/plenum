// Lädt die TypeScript-Quellen in den Tests so, wie Vite sie auflöst:
// Pfade ohne Endung, Ordner mit index.ts und die Aliase @shared/* und @/*.
import { register } from 'node:module'

register('./resolve.mjs', import.meta.url)
