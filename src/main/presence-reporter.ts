// Präsenz ohne Teams-Web-App selbst melden, wie die Web-App ohne Meldung über den Trouter
// (activityReporting „Direct“, presencePostHeartbeatIntervalInMs):
//  1. PUT {unifiedPresence}/v1/me/endpoints/ legt diesen Endpunkt an.
//  2. POST v1/me/reportmyactivity/ {endpointId, isActive} alle 120 s und sofort beim Wechsel. Aktiv heißt: Eingabe
//     in den letzten 5 min und Bildschirm nicht gesperrt. 404: Endpunkt weg, neu anlegen.
//  3. Beim Beenden DELETE v1/me/endpoints/{id}.
// Den Status, den der Nutzer selbst setzt (forceavailability), berührt das nicht.
//
// Ohne Electron-Abhängigkeit, damit die Tests sie laden können.

export const REPORT_EVERY = 120_000
export const INACTIVE_AFTER_S = 5 * 60

// HTTP-Status, 0 bei Netzfehler, -1 wenn noch kein Token oder keine Adresse da ist
export type PresenceRequest = (method: 'PUT' | 'POST' | 'DELETE', path: string, body?: unknown) => Promise<number>

const ok = (s: number): boolean => s >= 200 && s < 300

export function isActive(idleSeconds: number, locked: boolean): boolean {
  return !locked && idleSeconds < INACTIVE_AFTER_S
}

export class PresenceReporter {
  private registered = false
  private lastActive?: boolean
  private lastReport = 0
  private busy = false
  private failed?: number
  private readonly endpointId: string
  private readonly request: PresenceRequest
  private readonly log: (line: string) => void
  private readonly now: () => number

  constructor(endpointId: string, request: PresenceRequest, log: (line: string) => void, now: () => number = Date.now) {
    this.endpointId = endpointId
    this.request = request
    this.log = log
    this.now = now
  }

  // Aufruf alle 30 s mit dem aktuellen Zustand. Meldet nur, wenn es fällig ist oder sich etwas geändert hat.
  async update(active: boolean): Promise<void> {
    if (this.busy || (active === this.lastActive && this.now() - this.lastReport < REPORT_EVERY)) return
    this.busy = true
    try {
      if (!this.registered) {
        const s = await this.request('PUT', '/v1/me/endpoints/', { id: this.endpointId, availability: 'Available', activity: 'Available', activityReporting: 'Direct', deviceType: 'Web' })
        if (!this.note(s, 'Endpunkt')) return
        this.registered = true
      }
      const s = await this.request('POST', '/v1/me/reportmyactivity/', { endpointId: this.endpointId, isActive: active })
      if (s === 404) this.registered = false
      if (!this.note(s, 'Meldung')) return
      this.lastActive = active
      this.lastReport = this.now()
    } finally {
      this.busy = false
    }
  }

  // Endpunkt abmelden, damit Teams die Präsenz nur noch aus den anderen Geräten bildet
  async stop(): Promise<void> {
    if (!this.registered) return
    this.registered = false
    await this.request('DELETE', `/v1/me/endpoints/${encodeURIComponent(this.endpointId)}`).catch(() => 0)
  }

  // Jeden neuen Fehlerstatus einmal ins Log, den ersten Erfolg auch
  private note(status: number, what: string): boolean {
    if (ok(status)) {
      if (this.failed !== 0) this.log(`Präsenz: ${what} angenommen (HTTP ${status})`)
      this.failed = 0
      return true
    }
    if (status !== -1 && status !== this.failed) this.log(`Präsenz: ${what} abgelehnt (HTTP ${status || 'Netzfehler'})`)
    if (status !== -1) this.failed = status
    return false
  }
}
