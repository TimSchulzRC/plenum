// Mitschriften von Anrufen und Besprechungen (Experiment callNotesLab, nur macOS). Der Hauptprozess
// nimmt Mikrofon (ich) und Ton der Gegenseite (andere) getrennt auf, der Hilfsprozess
// native/call-notes.swift schreibt beide mit und fasst zusammen. Hier die Teile ohne Electron.
import { msg, type Locale, type Msg } from './i18n'
import type { CallLogEntry, CallNoteInfo, TranscriptEntry } from './types'

// Sprache der Mitschrift: automatisch erkennen oder fest (BCP 47, etwa de-DE). Welche Sprachen Speech
// mitschreiben kann, sagt der Hilfsprozess (status → languages).
export const AUTO_LANGUAGE = 'auto'

// Bevor der Hilfsprozess die Liste geliefert hat (und als Rückfall ohne ihn)
export const CALL_NOTE_LANGUAGES: readonly string[] = ['de-DE', 'en-US']

// Einstellung callNotesLanguage: fehlt sie, erkennt der Mac die Sprache selbst
export function callNotesLanguage(setting: string | undefined): string {
  return setting && setting !== AUTO_LANGUAGE ? setting : AUTO_LANGUAGE
}

const code = (locale: string) => locale.split(/[-_]/)[0].toLowerCase()

// Unter diesen Sprachen wählt die automatische Erkennung: die Sprachen des Systems, die der Oberfläche,
// Deutsch und Englisch. Je Sprache nur eine Region (en-GB und en-US klingen für die Erkennung gleich), höchstens
// vier, weil der Mac jede einmal zur Probe mitschreibt.
export function languageCandidates(preferred: readonly string[], ui: Locale): string[] {
  const out: string[] = []
  for (const l of [...preferred, ui === 'de' ? 'de-DE' : 'en-US', 'de-DE', 'en-US']) {
    if (!l || out.some((x) => code(x) === code(l))) continue
    out.push(l)
  }
  return out.slice(0, 4)
}

// Name einer Sprache in der Sprache der Oberfläche: „Englisch“, mit region „Englisch (Vereinigtes Königreich)“
export function languageName(locale: string, ui: Locale, region = false): string {
  try {
    const name = new Intl.DisplayNames([ui], { type: 'language' }).of(region ? locale : code(locale))
    if (name) return name.charAt(0).toLocaleUpperCase(ui) + name.slice(1)
  } catch {
    /* unbekannte Kennung */
  }
  return locale
}

// Sprache für die Zusammenfassung: die, in der am meisten Text herauskam
export function dominantLocale(results: readonly { locale: string; text: number }[], fallback: string): string {
  const sum = new Map<string, number>()
  for (const r of results) sum.set(r.locale, (sum.get(r.locale) ?? 0) + r.text)
  let best = fallback
  let most = 0
  for (const [l, n] of sum) if (n > most) [best, most] = [l, n]
  return best
}

// Warum eine Mitschrift fehlt oder unvollständig ist (Codes aus dem Hilfsprozess und dem Hauptprozess)
export const CALL_NOTE_ERRORS: Record<string, Msg> = {
  unsupported: msg('Mitschriften gibt es nur auf einem Mac mit macOS 26 oder neuer.'),
  'speech-unavailable': msg('Die Spracherkennung von macOS ist auf diesem Mac nicht verfügbar.'),
  'locale-unsupported': msg('macOS kann diese Sprache nicht mitschreiben. Schreib sie in einer anderen Sprache neu mit.'),
  'model-unavailable': msg('Apple Intelligence ist aus oder noch nicht bereit. Die Zusammenfassung fehlt deshalb.'),
  'model-language': msg('Apple Intelligence kann in dieser Sprache nicht zusammenfassen.'),
  guardrail: msg('Apple Intelligence hat die Zusammenfassung abgelehnt.'),
  context: msg('Die Mitschrift ist zu lang für eine Zusammenfassung.'),
  timeout: msg('Das Mitschreiben hat zu lange gedauert.'),
  'audio-missing': msg('Der Ton dieses Anrufs fehlt. Die Mitschrift lässt sich nicht wiederholen.'),
  'audio-gone': msg('Der Ton dieses Anrufs ist schon gelöscht. Neu mitschreiben geht nicht mehr.'),
  'redo-empty': msg('In dieser Sprache war nichts zu verstehen. Versuch eine andere.'),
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
  // Mittlere Konfidenz der Wörter (0…1) und ihre Zahl, für die Erkennung der Sprache
  conf?: number
  words?: number
}

// Eine Tonspur, in mehreren Sprachen mitgeschrieben
export interface LocaleSegments {
  locale: string
  segments: NoteSegment[]
}

// So lang ist ein Abschnitt, für den die Erkennung je eine Sprache wählt
export const LANGUAGE_WINDOW = 30
// Weniger Wörter in einem Abschnitt sagen nichts über die Sprache: Dort gilt die der ganzen Spur
const MIN_WORDS = 6

// Automatische Erkennung: Der Hilfsprozess hat die Spur in jeder Sprache zur Auswahl mitgeschrieben. Im
// falschen Modell ist die Konfidenz deutlich niedriger. Je Abschnitt von 30 s gewinnt die Sprache mit der
// höchsten mittleren Konfidenz, so bleibt auch eine Besprechung richtig, in der die Sprache wechselt. Eine
// Phrase gehört zu dem Abschnitt, in dem ihre Mitte liegt. found: Zeichen Text je Sprache.
export function pickLanguages(results: readonly LocaleSegments[], window = LANGUAGE_WINDOW): { segments: NoteSegment[]; found: { locale: string; text: number }[] } {
  const usable = results.filter((r) => r.segments.length)
  if (usable.length <= 1) {
    const only = usable[0] ?? results[0]
    const segments = only?.segments ?? []
    return { segments, found: only ? [{ locale: only.locale, text: textLength(segments) }] : [] }
  }
  const mid = (x: NoteSegment) => (x.start + Math.max(x.start, x.end)) / 2
  const slot = (x: NoteSegment) => Math.max(0, Math.floor(mid(x) / window))
  const weight = (x: NoteSegment) => x.words ?? 0
  // Konfidenz über die ganze Spur, für Abschnitte mit zu wenig Wörtern
  const score = (segs: readonly NoteSegment[]) => {
    let sum = 0
    let words = 0
    for (const x of segs) {
      if (x.conf === undefined || !weight(x)) continue
      sum += x.conf * weight(x)
      words += weight(x)
    }
    return { conf: words ? sum / words : -1, words }
  }
  const best = (scored: { locale: string; conf: number }[]) => scored.reduce((a, b) => (b.conf > a.conf ? b : a)).locale
  const overall = best(usable.map((r) => ({ locale: r.locale, conf: score(r.segments).conf })))
  const slots = Math.max(...usable.flatMap((r) => r.segments.map(slot))) + 1
  const segments: NoteSegment[] = []
  const found = new Map<string, number>()
  // Ende des zuletzt übernommenen Textes und seine Sprache
  let cursor = -Infinity
  let last: string | undefined
  for (let i = 0; i < slots; i++) {
    const inSlot = usable.map((r) => ({ locale: r.locale, segs: r.segments.filter((x) => slot(x) === i) }))
    const scored = inSlot.map((r) => ({ locale: r.locale, ...score(r.segs) }))
    const enough = Math.max(...scored.map((r) => r.words)) >= MIN_WORDS
    // Wenige Wörter: die Sprache der ganzen Spur, wenn sie hier etwas verstanden hat. Sonst die beste Sprache
    // mit Text, damit ein kurzer Satz in einer anderen Sprache nicht verschwindet.
    const withText = scored.filter((r, k) => inSlot[k].segs.length)
    const winner = enough ? best(scored) : withText.some((r) => r.locale === overall) || !withText.length ? overall : best(withText)
    let segs = inSlot.find((r) => r.locale === winner)?.segs ?? []
    if (last !== undefined && winner !== last) {
      // Sprachwechsel an der Grenze: Jedes Modell schneidet die Phrasen anders, dieselbe Äußerung kann auf beiden
      // Seiten liegen. Was schon drin ist, nicht noch einmal; was in der neuen Sprache knapp vor der Grenze liegt
      // und nach dem bisherigen Text kommt, mitnehmen.
      const edge = usable.find((r) => r.locale === winner)!.segments.filter((x) => slot(x) === i - 1 && mid(x) > cursor)
      segs = [...edge, ...segs.filter((x) => mid(x) > cursor)]
    }
    if (segs.length) {
      last = winner
      cursor = Math.max(cursor, ...segs.map((x) => Math.max(x.start, x.end)))
    }
    segments.push(...segs)
    found.set(winner, (found.get(winner) ?? 0) + textLength(segs))
  }
  return { segments, found: [...found].map(([locale, text]) => ({ locale, text })) }
}

function textLength(segs: readonly NoteSegment[]): number {
  return segs.reduce((sum, x) => sum + x.text.length, 0)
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
