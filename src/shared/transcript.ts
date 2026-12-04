import type { TranscriptEntry } from './types'

// Zeilen aus der Web-App prüfen: nur Texte, mit Längengrenzen. Die Seite ist fremder Code.
export function cleanTranscript(raw: unknown): TranscriptEntry[] {
  if (!Array.isArray(raw)) return []
  const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
  const out: TranscriptEntry[] = []
  for (const r of raw.slice(0, 500) as Record<string, unknown>[]) {
    const id = str(r?.id, 200)
    const text = str(r?.text, 20_000)
    if (!id || !text) continue
    const e: TranscriptEntry = { id, text }
    const speaker = str(r.speaker, 200)
    const time = str(r.time, 20)
    if (speaker) e.speaker = speaker
    if (time) e.time = time
    if (r.event === true) e.event = true
    out.push(e)
  }
  return out
}

// Teams nummeriert die Zeilen eines Anrufs fortlaufend: <Anruf-ID>/<Nummer>
function seq(id: string): number {
  const n = Number(id.slice(id.lastIndexOf('/') + 1))
  return Number.isFinite(n) ? n : NaN
}

// Geänderte Zeilen übernehmen: bekannte an ihrer Stelle ersetzen, neue einreihen. Kommt eine ältere
// Zeile erst später an (Teams hatte sie noch nicht gezeichnet), rückt sie nach ihrer Nummer ein.
export function mergeTranscript(list: readonly TranscriptEntry[], changed: readonly TranscriptEntry[]): TranscriptEntry[] {
  if (changed.length === 0) return list as TranscriptEntry[]
  const next = [...list]
  const index = new Map(next.map((e, i) => [e.id, i]))
  let added = false
  for (const e of changed) {
    const i = index.get(e.id)
    if (i === undefined) {
      index.set(e.id, next.length)
      next.push(e)
      added = true
    } else {
      next[i] = e
    }
  }
  if (added && next.every((e) => !Number.isNaN(seq(e.id)))) next.sort((a, b) => seq(a.id) - seq(b.id))
  return next
}

// Als Text zum Kopieren: Name und Uhrzeit nur, wenn die Person wechselt
export function transcriptText(entries: readonly TranscriptEntry[]): string {
  const lines: string[] = []
  let last: string | undefined
  for (const e of entries) {
    if (e.event) {
      lines.push(`[${e.text}]`)
      last = undefined
      continue
    }
    if (e.speaker !== last) {
      if (lines.length) lines.push('')
      lines.push(e.time ? `${e.speaker ?? '?'} (${e.time})` : (e.speaker ?? '?'))
      last = e.speaker
    }
    lines.push(e.text)
  }
  return lines.join('\n')
}
