import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cpuPercent, summarizeUsage, usageLine, usageProps, type ProcSample, type WindowInfo } from '../src/main/resource-usage.ts'

const END = 1_000_000
const W: WindowInfo = { endedAt: END, seconds: 100, inCall: false, userActive: true, uiVisible: false }

function proc(pid: number, type: string, cpuSeconds: number, mb: number, created = 0): ProcSample {
  return { pid, created, type, cpuSeconds, percentCpu: 99, memoryKb: mb * 1024 }
}

test('CPU kommt aus der Differenz der CPU-Sekunden über das Fenster', () => {
  const prev = new Map([[1, proc(1, 'Tab', 10, 0)]])
  // 2 s CPU in 100 s: 2 % eines Kerns
  assert.equal(cpuPercent(proc(1, 'Tab', 12, 0), prev, W), 2)
})

test('Im Fenster gestarteter Prozess zählt ab seinem Start', () => {
  const started = END - 50_000
  assert.equal(cpuPercent(proc(2, 'Tab', 5, 0, started), new Map(), W), 5)
})

test('Wiederverwendeter pid nimmt nicht die CPU-Sekunden des alten Prozesses als Basis', () => {
  const prev = new Map([[3, proc(3, 'Tab', 400, 0, 1)]])
  const fresh = proc(3, 'Tab', 1, 0, END - 10_000)
  assert.equal(cpuPercent(fresh, prev, W), 1)
})

test('Ohne CPU-Sekunden und ohne Basis gilt der Wert von Electron', () => {
  const p: ProcSample = { pid: 4, created: 0, type: 'Tab', percentCpu: 3.5, memoryKb: 0 }
  assert.equal(cpuPercent(p, new Map(), W), 3.5)
  assert.equal(cpuPercent(proc(5, 'Tab', 7, 0, 0), new Map(), W), 99)
})

test('Prozesse gehen an Web-App, Fenster oder Hilfsprozess, jeder genau einmal', () => {
  const prev = [proc(1, 'Browser', 0, 0), proc(10, 'Tab', 0, 0), proc(11, 'Tab', 0, 0), proc(20, 'Tab', 0, 0), proc(30, 'Tab', 0, 0), proc(40, 'GPU', 0, 0), proc(50, 'Utility', 0, 0), proc(60, 'Tab', 0, 0)]
  const now = [
    proc(1, 'Browser', 1, 150),
    proc(10, 'Tab', 2, 400),
    // fremder Frame der Web-App des Hauptkontos
    proc(11, 'Tab', 1, 60),
    proc(20, 'Tab', 0.5, 300),
    proc(30, 'Tab', 0.3, 200),
    proc(40, 'GPU', 0.4, 120),
    proc(50, 'Utility', 0.1, 40),
    // Renderer ohne bekanntes Fenster
    proc(60, 'Tab', 0.2, 80)
  ]
  const s = summarizeUsage(prev, now, { apps: [{ guest: false, ready: true, pids: [10, 11] }, { guest: true, ready: true, pids: [20, 10] }], uiPids: [30, 20] }, W)
  assert.deepEqual(
    s.apps.map((a) => [a.guest, a.mb, a.cpu, a.procs]),
    [
      [false, 460, 3, 2],
      [true, 300, 0.5, 1]
    ]
  )
  assert.deepEqual(s.roles.browser, { mb: 150, cpu: 1, procs: 1 })
  assert.deepEqual(s.roles.ui, { mb: 200, cpu: 0.3, procs: 1 })
  assert.deepEqual(s.roles.gpu, { mb: 120, cpu: 0.4, procs: 1 })
  assert.deepEqual(s.roles.utility, { mb: 40, cpu: 0.1, procs: 1 })
  assert.deepEqual(s.roles.other, { mb: 80, cpu: 0.2, procs: 1 })
  assert.equal(s.total.procs, 8)
  assert.equal(Math.round(s.total.mb), 1350)
})

test('Eigenschaften: Mittel je Web-App getrennt nach Hauptkonto und Gast, keine IDs', () => {
  const now = [proc(10, 'Tab', 3, 400), proc(20, 'Tab', 1, 300), proc(21, 'Tab', 2, 250), proc(22, 'Tab', 0, 50), proc(1, 'Browser', 0.5, 100)]
  const s = summarizeUsage([], now, { apps: [{ guest: false, ready: true, pids: [10] }, { guest: true, ready: true, pids: [20, 22] }, { guest: true, ready: false, pids: [21] }], uiPids: [] }, { ...W, endedAt: 0, inCall: true })
  const p = usageProps(s)
  assert.equal(p.in_call, true)
  assert.equal(p.main_apps, 1)
  assert.equal(p.guest_apps, 2)
  assert.equal(p.apps_loading, 1)
  assert.equal(p.main_app_mb, 400)
  assert.equal(p.main_app_cpu, 3)
  assert.equal(p.guest_app_mb, 300)
  assert.equal(p.guest_app_procs, 1.5)
  assert.equal(p.apps_mb, 1000)
  assert.equal(p.browser_mb, 100)
  assert.equal(p.window_s, 100)
  for (const v of Object.values(p)) assert.ok(typeof v === 'number' || typeof v === 'boolean', `nur Zahlen und Schalter: ${v}`)
})

test('Ohne Gastmandant fehlen die Gast-Werte statt 0', () => {
  const s = summarizeUsage([], [proc(10, 'Tab', 0, 400)], { apps: [{ guest: false, ready: true, pids: [10] }], uiPids: [] }, W)
  const p = usageProps(s)
  assert.equal(p.guest_apps, 0)
  assert.equal('guest_app_mb' in p, false)
  assert.equal(p.main_app_mb, 400)
})

test('Logzeile nennt Rollen und Anrufstatus', () => {
  const s = summarizeUsage([], [proc(1, 'Browser', 0, 150), proc(10, 'Tab', 0, 400)], { apps: [{ guest: true, ready: false, pids: [10] }], uiPids: [] }, W)
  const line = usageLine(s)
  assert.match(line, /^Ressourcen 100 s \(Anruf nein, Bedienung ja, Fenster sichtbar nein\)/)
  assert.match(line, /Anmeldefenster Gast \(lädt\) 400 MB 99 % \[1 P\]/)
  assert.match(line, /Hauptprozess 150 MB/)
  assert.match(line, /gesamt 550 MB/)
  assert.match(usageLine(summarizeUsage([], [], { apps: [], uiPids: [] }, W)), /Anmeldefenster keine;/)
})
