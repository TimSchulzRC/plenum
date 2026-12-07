// Auswertung der Prozessmessung (resource_usage): ordnet die Prozesse aus app.getAppMetrics()
// den Fenstern in der Sitzung eines Kontos (Anmeldefenster), den eigenen Fenstern und den Hilfsprozessen
// von Electron zu und
// rechnet RAM und CPU je Rolle aus. Ohne Electron, damit die Tests sie direkt aufrufen können.
// Die Messung selbst steht in resource-monitor.ts, die Eigenschaften in docs/analytics.md.
import type { AnalyticsProps } from '@shared/analytics'

// Ein Prozess zu einem Zeitpunkt, aus Electrons ProcessMetric
export interface ProcSample {
  pid: number
  // Startzeit in ms, unterscheidet einen wiederverwendeten pid
  created: number
  type: string
  // CPU-Sekunden seit Start des Prozesses (cpu.cumulativeCPUUsage)
  cpuSeconds?: number
  // Ersatz, wenn cpuSeconds fehlt: CPU in % seit dem letzten Aufruf von getAppMetrics
  percentCpu: number
  // Arbeitsspeicher in KB (memory.workingSetSize)
  memoryKb: number
}

// Wem welche Prozesse gehören, am Ende des Messfensters
export interface Ownership {
  apps: { guest: boolean; ready: boolean; pids: number[] }[]
  uiPids: number[]
}

export interface WindowInfo {
  // Ende des Fensters in ms
  endedAt: number
  seconds: number
  // Lief oder klingelte im Fenster ein Anruf?
  inCall: boolean
  // Hat die Person im Fenster den Rechner bedient?
  userActive: boolean
  // War ein eigenes Fenster sichtbar?
  uiVisible: boolean
}

export interface Load {
  mb: number
  // Prozent eines Kerns im Mittel über das Fenster
  cpu: number
  procs: number
}

export type SharedRole = 'browser' | 'ui' | 'gpu' | 'utility' | 'other'

export interface UsageSummary extends WindowInfo {
  apps: (Load & { guest: boolean; ready: boolean })[]
  roles: Record<SharedRole, Load>
  total: Load
}

const empty = (): Load => ({ mb: 0, cpu: 0, procs: 0 })

function add(to: Load, mb: number, cpu: number): void {
  to.mb += mb
  to.cpu += cpu
  to.procs++
}

// CPU eines Prozesses im Fenster, in Prozent eines Kerns
export function cpuPercent(p: ProcSample, prev: Map<number, ProcSample>, w: Pick<WindowInfo, 'endedAt' | 'seconds'>): number {
  if (w.seconds <= 0) return 0
  const before = prev.get(p.pid)
  if (p.cpuSeconds !== undefined) {
    if (before && before.created === p.created && before.cpuSeconds !== undefined) return (Math.max(0, p.cpuSeconds - before.cpuSeconds) / w.seconds) * 100
    // Erst im Fenster gestartet: alles seit dem Start fällt ins Fenster
    if (p.created >= w.endedAt - w.seconds * 1000) return (p.cpuSeconds / w.seconds) * 100
  }
  return p.percentCpu
}

function sharedRole(type: string): SharedRole {
  if (type === 'Browser') return 'browser'
  if (type === 'GPU') return 'gpu'
  if (type === 'Utility') return 'utility'
  return 'other'
}

// Ordnet jeden Prozess genau einer Rolle zu: zuerst den Anmeldefenstern der Konten, dann den eigenen
// Fenstern, dann nach Prozesstyp. Ein Renderer, der zu keinem bekannten Fenster gehört (etwa ein Worker
// oder DevTools), zählt als „other“.
export function summarizeUsage(prev: ProcSample[], now: ProcSample[], owners: Ownership, w: WindowInfo): UsageSummary {
  const before = new Map(prev.map((p) => [p.pid, p]))
  const appOf = new Map<number, number>()
  owners.apps.forEach((a, i) => {
    for (const pid of a.pids) if (!appOf.has(pid)) appOf.set(pid, i)
  })
  const ui = new Set(owners.uiPids)
  const apps = owners.apps.map((a) => ({ guest: a.guest, ready: a.ready, ...empty() }))
  const roles: Record<SharedRole, Load> = { browser: empty(), ui: empty(), gpu: empty(), utility: empty(), other: empty() }
  const total = empty()
  for (const p of now) {
    const mb = p.memoryKb / 1024
    const cpu = cpuPercent(p, before, w)
    add(total, mb, cpu)
    const app = appOf.get(p.pid)
    if (app !== undefined) add(apps[app], mb, cpu)
    else add(roles[ui.has(p.pid) ? 'ui' : sharedRole(p.type)], mb, cpu)
  }
  return { ...w, apps, roles, total }
}

const mb = (v: number): number => Math.round(v)
const pct = (v: number): number => Math.round(v * 10) / 10

function average(list: Load[]): Load | undefined {
  if (!list.length) return undefined
  const sum = list.reduce((s, l) => ({ mb: s.mb + l.mb, cpu: s.cpu + l.cpu, procs: s.procs + l.procs }), empty())
  return { mb: sum.mb / list.length, cpu: sum.cpu / list.length, procs: sum.procs / list.length }
}

// Eigenschaften für das Ereignis resource_usage. Fenster der Konten (bis Dezember 2026 die Teams-Web-Apps,
// heute nur Anmeldefenster) als Mittel je Konto, getrennt nach Hauptkonto und Gastmandant; alles andere als
// Summe der Rolle.
export function usageProps(s: UsageSummary): AnalyticsProps {
  const main = s.apps.filter((a) => !a.guest)
  const guest = s.apps.filter((a) => a.guest)
  const props: AnalyticsProps = {
    window_s: Math.round(s.seconds),
    in_call: s.inCall,
    user_active: s.userActive,
    ui_visible: s.uiVisible,
    main_apps: main.length,
    guest_apps: guest.length,
    apps_loading: s.apps.filter((a) => !a.ready).length,
    apps_mb: mb(s.apps.reduce((n, a) => n + a.mb, 0)),
    apps_cpu: pct(s.apps.reduce((n, a) => n + a.cpu, 0))
  }
  for (const [prefix, list] of [['main_app', main], ['guest_app', guest]] as const) {
    const avg = average(list)
    if (!avg) continue
    props[`${prefix}_mb`] = mb(avg.mb)
    props[`${prefix}_cpu`] = pct(avg.cpu)
    props[`${prefix}_procs`] = pct(avg.procs)
  }
  for (const [role, load] of Object.entries(s.roles)) {
    props[`${role}_mb`] = mb(load.mb)
    props[`${role}_cpu`] = pct(load.cpu)
  }
  props.other_procs = s.roles.other.procs
  props.total_mb = mb(s.total.mb)
  props.total_cpu = pct(s.total.cpu)
  return props
}

const yn = (v: boolean): string => (v ? 'ja' : 'nein')
const fmt = (l: Load): string => `${mb(l.mb)} MB ${pct(l.cpu)} %`

// Eine Zeile fürs Log, ohne Namen oder IDs. CPU in Prozent eines Kerns, gemittelt über das Fenster.
export function usageLine(s: UsageSummary): string {
  const apps = s.apps.length ? s.apps.map((a) => `${a.guest ? 'Gast' : 'Haupt'}${a.ready ? '' : ' (lädt)'} ${fmt(a)} [${a.procs} P]`).join(', ') : 'keine'
  const r = s.roles
  return (
    `Ressourcen ${Math.round(s.seconds)} s (Anruf ${yn(s.inCall)}, Bedienung ${yn(s.userActive)}, Fenster sichtbar ${yn(s.uiVisible)}): ` +
    `Anmeldefenster ${apps}; Hauptprozess ${fmt(r.browser)}; Fenster ${fmt(r.ui)} [${r.ui.procs} P]; GPU ${fmt(r.gpu)}; ` +
    `Dienste ${fmt(r.utility)} [${r.utility.procs} P]; Sonstige ${fmt(r.other)} [${r.other.procs} P]; gesamt ${fmt(s.total)}`
  )
}
