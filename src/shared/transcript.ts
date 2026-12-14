import type { TranscriptEntry } from './types'

// Geänderte Zeilen übernehmen: bekannte an ihrer Stelle ersetzen, neue anhängen
export function mergeTranscript(list: readonly TranscriptEntry[], changed: readonly TranscriptEntry[]): TranscriptEntry[] {
  if (changed.length === 0) return list as TranscriptEntry[]
  const next = [...list]
  const index = new Map(next.map((e, i) => [e.id, i]))
  for (const e of changed) {
    const i = index.get(e.id)
    if (i === undefined) {
      index.set(e.id, next.length)
      next.push(e)
    } else next[i] = e
  }
  return next
}

// Als Text zum Kopieren: Name und Uhrzeit nur, wenn die Person wechselt
export function transcriptText(entries: readonly TranscriptEntry[], clock: (ms: number) => string): string {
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
      const who = e.speaker ?? '?'
      lines.push(e.at ? `${who} (${clock(e.at)})` : who)
      last = e.speaker
    }
    lines.push(e.text)
  }
  return lines.join('\n')
}

// Mitschrift auf dem Mac während des Anrufs: Zeilen beider Spuren nach ihrem Beginn. Eine Zeile ohne
// Text fällt weg (Speech hat ein vorläufiges Ergebnis zurückgenommen).
export function mergeNotesTranscript(list: readonly TranscriptEntry[], changed: readonly TranscriptEntry[]): TranscriptEntry[] {
  if (changed.length === 0) return list as TranscriptEntry[]
  return mergeTranscript(list, changed)
    .filter((e) => e.text)
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
}
