// Status der Microsoft-Konten abgleichen (Einstellungen › Konten): Ist ein Konto rot (Termin, Anruf, „Beschäftigt“
// oder „Nicht stören“), setzt die App die anderen Konten auf denselben Status. Wird es wieder frei, nimmt sie den
// gesetzten Status zurück, dann bildet Teams den Status der anderen Konten wieder selbst.
//
// Gesetzt wird über forceavailability, wie beim Status im Profilmenü. Konten, die die App so gesetzt hat, zählen
// nicht als Quelle, sonst hielten sich zwei Konten gegenseitig rot. Die Liste steht auf der Platte: Endet die App,
// bevor sie zurücknehmen konnte, holt sie das beim nächsten Start nach, auch mit ausgeschaltetem Abgleich.
//
// Ohne Electron-Abhängigkeit, damit die Tests sie laden können.

import type { Availability } from '@shared/types'

export const SYNC_EVERY = 15_000
// So lange nach dem Zurücknehmen zählt ein Konto noch nicht als Quelle: Der Präsenzdienst kann kurz noch den
// alten Status liefern
export const SETTLE_MS = 10_000

// Ist ein Status gerade nicht lesbar (Netz weg, Token wird erneuert), gilt so lange der letzte gelesene.
// Sonst setzte ein einzelner Fehler alle Konten zurück und 15 s später wieder auf rot.
export const KEEP_LAST_MS = 2 * 60_000

export type ForcedStatus = 'Busy' | 'DoNotDisturb'

const RED = new Set<Availability>(['Busy', 'BusyIdle', 'DoNotDisturb'])
// Nur Konten in diesen Zuständen setzt die App auf rot. „Bin gleich zurück“ und „Offline anzeigen“ wählt man
// selbst, die bleiben.
const TAKES_OVER = new Set<Availability>(['Available', 'AvailableIdle', 'Away'])

export interface PresenceSyncDeps {
  // Laufende Microsoft-Konten, deren Status die App lesen und setzen kann
  accounts(): string[]
  // Eigener Status des Kontos, frisch vom Präsenzdienst. undefined: gerade nicht lesbar.
  read(id: string): Promise<Availability | undefined>
  // null nimmt den gesetzten Status zurück
  force(id: string, availability: ForcedStatus | null): Promise<void>
  saveForced(forced: Record<string, ForcedStatus>): void
  log(line: string): void
  // Nutzungsdaten (docs/analytics.md): wie oft die App Konten setzt und zurücknimmt, ohne Konto-IDs
  track?(event: 'presence_synced' | 'presence_sync_released' | 'presence_sync_failed', props: Record<string, string | number | null>): void
  now?: () => number
}

export class PresenceSync {
  enabled = false
  private readonly forced: Map<string, ForcedStatus>
  private readonly releasedAt = new Map<string, number>()
  // Während der roten Phase selbst gesetzt: bis alles wieder frei ist, setzt die App diese Konten nicht
  private readonly userChosen = new Set<string>()
  private readonly last = new Map<string, { availability: Availability; at: number }>()
  private running?: Promise<void>
  // Beginn der roten Phase, für die Dauer beim Zurücknehmen. Nach einem Neustart unbekannt.
  private phaseStartedAt?: number
  private readonly deps: PresenceSyncDeps
  private readonly now: () => number

  constructor(deps: PresenceSyncDeps, forced: Record<string, ForcedStatus> = {}) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.forced = new Map(Object.entries(forced))
  }

  get forcedIds(): string[] {
    return [...this.forced.keys()]
  }

  // Alle SYNC_EVERY aus index.ts und nach dem Umschalten. Läuft nie doppelt.
  tick(): Promise<void> {
    if (this.running) return this.running
    if (!this.enabled && this.forced.size === 0) return Promise.resolve()
    this.running = this.run().finally(() => (this.running = undefined))
    return this.running
  }

  // Der Nutzer hat den Status dieses Kontos selbst gesetzt: Den nimmt die App nicht mehr zurück
  userSet(id: string): void {
    this.userChosen.add(id)
    if (this.forced.delete(id)) this.save()
  }

  // Konto wird entfernt (schon aus der Kontoliste, deshalb reset vom Aufrufer): gesetzten Status zurücknehmen,
  // solange es noch angemeldet ist, dann vergessen. Scheitert das, bleibt es dabei: Danach sind die Anmeldedaten weg.
  async drop(id: string, reset: () => Promise<void>): Promise<void> {
    await this.running?.catch(() => undefined)
    if (this.forced.has(id)) await reset().catch((e) => this.deps.log(`Status abgleichen: ${id} beim Entfernen nicht zurückgesetzt (${(e as Error).message})`))
    this.releasedAt.delete(id)
    this.last.delete(id)
    this.userChosen.delete(id)
    if (this.forced.delete(id)) this.save()
  }

  // Beim Beenden: alle gesetzten Status zurücknehmen
  async releaseAll(): Promise<void> {
    await this.running?.catch(() => undefined)
    const running = new Set(this.deps.accounts())
    await Promise.all([...this.forced.keys()].filter((id) => running.has(id)).map((id) => this.release(id)))
  }

  private async run(): Promise<void> {
    const ids = this.deps.accounts()
    if (ids.length === 0) return
    const startedAt = this.now()
    const states = new Map<string, Availability>()
    await Promise.all(
      ids.map(async (id) => {
        const a = await this.deps.read(id).catch(() => undefined)
        if (a) this.last.set(id, { availability: a, at: startedAt })
        const known = this.last.get(id)
        if (known && startedAt - known.at < KEEP_LAST_MS) states.set(id, known.availability)
      })
    )
    const sources = ids.filter((id) => {
      const a = states.get(id)
      return !!a && RED.has(a) && !this.forced.has(id) && startedAt - (this.releasedAt.get(id) ?? -Infinity) >= SETTLE_MS
    })
    const target: ForcedStatus | null = !this.enabled || sources.length === 0 ? null : sources.some((id) => states.get(id) === 'DoNotDisturb') ? 'DoNotDisturb' : 'Busy'

    if (!target) {
      this.userChosen.clear()
      const release = ids.filter((id) => this.forced.has(id))
      if (release.length) {
        this.deps.log(`Status abgleichen: wieder frei, ${release.length} Konto/Konten zurückgesetzt`)
        const released = (await Promise.all(release.map((id) => this.release(id)))).filter(Boolean).length
        const minutes = this.phaseStartedAt === undefined ? null : Math.round((this.now() - this.phaseStartedAt) / 60_000)
        if (released) this.deps.track?.('presence_sync_released', { accounts: released, minutes })
      }
      // Auch wenn nichts mehr zurückzunehmen war (selbst gesetzt, Konto entfernt): die nächste Phase beginnt neu
      if (this.forced.size === 0) this.phaseStartedAt = undefined
      return
    }
    const set = ids.filter((id) => {
      if (sources.includes(id) || this.userChosen.has(id)) return false
      const current = this.forced.get(id)
      if (current) return current !== target
      const a = states.get(id)
      return !!a && TAKES_OVER.has(a)
    })
    if (set.length === 0) return
    this.deps.log(`Status abgleichen: ${sources.map((id) => `${id} ${states.get(id)}`).join(', ')}, setze ${set.length} Konto/Konten auf ${target}`)
    const done = await Promise.all(
      set.map(async (id) => {
        try {
          await this.deps.force(id, target)
          this.forced.set(id, target)
          return true
        } catch (e) {
          this.deps.log(`Status abgleichen: ${id} nicht gesetzt (${(e as Error).message})`)
          this.deps.track?.('presence_sync_failed', { action: 'set', error: (e as Error).message })
          return false
        }
      })
    )
    this.save()
    const accounts = done.filter(Boolean).length
    if (accounts === 0) return
    this.phaseStartedAt ??= startedAt
    this.deps.track?.('presence_synced', { availability: target, accounts })
  }

  private async release(id: string): Promise<boolean> {
    try {
      await this.deps.force(id, null)
      this.forced.delete(id)
      this.releasedAt.set(id, this.now())
      this.save()
      return true
    } catch (e) {
      this.deps.log(`Status abgleichen: ${id} nicht zurückgesetzt (${(e as Error).message})`)
      this.deps.track?.('presence_sync_failed', { action: 'reset', error: (e as Error).message })
      return false
    }
  }

  private save(): void {
    this.deps.saveForced(Object.fromEntries(this.forced))
  }
}
