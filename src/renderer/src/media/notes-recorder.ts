// Mitschrift (Experiment callNotesLab): nimmt im Medienfenster das eigene Mikrofon und den Ton der
// Gegenseite getrennt auf, als 16-kHz-PCM. Der Hauptprozess schreibt beide Spuren in WAV-Dateien
// (src/main/call-notes.ts). Stummgeschaltet liefert das Mikrofon Stille, die landet nicht im Text.
const RATE = 16_000
// Rund eine Viertelsekunde je Stück: Beim Auflegen fehlt höchstens so viel
const FRAME = 4096

function toPcm(f: Float32Array): Int16Array {
  const out = new Int16Array(f.length)
  for (let i = 0; i < f.length; i++) {
    const v = Math.max(-1, Math.min(1, f[i]))
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff
  }
  return out
}

export class NotesRecorder {
  private ctx: AudioContext | null = null
  private merger: ChannelMergerNode | null = null
  private others: GainNode | null = null
  private proc: ScriptProcessorNode | null = null
  // Quelle je Track-ID, damit ein neuer Abgleich nur Neues anschließt
  private sources = new Map<string, { node: MediaStreamAudioSourceNode; mic: boolean }>()
  private readonly send: (me: Int16Array, others: Int16Array) => void

  constructor(send: (me: Int16Array, others: Int16Array) => void) {
    this.send = send
  }

  get active(): boolean {
    return !!this.ctx
  }

  start(): void {
    if (this.ctx) return
    // Chromium rechnet Mikrofon und WebRTC-Ton selbst auf die Rate des Kontexts um
    const ctx = new AudioContext({ sampleRate: RATE })
    const merger = ctx.createChannelMerger(2)
    const others = ctx.createGain()
    others.connect(merger, 0, 1)
    // ScriptProcessor statt AudioWorklet: kommt ohne eigenes Modul aus, das die CSP laden müsste
    const proc = ctx.createScriptProcessor(FRAME, 2, 1)
    merger.connect(proc)
    // Läuft nur mit Ausgang. Der bleibt stumm, sonst hörte man sich selbst.
    const silent = ctx.createGain()
    silent.gain.value = 0
    proc.connect(silent).connect(ctx.destination)
    proc.onaudioprocess = (e) => {
      const b = e.inputBuffer
      this.send(toPcm(b.getChannelData(0)), toPcm(b.numberOfChannels > 1 ? b.getChannelData(1) : new Float32Array(b.length)))
    }
    this.ctx = ctx
    this.merger = merger
    this.others = others
    this.proc = proc
    void ctx.resume().catch(() => undefined)
  }

  // Quellen abgleichen: das aktuelle Mikrofon und alle Tonspuren der Gegenseite
  bind(mic: MediaStreamTrack | null, remote: MediaStreamTrack[]): void {
    const ctx = this.ctx
    if (!ctx || !this.merger || !this.others) return
    const want = new Map<string, { track: MediaStreamTrack; mic: boolean }>()
    if (mic && mic.readyState === 'live') want.set(mic.id, { track: mic, mic: true })
    for (const t of remote) if (t.readyState === 'live') want.set(t.id, { track: t, mic: false })
    for (const [id, s] of this.sources) {
      if (want.has(id)) continue
      s.node.disconnect()
      this.sources.delete(id)
    }
    for (const [id, w] of want) {
      if (this.sources.has(id)) continue
      const node = ctx.createMediaStreamSource(new MediaStream([w.track]))
      if (w.mic) node.connect(this.merger, 0, 0)
      else node.connect(this.others)
      this.sources.set(id, { node, mic: w.mic })
    }
  }

  stop(): void {
    if (this.proc) this.proc.onaudioprocess = null
    for (const s of this.sources.values()) s.node.disconnect()
    this.sources.clear()
    void this.ctx?.close().catch(() => undefined)
    this.ctx = this.merger = this.others = this.proc = null
  }
}
