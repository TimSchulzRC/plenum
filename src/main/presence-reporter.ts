// Präsenz ohne Web-App selbst melden. Mit Web-App meldet sie den Nutzer als aktiv (Plenum gibt ihr alle 30 s
// Bescheid, solange er am Rechner ist). Läuft ein Konto ohne Web-App (Hauptkonto mit „Web-App nur bei
// Bedarf“, Gastmandant ohne Web-App), übernimmt das dieser Melder beim Präsenzdienst (Adresse
// unifiedPresence aus authz, Bearer presence.teams.microsoft.com).
//
// Ablauf nach der öffentlichen Referenz purple-teams (teams_messages.c):
//  1. PUT {presence}/v1/me/endpoints/ mit {id, availability: Available, activity: Available,
//     activityReporting: Transport, deviceType: Desktop}: legt diesen Endpunkt an. Erst danach wirkt (2).
//  2. POST {presence}/v1/me/reportmyactivity/ mit {endpointId, isActive}: aktiv oder inaktiv, alle 120 s und
//     sofort beim Wechsel. Teams zeigt den Nutzer dann als verfügbar oder nach Inaktivität als abwesend.
//     404: Endpunkt weg, neu anlegen.
//  3. Beim Beenden einmal isActive: false, damit der Endpunkt nicht bis zu seinem Ablauf als aktiv zählt.
//
// Die Endpunkt-ID bleibt je Konto gleich (abgeleitet aus der Konto-ID), sonst legte jeder Start einen
// weiteren an („Endpoint limit exceeded“ in der Referenz). Den Status, den der Nutzer selbst setzt
// (forceavailability), berührt der Melder nicht.
//
// Ohne Electron-Abhängigkeit, damit die Tests sie laden können.
import { createHash } from 'node:crypto'

// Takt der Meldungen, wie in der Referenz
export const REPORT_EVERY = 120_000
// Endpunkt so oft neu anlegen, falls der Dienst ihn still verworfen hat
export const ENDPOINT_EVERY = 15 * 60_000
// So lange ohne Eingabe gilt der Nutzer als inaktiv (Teams zeigt nach 5 min „Abwesend“)
export const INACTIVE_AFTER = 5 * 60
export const SUMMARY_EVERY = 10 * 60_000

export const ENDPOINTS_PATH = '/v1/me/endpoints/'
export const ACTIVITY_PATH = '/v1/me/reportmyactivity/'

// HTTP-Status, 0 bei Netzfehler, -1 wenn noch kein Präsenz-Token oder keine Adresse da ist
export type PresenceRequest = (method: 'PUT' | 'POST', path: string, body: unknown) => Promise<number>

export interface PresenceDeps {
  endpointId: string
  request: PresenceRequest
  log(line: string): void
  now?: () => number
}

export interface PresenceStats {
  // Meldungen an reportmyactivity, davon angenommen (2xx)
  reports: number
  accepted: number
  active: number
  inactive: number
  // PUT endpoints, davon angenommen
  endpoints: number
  endpointsAccepted: number
  // Antworten je HTTP-Status (0: Netzfehler)
  statuses: Record<string, number>
}

export interface PresenceDebug extends PresenceStats {
  running: boolean
  registered: boolean
  lastActive?: boolean
  lastStatus?: number
}

function emptyStats(): PresenceStats {
  return { reports: 0, accepted: 0, active: 0, inactive: 0, endpoints: 0, endpointsAccepted: 0, statuses: {} }
}

// Gleiche ID bei jedem Start, als UUID geschrieben
export function endpointIdFor(accountId: string): string {
  const h = createHash('sha256').update(`plenum-presence:${accountId}`).digest('hex')
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export function endpointBody(id: string): Record<string, unknown> {
  return { id, availability: 'Available', activity: 'Available', activityReporting: 'Transport', deviceType: 'Desktop' }
}

export function isActive(idleSeconds: number, locked = false): boolean {
  return !locked && idleSeconds < INACTIVE_AFTER
}

const ok = (s: number) => s >= 200 && s < 300

// Wartezeit nach einem Fehler, bevor der nächste Versuch läuft
export function retryAfter(status: number): number {
  if (status === 429) return 5 * 60_000
  if (status === 401 || status === 403) return 60_000
  return 30_000
}

export class PresenceReporter {
  private running = false
  private registeredAt = 0
  private lastReport = 0
  private lastActive?: boolean
  private lastStatus?: number
  private busy = false
  private retryAt = 0
  private summaryAt = 0
  private firstLogged = false
  private readonly failLogged = new Set<number>()
  private stats = emptyStats()
  private totals = emptyStats()
  private readonly deps: PresenceDeps
  private readonly now: () => number

  // Ohne Parameter-Properties: Die Tests laden die Datei ohne Übersetzung (node --test)
  constructor(deps: PresenceDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
  }

  get isRunning(): boolean {
    return this.running
  }

  // Aufruf alle 30 s mit dem aktuellen Zustand. Meldet nur, wenn es fällig ist oder sich etwas geändert hat.
  async update(active: boolean): Promise<void> {
    const t = this.now()
    if (!this.running) {
      this.running = true
      this.summaryAt = t
    }
    this.maybeSummary(t)
    if (this.busy || t < this.retryAt) return
    const needEndpoint = !this.registeredAt || t - this.registeredAt >= ENDPOINT_EVERY
    const due = needEndpoint || active !== this.lastActive || t - this.lastReport >= REPORT_EVERY
    if (!due) return
    this.busy = true
    try {
      if (needEndpoint) {
        const s = await this.deps.request('PUT', ENDPOINTS_PATH, endpointBody(this.deps.endpointId))
        if (s === -1 || !this.running) return
        this.count(s, 'endpoint')
        if (!ok(s)) return this.failed(s, 'Endpunkt')
        this.registeredAt = t
      }
      const s = await this.deps.request('POST', ACTIVITY_PATH, { endpointId: this.deps.endpointId, isActive: active })
      if (s === -1 || !this.running) return
      this.count(s, active ? 'active' : 'inactive')
      if (s === 404) {
        // Endpunkt verworfen: beim nächsten Takt neu anlegen, nicht erst nach ENDPOINT_EVERY
        this.registeredAt = 0
        this.lastActive = undefined
        return
      }
      if (!ok(s)) return this.failed(s, 'Meldung')
      if (!this.firstLogged) {
        this.firstLogged = true
        this.deps.log(`Präsenz selbst gemeldet: ${active ? 'aktiv' : 'inaktiv'}, HTTP ${s}`)
      }
      this.lastReport = t
      this.lastActive = active
      this.retryAt = 0
    } finally {
      this.busy = false
    }
  }

  // Aufhören. Wurde zuletzt aktiv gemeldet, einmal inaktiv melden. Das Versprechen löst immer auf.
  async stop(): Promise<void> {
    if (!this.running) return
    this.running = false
    const wasActive = !!this.registeredAt && this.lastActive === true
    this.registeredAt = 0
    this.lastActive = undefined
    this.lastReport = 0
    this.retryAt = 0
    this.summary(this.now())
    if (!wasActive) return
    const s = await this.deps.request('POST', ACTIVITY_PATH, { endpointId: this.deps.endpointId, isActive: false }).catch(() => 0)
    this.deps.log(`Präsenz: Abmeldung (inaktiv) HTTP ${s}`)
  }

  debug(): PresenceDebug {
    return { running: this.running, registered: !!this.registeredAt, lastActive: this.lastActive, lastStatus: this.lastStatus, ...this.totals, statuses: { ...this.totals.statuses } }
  }

  private count(status: number, kind: 'endpoint' | 'active' | 'inactive'): void {
    this.lastStatus = status
    for (const s of [this.stats, this.totals]) {
      s.statuses[status] = (s.statuses[status] ?? 0) + 1
      if (kind === 'endpoint') {
        s.endpoints++
        if (ok(status)) s.endpointsAccepted++
      } else {
        s.reports++
        if (ok(status)) s.accepted++
        if (kind === 'active') s.active++
        else s.inactive++
      }
    }
  }

  private failed(status: number, what: string): void {
    this.retryAt = this.now() + retryAfter(status)
    if (status === 401 || status === 403) this.registeredAt = 0
    if (this.failLogged.has(status)) return
    this.failLogged.add(status)
    this.deps.log(`Präsenz: ${what} abgelehnt, HTTP ${status || 'Netzfehler'}`)
  }

  private maybeSummary(t: number): void {
    if (t - this.summaryAt >= SUMMARY_EVERY) this.summary(t)
  }

  private summary(t: number): void {
    const s = this.stats
    this.stats = emptyStats()
    const minutes = Math.max(1, Math.round((t - this.summaryAt) / 60_000))
    this.summaryAt = t
    if (s.reports === 0 && s.endpoints === 0) return
    const statuses = Object.entries(s.statuses).map(([k, n]) => `${k === '0' ? 'Netz' : k} ×${n}`).join(', ')
    this.deps.log(
      `Präsenz ${minutes} min: Meldungen ${s.reports} (aktiv ${s.active}, inaktiv ${s.inactive}), angenommen ${s.accepted}, Endpunkt ${s.endpointsAccepted}/${s.endpoints}, HTTP ${statuses}`
    )
  }
}
