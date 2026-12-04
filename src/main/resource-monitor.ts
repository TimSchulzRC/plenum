// Misst RAM und CPU der App in festen Fenstern: je Web-App (Hauptkonto, Gastmandant), eigene
// Fenster, Hauptprozess, GPU- und Hilfsprozesse. Ergebnis als Ereignis resource_usage und als
// Zeile im Log (Dev- und PR-Builds senden keine Nutzungsdaten).
//
// Messfenster: app.getAppMetrics() zu Beginn und am Ende, CPU aus der Differenz der CPU-Sekunden
// je Prozess, RAM am Ende. Dazwischen nur ein billiger Blick alle 30 s, ob ein Anruf lief, die
// Person den Rechner bediente oder ein Fenster sichtbar war.
// PLENUM_RESOURCE_WINDOW_S setzt die Länge des Fensters (zum Testen, mindestens 10 s).
import { app, powerMonitor, webContents, type BrowserWindow, type WebContents } from 'electron'
import type { AccountService } from './account'
import { analytics } from './analytics'
import type { CallManager } from './calls'
import { log } from './log'
import { summarizeUsage, usageLine, usageProps, type Ownership, type ProcSample } from './resource-usage'

const DEFAULT_WINDOW_S = 600
// Erstes Fenster erst nach dem Start, wenn die Web-Apps geladen sind
const START_DELAY_S = 120
const CHECK_MS = 30_000
// Ab so vielen Sekunden ohne Eingabe gilt die Person als abwesend (wie bei der Präsenz)
const IDLE_S = 120

interface Deps {
  accounts: () => Iterable<AccountService>
  calls: () => CallManager | undefined
  uiWindows: Set<BrowserWindow>
}

function windowSeconds(): number {
  const v = Number(process.env.PLENUM_RESOURCE_WINDOW_S)
  return Number.isFinite(v) && v >= 10 ? v : DEFAULT_WINDOW_S
}

function sample(): ProcSample[] {
  return app.getAppMetrics().map((m) => ({
    pid: m.pid,
    created: m.creationTime,
    type: m.type,
    cpuSeconds: m.cpu.cumulativeCPUUsage,
    percentCpu: m.cpu.percentCPUUsage,
    memoryKb: m.memory.workingSetSize
  }))
}

// Prozesse eines WebContents: der eigene und die aller Frames (fremde Frames laufen
// mit Site Isolation in eigenen Prozessen)
function pidsOf(wc: WebContents, into: Set<number>): void {
  try {
    if (wc.isDestroyed()) return
    const own = wc.getOSProcessId()
    if (own > 0) into.add(own)
    for (const f of wc.mainFrame.framesInSubtree) if (f.osProcessId > 0) into.add(f.osProcessId)
  } catch {
    /* Frame gerade weg */
  }
}

function ownership(deps: Deps): Ownership {
  const all = webContents.getAllWebContents()
  const apps: Ownership['apps'] = []
  for (const acct of deps.accounts()) {
    if (!acct.engine.webContents) continue
    // Web-App und ihre Anmeldefenster teilen sich die Session des Kontos
    const pids = new Set<number>()
    for (const wc of all) if (wc.session === acct.engine.ses) pidsOf(wc, pids)
    apps.push({ guest: !!acct.record.parentId, ready: acct.engine.status === 'ready', pids: [...pids] })
  }
  const ui = new Set<number>()
  for (const win of deps.uiWindows) if (!win.isDestroyed()) pidsOf(win.webContents, ui)
  return { apps, uiPids: [...ui] }
}

export function startResourceMonitor(deps: Deps): void {
  const seconds = windowSeconds()
  let flags = { inCall: false, userActive: false, uiVisible: false }
  const check = () => {
    try {
      const calls = deps.calls()
      if (calls && (calls.state || calls.incoming)) flags.inCall = true
      if (powerMonitor.getSystemIdleTime() < IDLE_S) flags.userActive = true
      for (const win of deps.uiWindows) if (!win.isDestroyed() && win.isVisible() && !win.isMinimized()) flags.uiVisible = true
    } catch (e) {
      log.warn('Ressourcen', (e as Error).message)
    }
  }
  let prev: ProcSample[] = []
  let startedAt = 0
  // Das Ende eines Fensters ist der Anfang des nächsten
  const begin = (procs: ProcSample[], at: number) => {
    prev = procs
    startedAt = at
    flags = { inCall: false, userActive: false, uiVisible: false }
    check()
  }
  const finish = () => {
    let now: ProcSample[] = []
    const endedAt = Date.now()
    try {
      check()
      now = sample()
      const summary = summarizeUsage(prev, now, ownership(deps), { endedAt, seconds: (endedAt - startedAt) / 1000, ...flags })
      log.info(usageLine(summary))
      analytics.track('resource_usage', usageProps(summary))
    } catch (e) {
      log.warn('Ressourcen', (e as Error).message)
    }
    begin(now, endedAt)
  }
  setTimeout(() => {
    begin(sample(), Date.now())
    setInterval(check, CHECK_MS).unref()
    setInterval(finish, seconds * 1000).unref()
  }, Math.min(START_DELAY_S, seconds) * 1000).unref()
}
