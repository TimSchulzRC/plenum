import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, renameSync, rmSync } from 'node:fs'
import { release } from 'node:os'
import { createInterface } from 'node:readline'
import { pickLanguages, type LocaleSegments, type NoteSegment } from '@shared/call-notes'
import type { CallNoteSummaryText } from '@shared/types'

// Fehler mit Code aus CALL_NOTE_ERRORS (src/shared/call-notes.ts)
export class NoteError extends Error {
  readonly code: string
  constructor(code: string, message = code) {
    super(message)
    this.code = code
  }
}

export interface NotesHelperOptions {
  log: { info(...a: unknown[]): void; warn(...a: unknown[]): void }
  platform?: string
  // Für Tests: Prozessorarchitektur und Darwin-Version
  arch?: string
  release?: string
  helloTimeout?: number
  // So lange bleibt der Helfer ohne Anfrage geladen
  idleMs?: number
}

export interface NotesStatus {
  // ready, download (Sprachmodell lädt beim ersten Mal), unsupported (Sprache), unavailable
  speech: string
  // ready oder der Grund, warum Apple Intelligence fehlt
  model: string
  // Sprachen, die Speech mitschreiben kann (BCP 47)
  languages: string[]
}

export interface Transcribed {
  segments: NoteSegment[]
  // Zeichen Text je Sprache (wie angefragt geschrieben), für die Sprache der Zusammenfassung
  found: { locale: string; text: number }[]
}

type Reply = {
  id?: string
  ready?: boolean
  progress?: string
  error?: string
  message?: string
  speech?: string
  model?: string
  languages?: string[]
  results?: LocaleSegments[]
  summary?: CallNoteSummaryText
}

type Pending = { resolve: (r: Reply) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; onProgress?: (p: string) => void }

// Hilfsprozess native/call-notes (Speech und Apple Foundation Models). Startet bei Bedarf, arbeitet
// eine Anfrage nach der anderen ab und beendet sich nach einer Weile ohne Arbeit wieder, damit die
// Modelle nicht im Speicher bleiben.
export class NotesHelper {
  private proc?: ChildProcessWithoutNullStreams
  private hello?: Promise<ChildProcessWithoutNullStreams>
  private pending = new Map<string, Pending>()
  private seq = 0
  private chain: Promise<unknown> = Promise.resolve()
  // App endet: keine Anfrage startet den Helfer neu
  private closed = false
  private idle?: NodeJS.Timeout
  private readonly bin: string
  private readonly opts: NotesHelperOptions

  constructor(bin: string, opts: NotesHelperOptions) {
    this.bin = bin
    this.opts = opts
  }

  private found?: boolean

  // Kann der Helfer hier laufen? Er ist für Apple-Chips und macOS 26 (Darwin 25) gebaut, nur dort
  // gibt es Apple Intelligence. Einmal nachgesehen, das ändert sich nicht zur Laufzeit.
  get present(): boolean {
    this.found ??=
      (this.opts.platform ?? process.platform) === 'darwin' &&
      (this.opts.arch ?? process.arch) === 'arm64' &&
      parseInt(this.opts.release ?? release(), 10) >= 25 &&
      existsSync(this.bin)
    return this.found
  }

  private start(): Promise<ChildProcessWithoutNullStreams> {
    if (this.hello) return this.hello
    if (!this.present) return Promise.reject(new NoteError('unsupported'))
    const hello = new Promise<ChildProcessWithoutNullStreams>((resolve, reject) => {
      let proc: ChildProcessWithoutNullStreams
      try {
        proc = spawn(this.bin, [], { stdio: ['pipe', 'pipe', 'pipe'] })
      } catch (e) {
        reject(new NoteError('unsupported', (e as Error).message))
        return
      }
      this.proc = proc
      const timer = setTimeout(() => {
        proc.kill()
        reject(new NoteError('failed', 'no hello'))
      }, this.opts.helloTimeout ?? 15_000)
      proc.stdin.on('error', () => undefined)
      createInterface({ input: proc.stdout }).on('line', (line) => {
        let msg: Reply
        try {
          msg = JSON.parse(line)
        } catch {
          return
        }
        if (msg.ready) {
          clearTimeout(timer)
          resolve(proc)
          return
        }
        const p = msg.id ? this.pending.get(msg.id) : undefined
        if (!p) return
        if (msg.progress) {
          p.onProgress?.(msg.progress)
          return
        }
        clearTimeout(p.timer)
        this.pending.delete(msg.id!)
        if (msg.error) p.reject(new NoteError(msg.error, msg.message ?? msg.error))
        else p.resolve(msg)
        this.armIdle()
      })
      proc.stderr.on('data', (d) => this.opts.log.warn('[notes]', String(d).slice(0, 300)))
      const gone = (why: string) => {
        clearTimeout(timer)
        reject(new NoteError(proc.pid ? 'failed' : 'unsupported', why))
        // Von stop() beendet: Dessen Anfragen sind schon abgewiesen, neue gehören zum nächsten Prozess
        if (this.proc !== proc) return
        this.proc = undefined
        this.hello = undefined
        this.rejectAll(why)
      }
      proc.on('error', (e) => gone(e.message))
      proc.on('exit', (code, signal) => gone(`exit ${code ?? signal}`))
    })
    this.hello = hello
    hello.catch(() => {
      if (this.hello === hello) this.hello = undefined
    })
    return hello
  }

  private armIdle(): void {
    clearTimeout(this.idle)
    if (this.pending.size) return
    this.idle = setTimeout(() => this.stop(), this.opts.idleMs ?? 60_000)
  }

  // Der Helfer arbeitet eine Anfrage nach der anderen ab. Deshalb hier ebenso nacheinander: Die Zeit
  // einer Anfrage läuft erst, wenn sie dran ist (sonst bricht etwa die Statusabfrage der Einstellungen
  // eine lange Mitschrift ab).
  private request(body: Record<string, unknown>, timeoutMs: number, onProgress?: (p: string) => void): Promise<Reply> {
    const run = () => this.send(body, timeoutMs, onProgress)
    const next = this.chain.then(run, run)
    this.chain = next.catch(() => undefined)
    return next
  }

  private async send(body: Record<string, unknown>, timeoutMs: number, onProgress?: (p: string) => void): Promise<Reply> {
    if (this.closed) throw new NoteError('failed', 'closed')
    clearTimeout(this.idle)
    const proc = await this.start()
    const id = String(++this.seq)
    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        // Hängt er, kommt auch keine weitere Antwort: neu starten
        this.opts.log.warn('[notes] Zeitüberschreitung', String(body.op))
        if (this.proc === proc) this.stop()
        reject(new NoteError('timeout'))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer, onProgress })
      proc.stdin.write(JSON.stringify({ id, ...body }) + '\n')
    })
  }

  // locale: Sprache, für die speech und model gelten ('auto': die erste der Erkennung)
  async status(locale: string): Promise<NotesStatus> {
    const r = await this.request({ op: 'status', locale }, 30_000)
    const languages = Array.isArray(r.languages) ? r.languages.filter((l): l is string => typeof l === 'string' && !!l) : []
    return { speech: r.speech ?? 'unavailable', model: r.model ?? 'unavailable', languages }
  }

  // Mit mehreren Sprachen schreibt der Helfer in jeder mit, pickLanguages wählt je Abschnitt die passende
  async transcribe(file: string, locales: string[], timeoutMs: number, onProgress?: (p: string) => void): Promise<Transcribed> {
    const r = await this.request({ op: 'transcribe', file, locales }, timeoutMs, onProgress)
    const ok = (s: NoteSegment) => typeof s?.text === 'string' && Number.isFinite(s.start)
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
    const results = (Array.isArray(r.results) ? r.results : [])
      .filter((x) => typeof x?.locale === 'string' && locales.includes(x.locale) && Array.isArray(x.segments))
      .map((x) => ({ locale: x.locale, segments: x.segments.filter(ok).map((s) => ({ start: s.start, end: num(s.end) ?? s.start, text: s.text, conf: num(s.conf), words: num(s.words) })) }))
    return pickLanguages(results)
  }

  async summarize(text: string, locale: string, timeoutMs: number): Promise<CallNoteSummaryText> {
    const r = await this.request({ op: 'summarize', text, locale }, timeoutMs)
    const s = r.summary
    if (!s) throw new NoteError('failed', 'no summary')
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : [])
    return { overview: String(s.overview ?? ''), points: list(s.points), decisions: list(s.decisions), tasks: list(s.tasks) }
  }

  private rejectAll(why: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      this.pending.delete(id)
      p.reject(new NoteError('failed', why))
    }
  }

  // Beim Beenden der App: beenden und nicht wieder starten
  close(): void {
    this.closed = true
    this.stop()
  }

  // Sofort lösen, nicht erst beim exit: Die nächste Anfrage startet einen neuen Prozess, statt an
  // den sterbenden zu gehen
  stop(): void {
    clearTimeout(this.idle)
    const proc = this.proc
    this.proc = undefined
    this.hello = undefined
    this.rejectAll('stopped')
    proc?.kill()
  }
}

// Aufgehobenen Ton verkleinern: AAC (M4A) über afconvert, das zu macOS gehört. Gut ein Zehntel der WAV-Datei,
// Speech liest es genauso. Erst vollständig schreiben, dann umbenennen: Die .m4a-Datei ist immer ganz.
export function compressAudio(wav: string, bin = '/usr/bin/afconvert'): Promise<string> {
  const out = wav.replace(/\.wav$/, '.m4a')
  const tmp = `${out}.part`
  return new Promise((resolve, reject) => {
    execFile(bin, ['-f', 'm4af', '-d', 'aac', '-b', '24000', wav, tmp], { timeout: 10 * 60_000 }, (err) => {
      try {
        if (err) throw err
        renameSync(tmp, out)
        resolve(out)
      } catch (e) {
        try {
          rmSync(tmp, { force: true })
        } catch {
          /* bleibt liegen, dropAudio() nimmt sie mit */
        }
        reject(e as Error)
      }
    })
  })
}
