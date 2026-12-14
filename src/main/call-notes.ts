import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AUTO_LANGUAGE, buildTranscript, dominantLocale, transcriptForModel, type NoteSegment, type SpeakerMark } from '@shared/call-notes'
import type { CallNote, CallNoteInfo, CallNoteSummaryText } from '@shared/types'
import { NoteError, type NotesHelper } from './call-notes-helper'
import { finishWav, padWav, WAV_RATE, WavWriter } from './wav'

// Mitschriften von Anrufen und Besprechungen (Experiment callNotesLab, nur macOS). Während des Anrufs
// kommen Mikrofon und Ton der Gegenseite als 16-kHz-PCM aus dem Medienfenster, je Spur eine WAV-Datei.
// Nach dem Anruf schreibt der Hilfsprozess beide mit und fasst zusammen. Den Ton hebt Plenum danach
// eine Weile auf (komprimiert), damit sich die Mitschrift in einer anderen Sprache neu machen lässt, dann
// bleiben nur Text und Zusammenfassung. Alles liegt unter <userData>/call-notes/<id>/.

export interface NoteMeta {
  accountId: string
  kind: CallNoteInfo['kind']
  title: string
  direction?: 'incoming' | 'outgoing'
  peerMri?: string
  conversationId?: string
  // Beginn des Anrufs (verbunden), ms seit 1970
  start: number
  // Name für meine Spur und, wenn niemand Bestimmtes spricht, für die Gegenseite
  me: string
  others: string
}

interface StoredPart {
  // Wann das erste Stück Ton ankam (ms seit 1970), fehlt, solange keins da ist
  start?: number
  samples: number
  // Lautester Wert je Spur: Spuren mit nur Stille schreibt der Helfer nicht mit
  peak: { me: number; others: number }
}

interface Stored extends CallNote {
  // Ton liegt noch auf der Platte. Fehlt (ältere Mitschriften): nur, solange sie nicht fertig ist.
  audio?: boolean
  // Neu mitschreiben läuft: Stand davor. Transkript und Zusammenfassung bleiben, bis das neue Transkript da ist.
  redo?: { language?: string; locale: string; status: CallNote['status']; error?: string }
  parts: StoredPart[]
  marks: SpeakerMark[]
  me: string
  others: string
  updatedAt: number
}

interface Live {
  id: string
  writers?: { me: WavWriter; others: WavWriter; part: StoredPart }
  // Dateien früherer Stücke, die noch geschlossen werden (Pause). finish() wartet darauf, damit der
  // Helfer keine Datei mit leerem Kopf liest.
  closing?: Promise<void>
}

export interface CallNotesOptions {
  dir: string
  helper: Pick<NotesHelper, 'transcribe' | 'summarize' | 'present'>
  // Sprache neuer Mitschriften: 'auto' (erkennen) oder BCP 47
  language: () => string
  // Unter diesen Sprachen wählt die Erkennung (BCP 47, die erste gilt bei Gleichstand)
  candidates: () => string[]
  // So viele Tage bleibt der Ton nach dem Anruf: 0 gleich löschen, -1 bis die Mitschrift gelöscht wird. Fehlt: 0.
  keepAudioDays?: () => number
  // Macht aus einer WAV-Datei eine kleinere (macOS: AAC) und gibt deren Pfad zurück; die WAV-Datei löscht
  // CallNotes. Fehlt: Der Ton bleibt als WAV.
  compress?: (wav: string) => Promise<string>
  now?: () => number
  // Liste geändert (an die Oberfläche)
  changed: (list: CallNoteInfo[]) => void
  log: { info(...a: unknown[]): void; warn(...a: unknown[]): void }
  // Mitschrift fertig oder gescheitert (Nutzungsdaten, nur Zahlen)
  processed?: (r: { status: 'done' | 'failed'; error?: string; minutes: number; lines: number; summary: boolean }) => void
}

// Unter einer Sekunde Ton lohnt keine Mitschrift
const MIN_SAMPLES = WAV_RATE
// Stille: Pegel unter rund -50 dBFS
const SILENT_PEAK = 100
const DAY = 86_400_000
// Endung des komprimierten Tons
const PACKED = '.m4a'
// Tondateien eines Stücks: WAV, verkleinert, halb verkleinert
const AUDIO_FILE = /^p\d+-(me|others)\.(wav|m4a|m4a\.part)$/

function peakOf(pcm: Uint8Array): number {
  const v = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength >> 1)
  let max = 0
  for (let i = 0; i < v.length; i++) {
    const a = v[i] < 0 ? -v[i] : v[i]
    if (a > max) max = a
  }
  return max
}

function info(n: Stored, audioUntil: number | undefined): CallNoteInfo {
  const audio = hasAudio(n)
  return {
    id: n.id,
    accountId: n.accountId,
    kind: n.kind,
    title: n.title,
    direction: n.direction,
    peerMri: n.peerMri,
    conversationId: n.conversationId,
    start: n.start,
    end: n.end,
    participants: n.participants,
    status: n.status,
    error: n.error,
    summary: n.summary,
    lines: n.transcript.length,
    language: n.language ?? n.locale,
    redoError: n.redoError,
    audio,
    audioUntil: audio ? audioUntil : undefined
  }
}

function hasAudio(n: Stored): boolean {
  return n.audio ?? n.status !== 'done'
}

// Fertig oder gescheitert: Für den Ton gilt die Aufbewahrungszeit
function settled(n: Stored): boolean {
  return n.status === 'done' || n.status === 'failed'
}

// Eine Aufnahme, die sich nach dem Beenden nicht abschließen ließ, ist noch eine halbe WAV-Datei. Sie bleibt so, bis
// „Erneut versuchen“ sie abschließt: nicht verkleinern und nicht neu mitschreiben.
function unfinished(n: Stored): boolean {
  return n.status === 'failed' && n.error === 'recover-failed'
}

export class CallNotes {
  private readonly notes = new Map<string, Stored>()
  private readonly live = new Map<string, Live>()
  private queue: Promise<void> = Promise.resolve()
  private queued = new Set<string>()
  // Ton wird gerade verkleinert
  private packing = new Set<string>()
  private loaded = false
  // App wird beendet: nichts mehr anfangen, Liegengebliebenes macht der nächste Start fertig
  private stopping = false
  private readonly o: CallNotesOptions

  constructor(o: CallNotesOptions) {
    this.o = o
  }

  // ---------- Speicher ----------

  private dirOf(id: string): string {
    return join(this.o.dir, id)
  }

  private file(id: string, part: number, track: 'me' | 'others'): string {
    return join(this.dirOf(id), `p${part}-${track}.wav`)
  }

  // Ton eines Stücks: komprimiert, wenn es die Datei schon gibt (sie entsteht erst vollständig, dann
  // per Umbenennen), sonst die WAV-Datei. undefined: keins von beiden.
  private audioFile(id: string, part: number, track: 'me' | 'others'): string | undefined {
    const wav = this.file(id, part, track)
    const packed = wav.replace(/\.wav$/, PACKED)
    if (existsSync(packed)) return packed
    return existsSync(wav) ? wav : undefined
  }

  private keepDays(): number {
    const d = this.o.keepAudioDays?.() ?? 0
    return Number.isFinite(d) ? d : 0
  }

  // Wann der Ton wegkommt; undefined: nie (bis die Mitschrift gelöscht wird) oder sie läuft noch. Gescheiterte
  // Mitschriften behalten ihn mindestens einen Tag, damit „Erneut versuchen“ geht.
  private audioUntil(n: Stored): number | undefined {
    const days = this.keepDays()
    if (!settled(n) || days < 0) return undefined
    return (n.end ?? n.start) + (n.status === 'failed' ? Math.max(days, 1) : days) * DAY
  }

  private load(): void {
    if (this.loaded) return
    this.loaded = true
    let ids: string[] = []
    try {
      ids = readdirSync(this.o.dir)
    } catch {
      return
    }
    for (const id of ids) {
      try {
        const n = JSON.parse(readFileSync(join(this.dirOf(id), 'note.json'), 'utf8')) as Stored
        if (!n || n.id !== id) continue
        // Ältere Version, beendet zwischen „fertig“ und dem Löschen des Tons: Der Ton ist noch da und bekommt
        // seine Frist wie neuer
        if (n.audio === undefined && n.status === 'done' && this.leftAudio(id)) n.audio = true
        this.notes.set(id, n)
      } catch {
        /* halb angelegt oder kaputt: übergehen */
      }
    }
  }

  private leftAudio(id: string): boolean {
    try {
      return this.audioFiles(id).length > 0
    } catch {
      return false
    }
  }

  private save(n: Stored, announce = true): void {
    // Gelöscht, während noch etwas lief (etwa das Schließen einer Aufnahme): nicht wieder anlegen
    if (this.notes.get(n.id) !== n) return
    n.updatedAt = Date.now()
    const dir = this.dirOf(n.id)
    mkdirSync(dir, { recursive: true })
    // Erst vollständig schreiben, dann umbenennen: Ein Absturz lässt keine halbe Datei zurück
    const tmp = join(dir, 'note.json.tmp')
    writeFileSync(tmp, JSON.stringify(n))
    renameSync(tmp, join(dir, 'note.json'))
    if (announce) this.o.changed(this.list())
  }

  list(): CallNoteInfo[] {
    this.load()
    return [...this.notes.values()].map((n) => info(n, this.audioUntil(n))).sort((a, b) => b.start - a.start)
  }

  get(id: string): CallNote | null {
    this.load()
    const n = this.notes.get(id)
    if (!n) return null
    const { parts: _p, marks: _m, me: _me, others: _o, updatedAt: _u, ...rest } = n
    return { ...rest, ...info(n, this.audioUntil(n)) }
  }

  delete(id: string): void {
    this.load()
    // Nur bekannte IDs: Die ID wird zum Pfad, den rmSync löscht
    if (!this.notes.has(id)) return
    if (this.live.has(id)) throw new Error('Die Mitschrift läuft noch')
    // Erst der Ton, zuletzt note.json, dann erst aus der Liste: Scheitert das Löschen, bleibt die Mitschrift
    // (auch nach einem Neustart) und lässt sich erneut löschen
    const dir = this.dirOf(id)
    const files = existsSync(dir) ? readdirSync(dir) : []
    for (const f of files) if (f !== 'note.json') rmSync(join(dir, f), { recursive: true, force: true })
    rmSync(join(dir, 'note.json'), { force: true })
    this.notes.delete(id)
    this.queued.delete(id)
    // Der leere Ordner ist kein Inhalt mehr: Scheitert sein Löschen, ist die Mitschrift trotzdem weg
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch (e) {
      this.o.log.warn('[notes] Leerer Ordner nicht gelöscht', (e as NodeJS.ErrnoException).code ?? (e as Error).message?.slice(0, 200))
    }
    this.o.changed(this.list())
  }

  // ---------- Aufnahme ----------

  start(meta: NoteMeta): string {
    this.load()
    const id = `${new Date(meta.start).toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`
    const language = this.o.language()
    const locale = language === AUTO_LANGUAGE ? (this.o.candidates()[0] ?? 'en-US') : language
    const n: Stored = { id, ...meta, participants: [], status: 'recording', transcript: [], lines: 0, language, locale, audio: true, parts: [], marks: [], updatedAt: 0 }
    this.notes.set(id, n)
    this.live.set(id, { id })
    this.resume(id)
    this.save(n)
    return id
  }

  // Neues Stück Aufnahme (Start im Anruf, auch nach einer Pause)
  resume(id: string): void {
    const n = this.notes.get(id)
    const l = this.live.get(id)
    if (!n || !l || l.writers) return
    const index = n.parts.length
    const part: StoredPart = { samples: 0, peak: { me: 0, others: 0 } }
    n.parts.push(part)
    mkdirSync(this.dirOf(id), { recursive: true })
    l.writers = { me: new WavWriter(this.file(id, index, 'me')), others: new WavWriter(this.file(id, index, 'others')), part }
    this.save(n, false)
  }

  // Pause: Das laufende Stück endet, der Anruf geht ohne Aufnahme weiter
  pause(id: string): void {
    const n = this.notes.get(id)
    const l = this.live.get(id)
    if (!n || !l?.writers) return
    this.close(l).then(() => this.save(n, false))
  }

  // Laufendes Stück schließen, zusammen mit dem, was noch vom vorigen offen ist
  private close(l: Live): Promise<void> {
    const w = l.writers
    l.writers = undefined
    const closing = Promise.all([l.closing, w?.me.close(), w?.others.close()]).then(
      () => undefined,
      (e: unknown) => this.o.log.warn('[notes] Aufnahme nicht geschlossen', (e as Error).message)
    )
    l.closing = closing
    return closing
  }

  // Ein Stück Ton beider Spuren, gleich lang. at: Zeitpunkt am Ende des Stücks.
  audio(id: string, me: Uint8Array, others: Uint8Array, at: number): void {
    const w = this.live.get(id)?.writers
    if (!w || me.byteLength !== others.byteLength || me.byteLength % 2) return
    const samples = me.byteLength >> 1
    if (w.part.start === undefined) {
      w.part.start = at - (samples / WAV_RATE) * 1000
      // Gleich sichern: Nach einem Absturz braucht recover() den Beginn, sonst fällt das Stück weg
      const n = this.notes.get(id)
      if (n) this.save(n, false)
    }
    w.me.write(me)
    w.others.write(others)
    w.part.samples += samples
    w.part.peak.me = Math.max(w.part.peak.me, peakOf(me))
    w.part.peak.others = Math.max(w.part.peak.others, peakOf(others))
  }

  // Dominanter Sprecher in Besprechungen und Gruppenanrufen
  speaker(id: string, name: string | undefined, at: number): void {
    const n = this.notes.get(id)
    if (!n || !this.live.has(id)) return
    const last = n.marks[n.marks.length - 1]
    if (last?.name === name) return
    n.marks.push({ at, name })
  }

  languageOf(id: string): string | undefined {
    const n = this.notes.get(id)
    return n ? (n.language ?? n.locale) : undefined
  }

  // Sprache der laufenden Mitschrift ändern (im Anruf): gilt für den ganzen Anruf
  setLanguage(id: string, language: string): void {
    const n = this.notes.get(id)
    if (!n || !this.live.has(id) || n.language === language) return
    n.language = language
    if (language !== AUTO_LANGUAGE) n.locale = language
    this.save(n)
  }

  participants(id: string, names: string[]): void {
    const n = this.notes.get(id)
    if (!n || !this.live.has(id)) return
    const add = names.filter((x) => x && !n.participants.includes(x))
    if (add.length) n.participants.push(...add)
  }

  // Anruf zu Ende: Aufnahme schließen und mitschreiben
  async finish(id: string, end: number): Promise<void> {
    const n = this.notes.get(id)
    const l = this.live.get(id)
    if (!n || !l) return
    this.live.delete(id)
    await this.close(l)
    n.end = end
    if (n.parts.reduce((s, p) => s + p.samples, 0) < MIN_SAMPLES) {
      // Gleich wieder gestoppt: nichts aufheben
      this.notes.delete(id)
      rmSync(this.dirOf(id), { recursive: true, force: true })
      this.o.changed(this.list())
      return
    }
    n.status = 'transcribing'
    this.save(n)
    this.enqueue(id)
  }

  // Beim Start: Ton fertiger Mitschriften löschen, auch mit ausgeschaltetem Experiment. Mit resume (Experiment an)
  // außerdem Aufnahmen nach einem Absturz oder Beenden mitten im Anruf abschließen und liegengebliebene
  // Mitschriften fertig machen.
  recover(resume = true): void {
    this.load()
    for (const n of this.notes.values()) {
      if (this.live.has(n.id)) continue
      // Fertig oder gescheitert, aber der Ton ist noch nicht verkleinert (Ende mitten darin) oder seine Zeit ist um
      if (settled(n) && hasAudio(n)) {
        this.settleAudio(n)
        try {
          this.save(n, false)
        } catch {
          /* Ton ist trotzdem weg oder wird verkleinert, der nächste Start sieht wieder nach */
        }
      }
      if (!resume) continue
      this.resumeOrFail(n)
    }
    this.o.changed(this.list())
  }

  // Eine Aufnahme, die sich nicht abschließen lässt, hält den Start nicht auf. Sie steht dann als gescheitert mit
  // „Erneut versuchen“ und „Löschen“ in der Liste.
  private resumeOrFail(n: Stored): void {
    try {
      this.resumeNote(n)
    } catch (e) {
      this.o.log.warn('[notes] Wiederaufnahme gescheitert', (e as NodeJS.ErrnoException).code ?? (e as Error).message?.slice(0, 200))
      n.status = 'failed'
      n.error = 'recover-failed'
      try {
        this.save(n, false)
      } catch {
        /* nur im Speicher: Der nächste Start versucht es wieder */
      }
    }
  }

  private resumeNote(n: Stored): void {
    if (n.status === 'recording') {
      let last = n.start
      n.parts.forEach((p, i) => {
        for (const track of ['me', 'others'] as const) {
          const f = this.file(n.id, i, track)
          if (!existsSync(f)) continue
          p.samples = finishWav(f)
          // Ende aus Beginn und Länge des Stücks; die Änderungszeit der Datei ist nach dem Abschließen die von jetzt.
          // Ohne Beginn wird das Stück ohnehin nicht mitgeschrieben.
          if (p.start !== undefined) last = Math.max(last, p.start + (p.samples / WAV_RATE) * 1000)
        }
        // Lautstärke ist unbekannt: beide Spuren mitschreiben
        p.peak = { me: SILENT_PEAK, others: SILENT_PEAK }
      })
      n.end ??= Math.round(last)
      n.status = 'transcribing'
      this.save(n, false)
    }
    if (n.status === 'transcribing' || n.status === 'summarizing') this.enqueue(n.id)
  }

  // Ton fertiger und gescheiterter Mitschriften löschen, deren Zeit um ist (beim Start und regelmäßig)
  expire(): void {
    this.load()
    const now = this.o.now?.() ?? Date.now()
    let changed = false
    for (const n of this.notes.values()) {
      if (!settled(n) || !hasAudio(n) || this.queued.has(n.id) || this.packing.has(n.id)) continue
      const until = this.audioUntil(n)
      if (until === undefined || until > now) continue
      this.dropAudio(n)
      changed = true
      try {
        this.save(n, false)
      } catch (e) {
        // Der Ton ist trotzdem weg; steht in note.json noch „da“, holt recover() das beim nächsten Start nach
        this.o.log.warn('[notes] Mitschrift nicht gesichert', (e as NodeJS.ErrnoException).code ?? (e as Error).message?.slice(0, 200))
      }
    }
    if (changed) this.o.changed(this.list())
  }

  // Fertig oder gescheitert: Ton löschen, wenn er nicht bleiben soll oder seine Zeit um ist, sonst verkleinern
  private settleAudio(n: Stored): void {
    // Wird gerade verkleinert: Danach prüft compressAudio() die Frist selbst
    if (!hasAudio(n) || !settled(n) || this.packing.has(n.id)) return
    const until = this.audioUntil(n)
    if ((n.status === 'done' && this.keepDays() === 0) || (until !== undefined && until <= (this.o.now?.() ?? Date.now()))) {
      this.dropAudio(n)
      return
    }
    n.audio = true
    if (unfinished(n)) return
    // Hinter der Warteschlange: Nicht verkleinern, während der Helfer die Datei liest
    const run = () => this.compressAudio(n)
    this.queue = this.queue.then(run, run)
  }

  private async compressAudio(n: Stored): Promise<void> {
    const compress = this.o.compress
    if (!compress || this.packing.has(n.id)) return
    // Solange das läuft, löscht expire() den Ton nicht unter dem Konverter weg
    this.packing.add(n.id)
    try {
      for (let i = 0; i < n.parts.length; i++) {
        for (const t of ['me', 'others'] as const) {
          const wav = this.file(n.id, i, t)
          if (!existsSync(wav) || this.notes.get(n.id) !== n || !hasAudio(n)) continue
          try {
            // Schon verkleinert, nur die WAV-Datei blieb (Ende zwischen Umbenennen und Löschen)
            if (!existsSync(wav.replace(/\.wav$/, PACKED))) await compress(wav)
            rmSync(wav, { force: true })
          } catch (e) {
            // Bleibt als WAV, neu mitschreiben geht trotzdem
            this.o.log.warn('[notes] Ton nicht verkleinert', (e as Error).message?.slice(0, 200))
          }
        }
      }
    } finally {
      this.packing.delete(n.id)
    }
    // Die Frist kann während des Verkleinerns abgelaufen oder verkürzt worden sein
    try {
      this.expire()
    } catch (e) {
      this.o.log.warn('[notes] Ton nicht gelöscht', (e as Error).message?.slice(0, 200))
    }
  }

  // Mit dem aufgehobenen Ton neu mitschreiben und zusammenfassen, etwa in einer anderen Sprache
  redo(id: string, language: string): void {
    this.load()
    const n = this.notes.get(id)
    if (!n || this.live.has(id) || this.queued.has(id) || !hasAudio(n)) return
    if (n.status !== 'done' && n.status !== 'failed') return
    // Aufnahme nach dem Beenden nicht abgeschlossen: erst „Erneut versuchen“, das schließt die WAV-Dateien ab
    if (unfinished(n)) return
    // Transkript und Zusammenfassung bleiben, bis das neue Transkript da ist: Scheitert es, ist nichts verloren
    n.redo = { language: n.language, locale: n.locale, status: n.status, error: n.error }
    n.language = language
    if (language !== AUTO_LANGUAGE) n.locale = language
    n.error = undefined
    n.redoError = undefined
    n.status = 'transcribing'
    this.save(n)
    this.enqueue(id)
  }

  retry(id: string): void {
    const n = this.notes.get(id)
    if (!n || this.live.has(id) || this.queued.has(id)) return
    if (n.status !== 'failed' && !(n.status === 'done' && !n.summary && n.transcript.length)) return
    // Aufnahme nach dem Beenden nicht abgeschlossen: noch einmal abschließen, dann mitschreiben
    if (n.error === 'recover-failed') {
      n.status = 'recording'
      n.error = undefined
      this.resumeOrFail(n)
      this.o.changed(this.list())
      return
    }
    // Ton schon gelöscht: Mitschreiben geht nicht mehr, nur noch Zusammenfassen
    if (!n.transcript.length && !hasAudio(n)) return
    n.error = undefined
    n.status = n.transcript.length ? 'summarizing' : 'transcribing'
    this.save(n)
    this.enqueue(id)
  }

  // ---------- Mitschreiben ----------

  private enqueue(id: string): void {
    if (this.queued.has(id) || this.stopping) return
    this.queued.add(id)
    const run = () => this.process(id).finally(() => this.queued.delete(id))
    this.queue = this.queue.then(run, run)
  }

  private async process(id: string): Promise<void> {
    const n = this.notes.get(id)
    // Beim Beenden nichts Neues anfangen, recover() macht beim nächsten Start weiter
    if (!n || !this.queued.has(id) || this.stopping) return
    const minutes = Math.round(n.parts.reduce((s, p) => s + p.samples, 0) / WAV_RATE / 60)
    try {
      if (!this.o.helper.present) throw new NoteError('unsupported')
      if (n.status === 'transcribing') await this.transcribe(n)
      if (!this.notes.has(id) || this.stopping) return
      // Neu mitgeschrieben: Die alte Zusammenfassung gehört zum alten Transkript
      if (n.redo) {
        n.redo = undefined
        n.summary = undefined
      }
      if (n.transcript.length && !n.summary) {
        n.status = 'summarizing'
        this.save(n)
        n.summary = await this.summarize(n).catch((e: unknown) => {
          // Ohne Zusammenfassung bleibt das Transkript, der Grund steht in error
          n.error = e instanceof NoteError ? e.code : 'failed'
          this.o.log.warn('[notes] Zusammenfassung gescheitert', n.error)
          return undefined
        })
      }
      // Abgebrochen, weil die App endet: Status bleibt, der Ton auch
      if (!this.notes.has(id) || this.stopping) return
      // Erst als fertig sichern, dann den Ton löschen oder verkleinern: Ein Ende dazwischen holt recover() nach
      n.status = 'done'
      this.save(n)
      this.settleAudio(n)
      this.save(n, false)
      this.o.processed?.({ status: 'done', error: n.error, minutes, lines: n.transcript.length, summary: !!n.summary })
    } catch (e) {
      // Beim Beenden bricht der Helfer ab: kein Fehler, der nächste Start macht weiter
      if (!this.notes.has(id) || this.stopping) return
      const error = e instanceof NoteError ? e.code : 'failed'
      this.o.log.warn('[notes] Mitschrift gescheitert', error, (e as Error).message?.slice(0, 200))
      const before = n.redo
      n.redo = undefined
      if (before?.status === 'done') {
        // Neu mitschreiben gescheitert: Die bisherige Mitschrift bleibt, wie sie war
        n.language = before.language
        n.locale = before.locale
        n.status = 'done'
        n.error = before.error
        n.redoError = error
      } else {
        n.status = 'failed'
        n.error = error
      }
      this.save(n)
      this.settleAudio(n)
      this.save(n, false)
      this.o.processed?.({ status: 'failed', error: n.error, minutes, lines: 0, summary: false })
    }
  }

  private async transcribe(n: Stored): Promise<void> {
    const language = n.language ?? n.locale
    const locales = language === AUTO_LANGUAGE ? this.o.candidates() : [language]
    const found: { locale: string; text: number }[] = []
    const parts: { start: number; me: NoteSegment[]; others: NoteSegment[] }[] = []
    for (let i = 0; i < n.parts.length; i++) {
      const p = n.parts[i]
      if (!p.samples || p.start === undefined) continue
      const seconds = p.samples / WAV_RATE
      // Erstes Mal lädt macOS das Sprachmodell, danach deutlich schneller als Echtzeit. Die Erkennung schreibt
      // je weitere Sprache eine Probe mit (und lädt womöglich deren Modell).
      const timeout = 10 * 60_000 * locales.length + seconds * 1000
      const track = async (t: 'me' | 'others') => {
        if (p.peak[t] < SILENT_PEAK) return []
        const f = this.audioFile(n.id, i, t)
        if (!f) throw new NoteError(hasAudio(n) ? 'audio-missing' : 'audio-gone')
        if (f.endsWith('.wav')) padWav(f)
        const r = await this.o.helper.transcribe(f, locales, timeout, (step) => this.o.log.info('[notes] Helfer', step))
        found.push(...r.found)
        // Nur Zeit und Text ins Transkript
        return r.segments.map(({ start, end, text }) => ({ start, end, text }))
      }
      parts.push({ start: p.start, me: await track('me'), others: await track('others') })
    }
    const transcript = buildTranscript(parts, { me: n.me, others: n.others, marks: n.marks })
    // Neu mitgeschrieben und nichts verstanden, vorher aber schon: Die bisherige Mitschrift bleibt
    if (n.redo && !transcript.length && n.transcript.length) throw new NoteError('redo-empty')
    n.transcript = transcript
    n.lines = transcript.length
    // Zusammenfassen in der Sprache, in der am meisten gesagt wurde
    n.locale = dominantLocale(found, locales[0] ?? n.locale)
  }

  private summarize(n: Stored): Promise<CallNoteSummaryText> {
    const text = transcriptForModel(n.transcript)
    // Lange Mitschriften fasst der Helfer in Abschnitten zusammen, je Abschnitt einige Sekunden
    return this.o.helper.summarize(text, n.locale, 3 * 60_000 + (text.length / 1000) * 15_000)
  }

  // Scheitert das Löschen einer Datei, bleibt sie liegen; der nächste Start versucht es wieder
  // Alle Tondateien im Ordner, auch halb verkleinerte und solche, die ein Absturz nicht mehr in note.json schaffte
  private audioFiles(id: string): string[] {
    return readdirSync(this.dirOf(id)).filter((f) => AUDIO_FILE.test(f))
  }

  private dropAudio(n: Stored): void {
    n.audio = false
    let files: string[] = []
    try {
      files = this.audioFiles(n.id)
    } catch (e) {
      // Ordner fehlt: kein Ton mehr da. Sonst beim nächsten Mal wieder versuchen.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') n.audio = true
    }
    for (const f of files) {
      try {
        rmSync(join(this.dirOf(n.id), f), { force: true })
      } catch (e) {
        n.audio = true
        this.o.log.warn('[notes] Ton nicht gelöscht', (e as NodeJS.ErrnoException).code ?? (e as Error).message?.slice(0, 200))
      }
    }
    // Gescheitert ohne Transkript: Erneut versuchen geht nicht mehr, das soll die Mitschrift sagen
    if (!n.audio && n.status === 'failed' && !n.transcript.length) n.error = 'audio-gone'
  }

  // Beim Beenden der App: offene Aufnahmen schließen. Sie werden beim nächsten Start fertig.
  async stopAll(): Promise<void> {
    this.stopping = true
    await Promise.all(
      [...this.live.values()].map(async (l) => {
        await this.close(l)
        const n = this.notes.get(l.id)
        if (n) this.save(n, false)
      })
    )
    this.live.clear()
  }
}
