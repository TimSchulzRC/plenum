import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { CallNotesLive } from '@shared/types'
import { WAV_RATE } from './wav'

// Text während des Anrufs (Experiment callNotesLab): ein eigener Prozess des Hilfsprogramms
// native/call-notes mit --live. Er bekommt beide Tonspuren als Strom und schickt vorläufige und
// endgültige Ergebnisse, sobald Speech sie hat. Der Hilfsprozess für die Mitschrift nach dem Anruf
// (NotesHelper) bleibt davon unberührt: Er arbeitet Anfragen nacheinander ab und wäre während einer
// langen Mitschrift taub für den Ton.

export interface LiveSegment {
  // Beginn und Ende, ms seit 1970
  from: number
  to: number
  text: string
}

export interface LiveResult {
  track: 'me' | 'others'
  // Vorläufig: ersetzt das vorige vorläufige Ergebnis dieser Spur. Endgültig: schließt es ab.
  final: boolean
  segments: LiveSegment[]
}

export interface LiveHandlers {
  result(r: LiveResult): void
  status(s: CallNotesLive): void
}

export interface LiveSession {
  // Ein Stück Ton beider Spuren (16 kHz, 16 Bit, mono, gleich lang). at: Zeitpunkt am Ende des Stücks.
  audio(me: Uint8Array, others: Uint8Array, at: number): void
  // Letzte Ergebnisse abwarten, dann beenden
  stop(): Promise<void>
}

export interface LiveOptions {
  log: { info(...a: unknown[]): void; warn(...a: unknown[]): void }
  helloTimeout?: number
  // Start bis „live“, ohne das Laden des Sprachmodells
  startTimeout?: number
  stopTimeout?: number
}

type Line = { id?: string; ready?: boolean; live?: boolean; progress?: string; error?: string; message?: string; track?: string; final?: boolean; segments?: { start: number; end: number; text: string }[] }

// Hängt der Helfer, staut sich der Ton im Puffer. Ab hier fällt er weg statt den Speicher zu füllen.
const MAX_BUFFERED = 2 * 1024 * 1024

export class LiveNotes implements LiveSession {
  private readonly proc: ChildProcessWithoutNullStreams
  private state: CallNotesLive['state'] = 'starting'
  // Zeitpunkt des ersten Tons, den der Helfer bekam: Seine Zeiten zählen ab hier
  private base?: number
  private timer?: NodeJS.Timeout
  private stopped?: () => void
  private dropped = false
  private readonly h: LiveHandlers
  private readonly o: LiveOptions

  constructor(bin: string, locale: string, h: LiveHandlers, o: LiveOptions) {
    this.h = h
    this.o = o
    this.proc = spawn(bin, ['--live'], { stdio: ['pipe', 'pipe', 'pipe'] })
    const proc = this.proc
    proc.stdin.on('error', () => undefined)
    proc.stderr.on('data', (d) => o.log.warn('[notes live]', String(d).slice(0, 300)))
    proc.on('error', (e) => this.fail('failed', e.message))
    proc.on('exit', (code, signal) => {
      clearTimeout(this.timer)
      if (this.state === 'stopped' || this.state === 'failed') return this.stopped?.()
      this.fail('failed', `exit ${code ?? signal}`)
    })
    this.arm(o.helloTimeout ?? 15_000, 'no hello')
    h.status({ state: 'starting' })
    createInterface({ input: proc.stdout }).on('line', (line) => {
      let m: Line
      try {
        m = JSON.parse(line)
      } catch {
        return
      }
      if (m.ready) {
        this.arm(o.startTimeout ?? 60_000, 'no start')
        this.send({ id: 'start', op: 'start', locale })
      } else if (m.track === 'me' || m.track === 'others') this.result(m)
      else if (m.error) this.fail(m.error, m.message ?? m.error)
      else if (m.id === 'start' && m.progress === 'download') {
        // Das Sprachmodell lädt nur beim ersten Mal, kann aber dauern
        this.arm(10 * 60_000, 'download')
        this.setState({ state: 'download' })
      } else if (m.id === 'start' && m.live) {
        clearTimeout(this.timer)
        if (this.state === 'starting' || this.state === 'download') this.setState({ state: 'running' })
      } else if (m.id === 'stop') this.end()
    })
  }

  private arm(ms: number, why: string): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.fail('timeout', why), ms)
  }

  private send(body: Record<string, unknown>): void {
    if (this.proc.stdin.writable) this.proc.stdin.write(JSON.stringify(body) + '\n')
  }

  private setState(s: CallNotesLive): void {
    this.state = s.state
    this.h.status(s)
  }

  private result(m: Line): void {
    if (this.base === undefined || !Array.isArray(m.segments)) return
    const base = this.base
    const segments = m.segments
      .filter((s) => typeof s.text === 'string' && Number.isFinite(s.start))
      .map((s) => ({ from: Math.round(base + s.start * 1000), to: Math.round(base + (Number.isFinite(s.end) ? Math.max(s.end, s.start) : s.start) * 1000), text: s.text }))
    this.h.result({ track: m.track as 'me' | 'others', final: !!m.final, segments })
  }

  private fail(code: string, why: string): void {
    if (this.state === 'failed' || this.state === 'stopped') return
    // Beim Beenden ist ein Fehler kein Ausfall mehr: Die Mitschrift nach dem Anruf kommt ohnehin
    if (this.state === 'stopping') {
      this.o.log.info('[notes live] Ende ohne letzte Ergebnisse', code, why.slice(0, 200))
      return this.end()
    }
    this.o.log.warn('[notes live] gescheitert', code, why.slice(0, 200))
    clearTimeout(this.timer)
    this.setState({ state: 'failed', error: code })
    this.proc.kill()
    this.stopped?.()
  }

  private end(): void {
    clearTimeout(this.timer)
    if (this.state !== 'failed') this.setState({ state: 'stopped' })
    this.proc.stdin.end()
    this.proc.kill()
    this.stopped?.()
  }

  audio(me: Uint8Array, others: Uint8Array, at: number): void {
    // Vor „live“ verworfen: Die Zeiten des Helfers beginnen mit dem ersten Ton, den er bekommt
    if (this.state !== 'running' || me.byteLength !== others.byteLength || !me.byteLength) return
    if (this.proc.stdin.writableLength > MAX_BUFFERED) {
      if (!this.dropped) this.o.log.warn('[notes live] Helfer kommt nicht nach, Ton verworfen')
      this.dropped = true
      return
    }
    this.base ??= at - ((me.byteLength >> 1) / WAV_RATE) * 1000
    const b64 = (v: Uint8Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64')
    this.send({ op: 'audio', me: b64(me), others: b64(others) })
  }

  stop(): Promise<void> {
    if (this.state === 'stopped' || this.state === 'failed') return Promise.resolve()
    return new Promise<void>((resolve) => {
      const prev = this.stopped
      this.stopped = () => {
        prev?.()
        resolve()
      }
      if (this.state !== 'running') return this.end()
      this.state = 'stopping'
      this.arm(this.o.stopTimeout ?? 15_000, 'stop')
      this.send({ id: 'stop', op: 'stop' })
    })
  }
}
