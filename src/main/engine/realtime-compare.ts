// Schattenbetrieb des eigenen Trouter-Clients: Vergleicht die Echtzeit-Ereignisse, die über die Web-App
// (Mitlesen ihres WebSockets) und über den eigenen Client ankommen. Gezählt wird je Quelle, wie viele
// Ereignisse kamen, wie viele nur bei einer Quelle ankamen und wie viel später der eigene Client war.
// Nur Zahlen und Arten, nie Inhalte oder Chat-IDs.
//
// Ohne Electron-Abhängigkeit, damit node --test die Datei direkt laden kann.
import type { RealtimeKey, RealtimeKind } from './realtime'

export type Source = 'web' | 'own'

// So lange wartet ein Ereignis auf die andere Quelle, dann zählt es als „nur bei einer Quelle“
export const MATCH_WINDOW = 60_000
// So lange gelten Schlüssel als gesehen (doppelte Zustellung über dieselbe Quelle)
const SEEN_FOR = 5 * 60_000
// Ab so viel Verzögerung zwischen beiden Quellen eine eigene Logzeile
export const LATE_MS = 2_000

interface Pending {
  source: Source
  at: number
  kind: RealtimeKind
  // Beide Quellen liefen, seit das Ereignis kam (sonst zählt ein fehlendes Gegenstück nicht)
  bothUp: boolean
}

export interface CompareStats {
  web: number
  own: number
  both: number
  onlyWeb: number
  onlyOwn: number
  // Fehlte das Gegenstück, während eine Quelle nicht lief: nicht als Abweichung gezählt
  skipped: number
  // Doppelt über dieselbe Quelle
  duplicates: number
  // Verzögerungen eigen minus Web in ms (positiv: der eigene Client war später)
  delays: number[]
  onlyWebKinds: Partial<Record<RealtimeKind, number>>
  onlyOwnKinds: Partial<Record<RealtimeKind, number>>
}

export interface Mismatch {
  source: Source
  kind: RealtimeKind
}

function emptyStats(): CompareStats {
  return { web: 0, own: 0, both: 0, onlyWeb: 0, onlyOwn: 0, skipped: 0, duplicates: 0, delays: [], onlyWebKinds: {}, onlyOwnKinds: {} }
}

export class RealtimeCompare {
  private pending = new Map<string, Pending>()
  // Schlüssel, die schon beide Quellen hatten oder abgelaufen sind: Wiederholungen zählen als doppelt
  private done = new Map<string, number>()
  private stats = emptyStats()
  private readonly now: () => number
  private readonly up: (s: Source) => boolean

  private readonly onLate?: (kind: RealtimeKind, ms: number) => void
  // Gesamtzahlen seit dem Start (Diagnose), take() setzt sie nicht zurück
  readonly totals = { web: 0, own: 0, both: 0, onlyWeb: 0, onlyOwn: 0 }

  // up: Läuft die Quelle gerade (Web-App offen, eigener Client registriert)?
  // onLate: Beide Quellen hatten das Ereignis, aber mehr als LATE_MS auseinander (eigen minus Web).
  constructor(up: (s: Source) => boolean, opts: { now?: () => number; onLate?: (kind: RealtimeKind, ms: number) => void } = {}) {
    this.up = up
    this.now = opts.now ?? Date.now
    this.onLate = opts.onLate
  }

  // Ereignisse einer Quelle. Gibt die zurück, deren Gegenstück jetzt endgültig fehlt (für das Log).
  add(source: Source, keys: RealtimeKey[]): Mismatch[] {
    const t = this.now()
    const out = this.expire(t)
    for (const k of keys) {
      if (this.done.has(k.key)) {
        this.stats.duplicates++
        continue
      }
      const p = this.pending.get(k.key)
      if (p && p.source === source) {
        this.stats.duplicates++
        continue
      }
      this.stats[source]++
      this.totals[source]++
      if (p) {
        this.pending.delete(k.key)
        this.done.set(k.key, t)
        this.stats.both++
        const ownAt = source === 'own' ? t : p.at
        const webAt = source === 'web' ? t : p.at
        this.stats.delays.push(ownAt - webAt)
        this.totals.both++
        if (Math.abs(ownAt - webAt) > LATE_MS) this.onLate?.(k.kind, ownAt - webAt)
        continue
      }
      this.pending.set(k.key, { source, at: t, kind: k.kind, bothUp: this.up('web') && this.up('own') })
    }
    return out
  }

  // Abgelaufene Einzelgänger auswerten (auch vom Takt aus aufrufen)
  expire(t = this.now()): Mismatch[] {
    const out: Mismatch[] = []
    for (const [key, p] of this.pending) {
      if (t - p.at < MATCH_WINDOW) continue
      this.pending.delete(key)
      this.done.set(key, t)
      const other: Source = p.source === 'web' ? 'own' : 'web'
      // Fehlte die andere Quelle beim Eingang oder jetzt, sagt das Fehlen nichts über den Client
      if (!p.bothUp || !this.up(other)) {
        this.stats.skipped++
        continue
      }
      if (p.source === 'web') {
        this.stats.onlyWeb++
        this.totals.onlyWeb++
        this.stats.onlyWebKinds[p.kind] = (this.stats.onlyWebKinds[p.kind] ?? 0) + 1
      } else {
        this.stats.onlyOwn++
        this.totals.onlyOwn++
        this.stats.onlyOwnKinds[p.kind] = (this.stats.onlyOwnKinds[p.kind] ?? 0) + 1
      }
      out.push({ source: p.source, kind: p.kind })
    }
    for (const [key, at] of this.done) if (t - at > SEEN_FOR) this.done.delete(key)
    return out
  }

  // Stand seit der letzten Zusammenfassung abgeben und neu zählen
  take(): CompareStats {
    this.expire()
    const s = this.stats
    this.stats = emptyStats()
    return s
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[i]
}

function kinds(k: Partial<Record<RealtimeKind, number>>): string {
  const parts = Object.entries(k).map(([kind, n]) => `${kind} ${n}`)
  return parts.length ? ` (${parts.join(', ')})` : ''
}

// Zusammenfassung als eine Logzeile, nur Zahlen
export function summaryLine(s: CompareStats, minutes: number): string {
  const sorted = [...s.delays].sort((a, b) => a - b)
  const mean = sorted.length ? Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length) : 0
  const total = s.both + s.onlyWeb + s.onlyOwn
  const share = total ? ((100 * (s.onlyWeb + s.onlyOwn)) / total).toFixed(1) : '0.0'
  return (
    `Trouter-Vergleich ${minutes} min: Web ${s.web}, eigen ${s.own}, beide ${s.both}, ` +
    `nur Web ${s.onlyWeb}${kinds(s.onlyWebKinds)}, nur eigen ${s.onlyOwn}${kinds(s.onlyOwnKinds)}, Anteil nur eine Quelle ${share} %, ` +
    `Verzögerung eigen-Web Mittel ${mean} ms, Median ${percentile(sorted, 50)} ms, p90 ${percentile(sorted, 90)} ms, ` +
    `nicht gewertet ${s.skipped}, doppelt ${s.duplicates}`
  )
}
