// Lädt die klassischen Teams-Töne einmal vom Teams-CDN und legt sie im Datenordner ab
// (src/shared/teams-sounds.ts). Danach klingelt es auch ohne Netz sofort. Ohne Electron-Abhängigkeit,
// damit die Tests die Klasse direkt laden.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isTeamsSound, TEAMS_SOUND_FILES, teamsSoundUrls, type TeamsSound } from '@shared/teams-sounds'

export interface TeamsSoundsDeps {
  dir: string
  fetch: (url: string) => Promise<Response>
  log: (text: string) => void
}

// Ein Klingelton ist ein paar hundert KB groß. Mehr ist sicher keine Tondatei.
const MAX_BYTES = 5_000_000

export class TeamsSounds {
  private loading = new Map<TeamsSound, Promise<Uint8Array | null>>()
  private readonly deps: TeamsSoundsDeps

  constructor(deps: TeamsSoundsDeps) {
    this.deps = deps
  }

  // null: Datei nicht zu bekommen, der Aufrufer spielt seinen Ersatzton
  get(sound: unknown): Promise<Uint8Array | null> {
    if (!isTeamsSound(sound)) return Promise.resolve(null)
    let p = this.loading.get(sound)
    if (!p) {
      p = this.load(sound).finally(() => this.loading.delete(sound))
      this.loading.set(sound, p)
    }
    return p
  }

  // Nach dem Start einmal holen, damit schon der erste Anruf mit dem Teams-Ton klingelt
  async warm(): Promise<void> {
    for (const s of Object.keys(TEAMS_SOUND_FILES)) await this.get(s)
  }

  private async load(sound: TeamsSound): Promise<Uint8Array | null> {
    const file = join(this.deps.dir, TEAMS_SOUND_FILES[sound])
    try {
      const b = await readFile(file)
      // Eigene Kopie: ein Buffer kann Teil eines größeren Speicherblocks sein
      if (b.length) return new Uint8Array(b)
    } catch {
      /* noch nicht geladen */
    }
    let error = ''
    for (const url of teamsSoundUrls(sound)) {
      try {
        const r = await this.deps.fetch(url)
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        if (!/^audio\//i.test(r.headers.get('content-type') ?? '')) throw new Error('kein Audio')
        const bytes = new Uint8Array(await r.arrayBuffer())
        if (!bytes.length || bytes.length > MAX_BYTES) throw new Error(`${bytes.length} Bytes`)
        await mkdir(this.deps.dir, { recursive: true })
        await writeFile(`${file}.part`, bytes)
        await rename(`${file}.part`, file)
        this.deps.log(`Teams-Ton ${sound}: geladen (${Math.round(bytes.length / 1024)} KB)`)
        return bytes
      } catch (e) {
        error = (e as Error).message
      }
    }
    this.deps.log(`Teams-Ton ${sound}: nicht ladbar (${error}), Ersatzton`)
    return null
  }
}
