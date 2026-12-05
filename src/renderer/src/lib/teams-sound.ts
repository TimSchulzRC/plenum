// Spielt einen klassischen Teams-Ton in Schleife (src/shared/teams-sounds.ts). Die Datei liefert der
// Hauptprozess aus seinem Zwischenspeicher. Fehlt sie, übernimmt der Ersatzton des Aufrufers.
import type { TeamsSound } from '@shared/teams-sounds'
import { api } from '../api'

export type SoundSource = 'teams' | 'fallback'

// Ersatzton: spielt auf out und gibt zurück, wie er sich beenden lässt
export type Fallback = (ctx: AudioContext, out: AudioNode) => () => void

export interface SoundLoop {
  // Was tatsächlich spielt, sobald es feststeht
  readonly source: Promise<SoundSource>
  setGain(gain: number): void
  setSink(deviceId: string | undefined): void
  stop(): void
}

export interface SoundLoopDeps {
  context: () => AudioContext
  bytes: (sound: TeamsSound) => Promise<Uint8Array | null>
}

const defaults: SoundLoopDeps = {
  context: () => new AudioContext(),
  bytes: (sound) => api.teamsSound(sound)
}

export function playTeamsSound(sound: TeamsSound, opts: { gain: number; sink?: string; fallback: Fallback }, deps: SoundLoopDeps = defaults): SoundLoop {
  const ctx = deps.context()
  const out = ctx.createGain()
  out.gain.value = opts.gain
  out.connect(ctx.destination)
  let stopped = false
  let stopPlaying = (): void => undefined
  const setSink = (id: string | undefined): void => {
    const c = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> }
    if (c.setSinkId) void c.setSinkId(id ?? '').catch(() => undefined)
  }
  if (opts.sink) setSink(opts.sink)

  const source = (async (): Promise<SoundSource> => {
    try {
      const bytes = await deps.bytes(sound)
      if (!bytes?.byteLength) throw new Error('no-file')
      // decodeAudioData übernimmt den Puffer, deshalb eine Kopie
      const audio = await ctx.decodeAudioData(bytes.slice().buffer)
      if (stopped) return 'teams'
      const node = ctx.createBufferSource()
      node.buffer = audio
      node.loop = true
      node.connect(out)
      node.start()
      stopPlaying = () => node.stop()
      return 'teams'
    } catch {
      if (!stopped) stopPlaying = opts.fallback(ctx, out)
      return 'fallback'
    }
  })()

  return {
    source,
    setGain: (gain) => out.gain.setTargetAtTime(gain, ctx.currentTime, 0.02),
    setSink,
    stop: () => {
      if (stopped) return
      stopped = true
      try {
        stopPlaying()
      } catch {
        /* schon beendet */
      }
      void ctx.close().catch(() => undefined)
    }
  }
}
