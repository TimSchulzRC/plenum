// Mitschriften von Anrufen und Besprechungen (Experiment callNotesLab, nur macOS). Der Hauptprozess
// nimmt Mikrofon (ich) und Ton der Gegenseite (andere) getrennt auf, der Hilfsprozess
// native/call-notes.swift schreibt beide mit und fasst zusammen. Hier die Teile ohne Electron.
import { msg, type Locale, type Msg } from './i18n'
import type { CallLogEntry, CallNoteInfo, TranscriptEntry } from './types'

// Sprachen, in denen gesprochen wird. Beide kann Speech auf dem Mac mitschreiben und Apple
// Intelligence zusammenfassen.
export const CALL_NOTE_LANGUAGES: readonly { id: string; name: string }[] = [
  { id: 'de-DE', name: 'Deutsch' },
  { id: 'en-US', name: 'English' }
]

export function callNotesLocale(setting: string | undefined, ui: Locale): string {
  if (setting && CALL_NOTE_LANGUAGES.some((l) => l.id === setting)) return setting
  return ui === 'de' ? 'de-DE' : 'en-US'
}

// Warum eine Mitschrift fehlt oder unvollständig ist (Codes aus dem Hilfsprozess und dem Hauptprozess)
export const CALL_NOTE_ERRORS: Record<string, Msg> = {
  unsupported: msg('Mitschriften gibt es nur auf einem Mac mit macOS 26 oder neuer.'),
  'speech-unavailable': msg('Die Spracherkennung von macOS ist auf diesem Mac nicht verfügbar.'),
  'locale-unsupported': msg('macOS kann diese Sprache nicht mitschreiben. Wähl unter Einstellungen › Experimente eine andere.'),
  'model-unavailable': msg('Apple Intelligence ist aus oder noch nicht bereit. Die Zusammenfassung fehlt deshalb.'),
  'model-language': msg('Apple Intelligence kann in dieser Sprache nicht zusammenfassen.'),
  guardrail: msg('Apple Intelligence hat die Zusammenfassung abgelehnt.'),
  context: msg('Die Mitschrift ist zu lang für eine Zusammenfassung.'),
  timeout: msg('Das Mitschreiben hat zu lange gedauert.'),
  'audio-missing': msg('Der Ton dieses Anrufs fehlt. Die Mitschrift lässt sich nicht wiederholen.'),
  'recover-failed': msg('Die Aufnahme ließ sich nach dem Beenden von Plenum nicht abschließen.'),
  failed: msg('Das Mitschreiben ist gescheitert.')
}

export function callNoteError(code: string | undefined): Msg {
  return (code && CALL_NOTE_ERRORS[code]) || CALL_NOTE_ERRORS.failed
}

// Eine Phrase aus dem Hilfsprozess, Zeiten in Sekunden ab Beginn der Tonspur
export interface NoteSegment {
  start: number
  end: number
  text: string
}

// Wer in einer Besprechung gerade spricht (dominanter Sprecher aus dem Datenkanal). Gilt bis zur
// nächsten Marke. Ohne Namen: niemand Bekanntes.
export interface SpeakerMark {
  at: number
  name?: string
}

// Ein Stück Aufnahme zwischen Start und Stopp der Mitschrift
export interface NotePart {
  // Wann das erste Stück Ton ankam, ms seit 1970
  start: number
  me: NoteSegment[]
  others: NoteSegment[]
}

// Sprecher einer Phrase der Gegenseite: wer in ihrem Zeitraum am längsten dominanter Sprecher war
export function speakerAt(marks: readonly SpeakerMark[], from: number, to: number): string | undefined {
  const end = Math.max(to, from + 1)
  const time = new Map<string, number>()
  for (let i = 0; i < marks.length; i++) {
    const m = marks[i]
    if (!m.name) continue
    const a = Math.max(m.at, from)
    const b = Math.min(marks[i + 1]?.at ?? Infinity, end)
    if (b > a) time.set(m.name, (time.get(m.name) ?? 0) + b - a)
  }
  let best: string | undefined
  let most = 0
  for (const [name, ms] of time)
    if (ms > most) {
      best = name
      most = ms
    }
  return best
}

// Beide Tonspuren aller Teile zu einem Transkript in zeitlicher Reihenfolge
export function buildTranscript(parts: readonly NotePart[], o: { me: string; others: string; marks: readonly SpeakerMark[] }): TranscriptEntry[] {
  const out: TranscriptEntry[] = []
  parts.forEach((p, n) => {
    p.me.forEach((s, i) => out.push({ id: `${n}-m-${i}`, speaker: o.me, at: Math.round(p.start + s.start * 1000), text: s.text }))
    p.others.forEach((s, i) => {
      const from = p.start + s.start * 1000
      out.push({ id: `${n}-o-${i}`, speaker: speakerAt(o.marks, from, p.start + s.end * 1000) ?? o.others, at: Math.round(from), text: s.text })
    })
  })
  return out.sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
}

// Text für das Sprachmodell: „Name: Text“, aufeinanderfolgende Phrasen derselben Person in einer Zeile
export function transcriptForModel(entries: readonly TranscriptEntry[]): string {
  const lines: { who: string; text: string }[] = []
  for (const e of entries) {
    if (e.event) continue
    const who = e.speaker ?? '?'
    const last = lines[lines.length - 1]
    if (last && last.who === who) last.text += ` ${e.text}`
    else lines.push({ who, text: e.text })
  }
  return lines.map((l) => `${l.who}: ${l.text}`).join('\n')
}

// So weit darf der Beginn laut Teams vom Beginn der Mitschrift abweichen (Klingeln, Wartebereich)
const MATCH_MS = 3 * 60_000

// Zeilen der Anrufliste: Einträge aus Teams, an die eine Mitschrift passt, und Mitschriften ohne
// Eintrag (Besprechungen stehen nie in Teams' Anrufverlauf)
export type CallRowItem = { time: number; call?: CallLogEntry; note?: CallNoteInfo }

export function withNotes(calls: readonly CallLogEntry[], notes: readonly CallNoteInfo[]): CallRowItem[] {
  const rows: CallRowItem[] = calls.map((call) => ({ time: call.time, call }))
  const free = new Set(rows)
  // Nächster Eintrag zuerst, damit zwei kurze Anrufe hintereinander je ihre eigene Mitschrift bekommen
  const pairs: { row: CallRowItem; note: CallNoteInfo; gap: number }[] = []
  for (const note of notes) {
    if (note.kind === 'meeting') continue
    for (const row of rows) {
      const c = row.call!
      if (c.state === 'missed' || c.state === 'declined') continue
      // Die Aufnahme beginnt mit dem Gespräch: Mit Annahmezeit zählt die, sonst der Beginn laut Teams (Klingeln)
      const gap = Math.abs((c.connectedAt ?? c.time) - note.start)
      if (gap > MATCH_MS) continue
      // Schnell neu gewählt: Der vorige Anruf war schon vorbei, der neue steht noch nicht im Verlauf. Überschneiden
      // sich Anruf und Mitschrift nicht, bleibt sie lieber eine eigene Zeile als am falschen Anruf.
      if (c.endedAt && c.endedAt < note.start) continue
      if (note.end && (c.connectedAt ?? c.time) > note.end) continue
      // Nur dieselbe Person oder derselbe Chat. Ohne beides bleibt die Mitschrift eine eigene Zeile.
      const same = (!!note.peerMri && note.peerMri === c.peerMri) || (!!note.conversationId && note.conversationId === c.threadId)
      if (!same || (note.direction && note.direction !== c.direction)) continue
      // 1:1 nie an einem Gruppenanruf, Gruppenchat oder einer Besprechung, auch wenn dieselbe Person anrief
      if (note.kind === 'call' && (c.threadId?.includes('@thread.') || /multiparty|group/i.test(c.callType ?? ''))) continue
      pairs.push({ row, note, gap })
    }
  }
  const used = new Set<CallNoteInfo>()
  for (const p of pairs.sort((a, b) => a.gap - b.gap)) {
    if (used.has(p.note) || !free.has(p.row)) continue
    p.row.note = p.note
    used.add(p.note)
    free.delete(p.row)
  }
  for (const note of notes) if (!used.has(note)) rows.push({ time: note.start, note })
  return rows.sort((a, b) => b.time - a.time)
}
