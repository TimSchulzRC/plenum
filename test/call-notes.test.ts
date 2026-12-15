import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildTranscript, callNotesLanguage, dominantLocale, languageCandidates, pickLanguages, speakerAt, transcriptForModel, withNotes, type NoteSegment } from '../src/shared/call-notes.ts'
import { CallNotes, type NoteMeta } from '../src/main/call-notes.ts'
import { compressAudio, NoteError, NotesHelper, type Transcribed } from '../src/main/call-notes-helper.ts'
import { finishWav, padWav, WAV_TAIL_SAMPLES, wavHeader, WavWriter } from '../src/main/wav.ts'
import { createTools } from '../src/main/mcp/tools.ts'
import type { CallLogEntry, CallNoteInfo, CallNoteSummaryText } from '../src/shared/types.ts'

const T0 = Date.parse('2026-12-10T09:00:00Z')
const quiet = { info: () => {}, warn: () => {} }

// ---------- Zuordnung und Transkript ----------

test('Sprecher einer Phrase: wer in ihrem Zeitraum am längsten dominant war', () => {
  const marks = [
    { at: 0, name: 'Anna' },
    { at: 1000, name: 'Bernd' },
    { at: 4000 },
    { at: 5000, name: 'Anna' }
  ]
  assert.equal(speakerAt(marks, 500, 3000), 'Bernd')
  assert.equal(speakerAt(marks, 0, 900), 'Anna')
  // Niemand Bekanntes dominant: kein Name, die Oberfläche nimmt „Andere“
  assert.equal(speakerAt(marks, 4100, 4900), undefined)
  assert.equal(speakerAt([], 0, 1000), undefined)
  // Die letzte Marke gilt bis zum Ende
  assert.equal(speakerAt(marks, 60_000, 61_000), 'Anna')
})

test('Transkript: beide Spuren nach Zeit, Gegenseite mit Sprechernamen', () => {
  const seg = (start: number, end: number, text: string): NoteSegment => ({ start, end, text })
  const parts = [
    { start: T0, me: [seg(0, 2, 'Hallo zusammen'), seg(10, 12, 'Dann machen wir das so')], others: [seg(3, 5, 'Hallo Tim'), seg(6, 9, 'Ich schicke das Angebot')] },
    // Zweites Stück nach einer Pause
    { start: T0 + 60_000, me: [], others: [seg(1, 2, 'Noch was')] }
  ]
  const marks = [
    { at: T0, name: 'Anna' },
    { at: T0 + 5500, name: 'Bernd' }
  ]
  const entries = buildTranscript(parts, { me: 'Tim', others: 'Andere', marks })
  assert.deepEqual(
    entries.map((e) => [e.speaker, (e.at! - T0) / 1000, e.text]),
    [
      ['Tim', 0, 'Hallo zusammen'],
      ['Anna', 3, 'Hallo Tim'],
      ['Bernd', 6, 'Ich schicke das Angebot'],
      ['Tim', 10, 'Dann machen wir das so'],
      ['Bernd', 61, 'Noch was']
    ]
  )
  assert.equal(new Set(entries.map((e) => e.id)).size, entries.length)
  // Ohne Sprechermarken (1:1) heißt die Gegenseite wie vorgegeben
  assert.equal(buildTranscript(parts, { me: 'Tim', others: 'Kim', marks: [] })[1].speaker, 'Kim')
})

test('1:1 wird zur Gruppe: vorher das Gegenüber, danach die dominanten Sprecher, Unbekannte als „Andere“', () => {
  const parts = [{ start: T0, me: [], others: [{ start: 2, end: 4, text: 'a' }, { start: 12, end: 14, text: 'b' }, { start: 22, end: 24, text: 'c' }] }]
  // So legt CallManager die Marken an: Gegenüber ab Beginn, nach dem Wechsel zur Gruppe die dominanten Sprecher
  const marks = [{ at: T0, name: 'Kim' }, { at: T0 + 10_000, name: 'Bernd' }, { at: T0 + 20_000 }]
  assert.deepEqual(
    buildTranscript(parts, { me: 'Tim', others: 'Andere', marks }).map((e) => e.speaker),
    ['Kim', 'Bernd', 'Andere']
  )
})

test('Text fürs Sprachmodell: aufeinanderfolgende Phrasen einer Person in einer Zeile', () => {
  const text = transcriptForModel([
    { id: '1', speaker: 'Tim', text: 'Hallo.', at: 1 },
    { id: '2', speaker: 'Tim', text: 'Wie geht es?', at: 2 },
    { id: '3', speaker: 'Kim', text: 'Gut.', at: 3 },
    { id: '4', text: 'Ereignis', event: true },
    { id: '5', speaker: 'Tim', text: 'Schön.', at: 5 }
  ])
  assert.equal(text, 'Tim: Hallo. Wie geht es?\nKim: Gut.\nTim: Schön.')
})

test('Sprache der Mitschrift: ohne Einstellung automatisch, sonst die gewählte', () => {
  assert.equal(callNotesLanguage(undefined), 'auto')
  assert.equal(callNotesLanguage('auto'), 'auto')
  assert.equal(callNotesLanguage('en-US'), 'en-US')
  assert.equal(callNotesLanguage('fr-FR'), 'fr-FR')
})

test('Erkennung: Sprachen des Systems, der Oberfläche, Deutsch und Englisch, je Sprache eine Region, höchstens vier', () => {
  assert.deepEqual(languageCandidates(['en-US', 'de-DE'], 'de'), ['en-US', 'de-DE'])
  assert.deepEqual(languageCandidates([], 'en'), ['en-US', 'de-DE'])
  assert.deepEqual(languageCandidates(['en-GB', 'en-US', 'fr-FR'], 'de'), ['en-GB', 'fr-FR', 'de-DE'])
  assert.deepEqual(languageCandidates(['fr', 'it-IT', 'es-ES', 'pt-BR'], 'de'), ['fr', 'it-IT', 'es-ES', 'pt-BR'])
})

test('Erkennung: je halbe Minute die Sprache mit der höchsten Konfidenz', () => {
  const seg = (start: number, text: string, conf: number, words = 8): NoteSegment => ({ start, end: start + 4, text, conf, words })
  // Zahlen wie auf dem Mac gemessen: deutscher Ton de 0,92 / en 0,42, englischer Ton en 0,93 / de 0,87
  const de = { locale: 'de-DE', segments: [seg(0, 'Guten Morgen', 0.92), seg(10, 'Budget', 0.95), seg(40, 'Good morning (de)', 0.87), seg(50, 'budget (de)', 0.86)] }
  const en = { locale: 'en-US', segments: [seg(0, 'Guten morgen (en)', 0.42), seg(10, 'Bildre (en)', 0.4), seg(40, 'Good morning', 0.93), seg(50, 'budget', 0.94)] }
  const mixed = pickLanguages([de, en])
  assert.deepEqual(
    mixed.segments.map((x) => x.text),
    ['Guten Morgen', 'Budget', 'Good morning', 'budget']
  )
  assert.deepEqual(mixed.found, [
    { locale: 'de-DE', text: 18 },
    { locale: 'en-US', text: 18 }
  ])
  // Nur Deutsch: alles aus dem deutschen Modell, auch in der zweiten halben Minute
  const onlyDe = pickLanguages([
    { locale: 'en-US', segments: [seg(0, 'x', 0.42), seg(35, 'y', 0.45)] },
    { locale: 'de-DE', segments: [seg(0, 'a', 0.92), seg(35, 'b', 0.9)] }
  ])
  assert.deepEqual(onlyDe.segments.map((x) => x.text), ['a', 'b'])
  // Zu wenig Wörter in einem Abschnitt: Dort gilt die Sprache der ganzen Spur, nicht ein Zufallstreffer
  const short = pickLanguages([
    { locale: 'de-DE', segments: [seg(0, 'a', 0.92), seg(10, 'b', 0.92), seg(70, 'ja', 0.5, 1)] },
    { locale: 'en-US', segments: [seg(0, 'x', 0.42), seg(10, 'y', 0.42), seg(70, 'yeah', 0.9, 1)] }
  ])
  assert.deepEqual(short.segments.map((x) => x.text), ['a', 'b', 'ja'])
  // Ein kurzer englischer Satz, den das deutsche Modell gar nicht versteht: bleibt erhalten
  const switched = pickLanguages([
    { locale: 'de-DE', segments: [seg(0, 'a', 0.92), seg(10, 'b', 0.92)] },
    { locale: 'en-US', segments: [seg(0, 'x', 0.42), seg(10, 'y', 0.42), seg(70, 'thanks a lot', 0.9, 4)] }
  ])
  assert.deepEqual(switched.segments.map((x) => x.text), ['a', 'b', 'thanks a lot'])
  // Dieselbe Äußerung an der Grenze: im deutschen Modell davor (Mitte 29,8 s), im englischen danach (30,2 s).
  // Wechsel Deutsch → Englisch: nicht doppelt.
  const twice = pickLanguages([
    { locale: 'de-DE', segments: [seg(0, 'a', 0.92), seg(10, 'b', 0.92), seg(27.8, 'U de', 0.92), seg(40, 'z de', 0.5)] },
    { locale: 'en-US', segments: [seg(0, 'x', 0.42), seg(10, 'y', 0.42), seg(28.2, 'U en', 0.93), seg(40, 'z', 0.93)] }
  ])
  assert.deepEqual(twice.segments.map((x) => x.text), ['a', 'b', 'U de', 'z'])
  // Wechsel Englisch → Deutsch: nicht verloren
  const lost = pickLanguages([
    { locale: 'en-US', segments: [seg(0, 'x', 0.93), seg(10, 'y', 0.93), seg(28.2, 'U en', 0.5), seg(40, 'z en', 0.5)] },
    { locale: 'de-DE', segments: [seg(0, 'a', 0.42), seg(10, 'b', 0.42), seg(27.8, 'U de', 0.92), seg(40, 'z', 0.92)] }
  ])
  assert.deepEqual(lost.segments.map((x) => x.text), ['x', 'y', 'U de', 'z'])
  // Eine Sprache oder nur eine mit Text: unverändert
  assert.deepEqual(pickLanguages([de]).segments, de.segments)
  assert.deepEqual(pickLanguages([{ locale: 'en-US', segments: [] }, de]).segments, de.segments)
  assert.deepEqual(pickLanguages([{ locale: 'en-US', segments: [] }]), { segments: [], found: [{ locale: 'en-US', text: 0 }] })
  // Ohne Konfidenz (älteres macOS): die erste Sprache
  const plain = (locale: string) => ({ locale, segments: [{ start: 0, end: 2, text: locale }] })
  assert.deepEqual(pickLanguages([plain('de-DE'), plain('en-US')]).segments.map((x) => x.text), ['de-DE'])
  // Zusammenfassung in der Sprache mit dem meisten Text
  assert.equal(dominantLocale([{ locale: 'de-DE', text: 10 }, { locale: 'en-US', text: 30 }, { locale: 'de-DE', text: 15 }], 'fr-FR'), 'en-US')
  assert.equal(dominantLocale([], 'fr-FR'), 'fr-FR')
})

function note(id: string, extra: Partial<CallNoteInfo>): CallNoteInfo {
  return { id, accountId: 'a1', kind: 'call', title: 'Kim', start: T0, participants: [], status: 'done', lines: 3, ...extra }
}
function call(id: string, time: number, extra: Partial<CallLogEntry> = {}): CallLogEntry {
  return { id, time, direction: 'outgoing', state: 'accepted', peerMri: '8:orgid:kim', ...extra }
}

test('Anrufliste: Mitschrift am passenden Anruf, Besprechungen als eigene Zeile', () => {
  const calls = [call('c1', T0 - 20_000), call('c2', T0 - 3_600_000), call('c3', T0 + 120_000, { state: 'missed' })]
  const notes = [note('n1', { start: T0, peerMri: '8:orgid:kim' }), note('m1', { kind: 'meeting', title: 'Weekly', start: T0 + 600_000, end: T0 + 2_400_000 })]
  const rows = withNotes(calls, notes)
  assert.deepEqual(
    rows.map((r) => [r.call?.id ?? '-', r.note?.id ?? '-']),
    [
      ['-', 'm1'],
      ['c3', '-'],
      ['c1', 'n1'],
      ['c2', '-']
    ]
  )
})

test('Anrufliste: andere Person oder zu weit weg bleibt eigene Zeile, zwei Anrufe kurz hintereinander je ihre', () => {
  const calls = [call('c1', T0), call('c2', T0 + 90_000)]
  const kim = { peerMri: '8:orgid:kim' }
  const rows = withNotes(calls, [note('a', { ...kim, start: T0 + 100_000 }), note('b', { ...kim, start: T0 + 10_000 }), note('x', { start: T0, peerMri: '8:orgid:bernd' })])
  const pairs = Object.fromEntries(rows.filter((r) => r.call).map((r) => [r.call!.id, r.note?.id]))
  assert.deepEqual(pairs, { c1: 'b', c2: 'a' })
  assert.ok(rows.some((r) => !r.call && r.note?.id === 'x'))
  const far = withNotes([call('c1', T0)], [note('late', { ...kim, start: T0 + 10 * 60_000 })])
  assert.equal(far.length, 2)
})

test('Anrufliste: Zuordnung nach Annahmezeit, nicht nach Klingeln', () => {
  // Der erste Anruf klingelt eine Minute, der zweite folgt kurz nach dessen Annahme
  const calls = [call('c1', T0, { connectedAt: T0 + 60_000, endedAt: T0 + 65_000 }), call('c2', T0 + 70_000, { connectedAt: T0 + 75_000, endedAt: T0 + 90_000 })]
  const kim = { peerMri: '8:orgid:kim' }
  // Nur der erste hat eine Mitschrift: Nach Klingelbeginn läge der zweite näher
  const rows = withNotes(calls, [note('first', { ...kim, start: T0 + 60_500 })])
  const pairs = Object.fromEntries(rows.filter((r) => r.call).map((r) => [r.call!.id, r.note?.id]))
  assert.deepEqual(pairs, { c1: 'first', c2: undefined })
  const both = withNotes(calls, [note('first', { ...kim, start: T0 + 60_500 }), note('second', { ...kim, start: T0 + 75_500 })])
  assert.deepEqual(Object.fromEntries(both.filter((r) => r.call).map((r) => [r.call!.id, r.note?.id])), { c1: 'first', c2: 'second' })
  // Ohne Annahmezeit zählt der Beginn
  const plain = withNotes([call('c1', T0)], [note('n', { ...kim, start: T0 + 20_000 })])
  assert.equal(plain[0].note?.id, 'n')
})

test('Anrufliste: schnell neu gewählt, die Mitschrift des neuen Anrufs bleibt vom vorigen fern', () => {
  const kim = { peerMri: '8:orgid:kim' }
  const first = call('c1', T0, { connectedAt: T0 + 5_000, endedAt: T0 + 30_000 })
  // Der zweite Anruf steht noch nicht im Verlauf
  const rows = withNotes([first], [note('second', { ...kim, start: T0 + 60_000, end: T0 + 120_000 })])
  assert.deepEqual(
    rows.map((r) => [r.call?.id ?? '-', r.note?.id ?? '-']),
    [
      ['-', 'second'],
      ['c1', '-']
    ]
  )
  // Auch wenn der neue Anruf nur Sekunden nach dem Ende des vorigen beginnt
  assert.equal(withNotes([first], [note('quick', { ...kim, start: T0 + 37_000 })]).find((r) => r.call)?.note, undefined)
  // Die eigene Mitschrift beginnt mit dem Gespräch und passt
  assert.equal(withNotes([first], [note('own', { ...kim, start: T0 + 5_500, end: T0 + 29_000 })])[0].note?.id, 'own')
  // Mitschrift endete, bevor der Anruf laut Teams begann: ein anderer Anruf
  const later = call('c2', T0 + 200_000, { connectedAt: T0 + 205_000 })
  assert.equal(withNotes([later], [note('early', { ...kim, start: T0 + 30_000, end: T0 + 90_000 })]).find((r) => r.call)?.note, undefined)
})

test('Anrufliste: ohne gleiche Person oder gleichen Chat, oder in der anderen Richtung, keine Zuordnung', () => {
  const calls = [call('c1', T0), call('g1', T0 + 30_000, { peerMri: undefined, threadId: '19:gruppe@thread.v2' })]
  const rows = withNotes(calls, [
    note('group-unknown', { kind: 'group', title: 'Gruppe', start: T0 + 5_000 }),
    note('kim-in', { start: T0, peerMri: '8:orgid:kim', direction: 'incoming' }),
    note('group', { kind: 'group', title: 'Gruppe', start: T0 + 31_000, conversationId: '19:gruppe@thread.v2' })
  ])
  const pairs = Object.fromEntries(rows.filter((r) => r.call).map((r) => [r.call!.id, r.note?.id]))
  assert.deepEqual(pairs, { c1: undefined, g1: 'group' })
  assert.deepEqual(rows.filter((r) => !r.call).map((r) => r.note!.id).sort(), ['group-unknown', 'kim-in'])
  // 1:1 mit Kim nicht am Gruppenanruf, den Kim kurz danach startete
  const group = call('g2', T0 + 20_000, { direction: 'incoming', threadId: '19:gruppe@thread.v2' })
  const one = withNotes([group], [note('kim', { start: T0, peerMri: '8:orgid:kim', direction: 'incoming' })])
  assert.equal(one.find((r) => r.call)?.note, undefined)
  // Auch ohne Thread im Verlauf, wenn Teams den Eintrag als Gruppenanruf führt
  const multi = call('g3', T0 + 20_000, { direction: 'incoming', threadId: '', callType: 'multiParty' })
  assert.equal(withNotes([multi], [note('kim', { start: T0, peerMri: '8:orgid:kim', direction: 'incoming' })]).find((r) => r.call)?.note, undefined)
  assert.equal(withNotes([{ ...multi, callType: 'twoParty' }], [note('kim', { start: T0, peerMri: '8:orgid:kim', direction: 'incoming' })]).find((r) => r.call)?.note?.id, 'kim')
})

// ---------- WAV ----------

test('WAV: Kopf mit Größen, auch nach abgebrochener Aufnahme', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wav-'))
  const w = new WavWriter(join(dir, 'a.wav'))
  w.write(new Uint8Array(new Int16Array([1, 2, 3, 4]).buffer))
  w.write(new Uint8Array(new Int16Array([5, 6]).buffer))
  await w.close()
  const buf = readFileSync(join(dir, 'a.wav'))
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF')
  assert.equal(buf.readUInt32LE(4), 36 + 12)
  assert.equal(buf.readUInt32LE(24), 16_000)
  assert.equal(buf.readUInt32LE(40), 12)
  assert.deepEqual([...new Int16Array(buf.buffer, buf.byteOffset + 44, 6)], [1, 2, 3, 4, 5, 6])
  // Absturz mitten in der Aufnahme: Kopf noch mit 0, ungerade Länge
  writeFileSync(join(dir, 'b.wav'), Buffer.concat([wavHeader(0), Buffer.alloc(7)]))
  assert.equal(finishWav(join(dir, 'b.wav')), 3)
  assert.equal(readFileSync(join(dir, 'b.wav')).readUInt32LE(40), 6)
  rmSync(dir, { recursive: true, force: true })
})

test('WAV: Stille am Ende fürs letzte Wort, nur einmal, auch nach einem Absturz', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wav-'))
  const f = join(dir, 'a.wav')
  const tail = WAV_TAIL_SAMPLES * 2
  // Nach einem Absturz: Kopf mit 0, ungerade Länge
  writeFileSync(f, Buffer.concat([wavHeader(0), Buffer.from([1, 2, 3, 4, 5])]))
  padWav(f)
  let buf = readFileSync(f)
  assert.equal(buf.length, 44 + 5 + tail)
  assert.equal(buf.readUInt32LE(40), 4 + tail)
  assert.deepEqual([...buf.subarray(44, 48)], [1, 2, 3, 4])
  assert.ok(buf.subarray(49).every((b) => b === 0))
  // Zweiter Versuch: endet schon mit Stille, bleibt gleich
  padWav(f)
  assert.equal(readFileSync(f).length, 44 + 5 + tail)
  // Abbruch nach dem Anhängen, vor dem neuen Kopf: Der Kopf wird trotzdem richtig
  const raw = readFileSync(f)
  raw.writeUInt32LE(4, 40)
  writeFileSync(f, raw)
  padWav(f)
  assert.equal(readFileSync(f).readUInt32LE(40), 4 + tail)
  assert.equal(readFileSync(f).length, 44 + 5 + tail)
  // Lange stille Aufnahme: nichts anhängen
  writeFileSync(f, Buffer.concat([wavHeader(tail + 2), Buffer.from([9, 9]), Buffer.alloc(tail)]))
  padWav(f)
  buf = readFileSync(f)
  assert.equal(buf.length, 44 + 2 + tail)
  rmSync(dir, { recursive: true, force: true })
})

// ---------- Speicher und Ablauf ----------

interface FakeHelper {
  present: boolean
  calls: string[]
  transcribe(file: string, locales: string[]): Promise<Transcribed>
  summarize(text: string, locale: string): Promise<CallNoteSummaryText>
}

// heard: welche Sprache die „Erkennung“ je Spur findet (sonst die erste angefragte)
function fakeHelper(o: { failTranscribe?: string; failSummary?: string; wavs?: { file: string; samples: number }[]; heard?: Record<'me' | 'others', string> } = {}): FakeHelper {
  const h: FakeHelper = {
    present: true,
    calls: [],
    async transcribe(file, locales) {
      const name = file.split('/').pop()!
      h.calls.push(`transcribe:${name}:${locales.join('+')}`)
      if (o.failTranscribe) throw new NoteError(o.failTranscribe)
      if (name.endsWith('.wav')) o.wavs?.push({ file: name, samples: readFileSync(file).readUInt32LE(40) / 2 })
      const track = /-me\./.test(name) ? 'me' : 'others'
      const locale = o.heard?.[track] ?? locales[0]
      const text = track === 'me' ? 'Hallo Kim' : 'Hallo Tim'
      return { segments: [{ start: track === 'me' ? 0.5 : 1, end: track === 'me' ? 1.5 : 2, text }], found: [{ locale, text: text.length }] }
    },
    async summarize(text, locale) {
      h.calls.push(`summarize:${locale}:${text}`)
      if (o.failSummary) throw new NoteError(o.failSummary)
      return { overview: 'Begrüßung', points: ['Hallo'], decisions: [], tasks: [] }
    }
  }
  return h
}

const LANG = { language: () => 'de-DE', candidates: () => ['de-DE', 'en-US'] }
const meta: NoteMeta = { accountId: 'a1', kind: 'call', title: 'Kim', direction: 'outgoing', peerMri: '8:orgid:kim', start: T0, me: 'Tim', others: 'Kim' }
// Eine Sekunde Ton je Spur in vier Stücken: ich laut, Gegenseite laut
const chunk = (value: number) => new Uint8Array(new Int16Array(4000).fill(value).buffer)

function store(helper: FakeHelper, extra: Partial<ConstructorParameters<typeof CallNotes>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'notes-'))
  const changes: CallNoteInfo[][] = []
  const processed: unknown[] = []
  const notes = new CallNotes({ dir, helper, ...LANG, now: () => T0 + 120_000, changed: (l) => changes.push(l), log: quiet, processed: (r) => processed.push(r), ...extra })
  return { dir, notes, changes, processed, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

// note.json wie direkt nach dem Speichern als „fertig“, bevor der Ton gelöscht war
function withAudio(dir: string, id: string): void {
  const f = join(dir, id, 'note.json')
  writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), audio: true }))
}

async function settled(notes: CallNotes, id: string): Promise<CallNoteInfo> {
  for (let i = 0; i < 100; i++) {
    const n = notes.list().find((x) => x.id === id)!
    if (n.status === 'done' || n.status === 'failed') return n
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error('nicht fertig')
}

test('Mitschrift: aufnehmen, nach dem Anruf mitschreiben, zusammenfassen und den Ton löschen', async () => {
  const wavs: { file: string; samples: number }[] = []
  const helper = fakeHelper({ wavs })
  const { dir, notes, processed, cleanup } = store(helper)
  const id = notes.start(meta)
  assert.equal(notes.list()[0].status, 'recording')
  for (let i = 1; i <= 4; i++) notes.audio(id, chunk(3000), chunk(2000), T0 + 5000 + i * 250)
  notes.participants(id, ['Kim'])
  notes.participants(id, ['Kim'])
  await notes.finish(id, T0 + 70_000)
  const done = await settled(notes, id)
  assert.equal(done.status, 'done')
  assert.equal(done.lines, 2)
  assert.deepEqual(done.participants, ['Kim'])
  assert.deepEqual(done.summary, { overview: 'Begrüßung', points: ['Hallo'], decisions: [], tasks: [] })
  assert.deepEqual(wavs, [
    { file: 'p0-me.wav', samples: 16_000 + WAV_TAIL_SAMPLES },
    { file: 'p0-others.wav', samples: 16_000 + WAV_TAIL_SAMPLES }
  ])
  assert.equal(helper.calls.at(-1), 'summarize:de-DE:Tim: Hallo Kim\nKim: Hallo Tim')
  const full = notes.get(id)!
  // Beginn des ersten Stücks: Ankunft des ersten Stücks minus seine Länge
  assert.equal(full.transcript[0].at, T0 + 5000 + 500)
  assert.equal(full.transcript[0].speaker, 'Tim')
  assert.equal(full.transcript[1].speaker, 'Kim')
  assert.equal(full.locale, 'de-DE')
  assert.ok(!('parts' in full))
  // Nur Text bleibt
  assert.deepEqual(readdirSync(join(dir, id)), ['note.json'])
  assert.deepEqual(processed, [{ status: 'done', error: undefined, minutes: 0, lines: 2, summary: true }])
  // Unbekannte IDs löschen nichts, auch keine Pfade außerhalb des Ordners
  mkdirSync(join(dir, '..', `${id}-nachbar`))
  notes.delete(`../${id}-nachbar`)
  assert.ok(existsSync(join(dir, '..', `${id}-nachbar`)))
  rmSync(join(dir, '..', `${id}-nachbar`), { recursive: true })
  notes.delete(id)
  assert.equal(notes.list().length, 0)
  assert.ok(!existsSync(join(dir, id)))
  cleanup()
})

test('Mitschrift: stille Spur wird nicht mitgeschrieben, Pause beginnt ein neues Stück', async () => {
  const helper = fakeHelper()
  const { notes, cleanup } = store(helper)
  const id = notes.start(meta)
  for (let i = 1; i <= 4; i++) notes.audio(id, chunk(3000), chunk(0), T0 + i * 250)
  notes.pause(id)
  // Während der Pause kommt noch Ton an: verworfen
  notes.audio(id, chunk(3000), chunk(3000), T0 + 2000)
  notes.resume(id)
  for (let i = 1; i <= 4; i++) notes.audio(id, chunk(0), chunk(3000), T0 + 30_000 + i * 250)
  await notes.finish(id, T0 + 40_000)
  await settled(notes, id)
  assert.deepEqual(
    helper.calls.filter((c) => c.startsWith('transcribe')),
    ['transcribe:p0-me.wav:de-DE', 'transcribe:p1-others.wav:de-DE']
  )
  const t = notes.get(id)!.transcript
  assert.deepEqual(
    t.map((e) => [e.speaker, e.at! - T0]),
    [
      ['Tim', 500],
      ['Kim', 30_000 + 1000]
    ]
  )
  cleanup()
})

test('Mitschrift: unter einer Sekunde Ton bleibt nichts', async () => {
  const { dir, notes, cleanup } = store(fakeHelper())
  const id = notes.start(meta)
  notes.audio(id, chunk(3000), chunk(3000), T0)
  await notes.finish(id, T0 + 1000)
  assert.equal(notes.list().length, 0)
  assert.ok(!existsSync(join(dir, id)))
  cleanup()
})

test('Mitschrift: Fehler bleibt mit Code und Ton, erneut versuchen klappt', async () => {
  const helper = fakeHelper({ failTranscribe: 'locale-unsupported' })
  const { dir, notes, processed, cleanup } = store(helper)
  const id = notes.start(meta)
  for (let i = 1; i <= 4; i++) notes.audio(id, chunk(3000), chunk(3000), T0 + i * 250)
  await notes.finish(id, T0 + 5000)
  const failed = await settled(notes, id)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error, 'locale-unsupported')
  assert.ok(existsSync(join(dir, id, 'p0-me.wav')))
  assert.deepEqual(processed, [{ status: 'failed', error: 'locale-unsupported', minutes: 0, lines: 0, summary: false }])
  helper.transcribe = fakeHelper().transcribe
  notes.retry(id)
  const done = await settled(notes, id)
  assert.equal(done.status, 'done')
  assert.equal(done.error, undefined)
  assert.equal(done.lines, 2)
  cleanup()
})

test('Mitschrift: ohne Zusammenfassung bleibt das Transkript, erneut versuchen fasst nur zusammen', async () => {
  const helper = fakeHelper({ failSummary: 'model-unavailable' })
  const { notes, cleanup } = store(helper)
  const id = notes.start(meta)
  for (let i = 1; i <= 4; i++) notes.audio(id, chunk(3000), chunk(3000), T0 + i * 250)
  await notes.finish(id, T0 + 5000)
  const done = await settled(notes, id)
  assert.equal(done.status, 'done')
  assert.equal(done.error, 'model-unavailable')
  assert.equal(done.summary, undefined)
  assert.equal(done.lines, 2)
  helper.summarize = fakeHelper().summarize
  helper.calls.length = 0
  notes.retry(id)
  const again = await settled(notes, id)
  assert.equal(again.summary?.overview, 'Begrüßung')
  assert.equal(helper.calls.filter((c) => c.startsWith('transcribe')).length, 0)
  cleanup()
})

test('Mitschrift: nach einem Absturz mitten im Anruf macht der nächste Start sie fertig', async () => {
  const wavs: { file: string; samples: number }[] = []
  const first = store(fakeHelper())
  const id = first.notes.start(meta)
  for (let i = 1; i <= 4; i++) first.notes.audio(id, chunk(3000), chunk(3000), T0 + i * 250)
  // Beenden der App: Aufnahme geschlossen, nichts ausgewertet
  await first.notes.stopAll()
  await first.notes.finish(id, T0 + 5000)
  assert.equal(first.notes.list()[0].status, 'recording')
  // Kopf wie nach einem Absturz: Größen noch 0
  const f = join(first.dir, id, 'p0-me.wav')
  const raw = readFileSync(f)
  raw.writeUInt32LE(0, 40)
  writeFileSync(f, raw)
  const helper = fakeHelper({ wavs })
  // Die Datei wurde viel später zuletzt geändert: Das Ende ergibt sich trotzdem aus Beginn und Länge (1 s)
  utimesSync(f, new Date(T0 + 3 * 86_400_000), new Date(T0 + 3 * 86_400_000))
  const second = new CallNotes({ dir: first.dir, helper, language: () => 'en-US', candidates: () => ['en-US', 'de-DE'], changed: () => {}, log: quiet })
  second.recover()
  const done = await settled(second, id)
  assert.equal(done.status, 'done')
  assert.equal(done.lines, 2)
  assert.equal(done.end, T0 + 1000)
  assert.deepEqual(wavs[0], { file: 'p0-me.wav', samples: 16_000 + WAV_TAIL_SAMPLES })
  // Die Sprache bleibt die der Aufnahme
  assert.ok(helper.calls.every((c) => !c.startsWith('transcribe') || c.endsWith(':de-DE')))
  first.cleanup()
})

test('Mitschrift: Absturz ohne Beenden, der Beginn des Stücks steht schon auf der Platte', async () => {
  const first = store(fakeHelper())
  const id = first.notes.start(meta)
  for (let i = 1; i <= 4; i++) first.notes.audio(id, chunk(3000), chunk(3000), T0 + i * 250)
  // Daten auf der Platte, aber weder finish() noch stopAll(): wie ein Absturz mitten im Anruf
  await new Promise((r) => setTimeout(r, 100))
  const second = new CallNotes({ dir: first.dir, helper: fakeHelper(), ...LANG, changed: () => {}, log: quiet })
  second.recover()
  const done = await settled(second, id)
  assert.equal(done.status, 'done')
  assert.equal(done.lines, 2)
  assert.equal(second.get(id)!.transcript[0].at, T0 + 500)
  first.cleanup()
})

test('Mitschrift: Ende zwischen „fertig“ und dem Löschen des Tons, der nächste Start löscht ihn', async () => {
  const first = store(fakeHelper())
  const id = first.notes.start(meta)
  for (let i = 1; i <= 4; i++) first.notes.audio(id, chunk(3000), chunk(3000), T0 + i * 250)
  await first.notes.finish(id, T0 + 5000)
  assert.equal((await settled(first.notes, id)).status, 'done')
  // Ton wie nach einem Ende direkt nach dem Speichern als „fertig“, vor dem Löschen
  writeFileSync(join(first.dir, id, 'p0-me.wav'), Buffer.alloc(44))
  writeFileSync(join(first.dir, id, 'p0-others.wav'), Buffer.alloc(44))
  withAudio(first.dir, id)
  // Auch mit ausgeschaltetem Experiment (recover(false))
  const second = new CallNotes({ dir: first.dir, helper: fakeHelper(), ...LANG, changed: () => {}, log: quiet })
  second.recover(false)
  assert.deepEqual(readdirSync(join(first.dir, id)), ['note.json'])
  assert.equal(second.list()[0].status, 'done')
  first.cleanup()
})

test('Mitschrift: Start mit ausgeschaltetem Experiment macht nichts fertig, ein Löschfehler hält ihn nicht auf', async () => {
  const first = store(fakeHelper())
  const open = first.notes.start(meta)
  for (let i = 1; i <= 4; i++) first.notes.audio(open, chunk(3000), chunk(3000), T0 + i * 250)
  await first.notes.stopAll()
  await first.notes.finish(open, T0 + 5000)
  const done = store(fakeHelper())
  const id = done.notes.start(meta)
  for (let i = 1; i <= 4; i++) done.notes.audio(id, chunk(3000), chunk(3000), T0 + i * 250)
  await done.notes.finish(id, T0 + 5000)
  await settled(done.notes, id)
  // Ton, der sich nicht löschen lässt (ein Ordner statt der Datei), und einer, der sich löschen lässt
  mkdirSync(join(done.dir, id, 'p0-me.wav'))
  writeFileSync(join(done.dir, id, 'p0-me.wav', 'x'), '')
  writeFileSync(join(done.dir, id, 'p0-others.wav'), Buffer.alloc(44))
  withAudio(done.dir, id)
  const warnings: unknown[][] = []
  const log = { ...quiet, warn: (...a: unknown[]) => warnings.push(a) }
  const helper = fakeHelper()
  const off = new CallNotes({ dir: first.dir, helper, ...LANG, changed: () => {}, log })
  off.recover(false)
  assert.equal(off.list()[0].status, 'recording')
  assert.equal(helper.calls.length, 0)
  const again = new CallNotes({ dir: done.dir, helper, ...LANG, changed: () => {}, log })
  assert.doesNotThrow(() => again.recover())
  assert.deepEqual(readdirSync(join(done.dir, id)).sort(), ['note.json', 'p0-me.wav'])
  assert.equal(warnings[0][0], '[notes] Ton nicht gelöscht')
  // Eine Aufnahme, die sich nicht abschließen lässt, hält den Start ebenso nicht auf. Sie steht als gescheitert da,
  // „Erneut versuchen“ schließt sie noch einmal ab und schreibt mit.
  const wav = join(first.dir, open, 'p0-me.wav')
  renameSync(wav, `${wav}.bak`)
  mkdirSync(wav)
  const on = new CallNotes({ dir: first.dir, helper, ...LANG, changed: () => {}, log })
  assert.doesNotThrow(() => on.recover())
  assert.equal(warnings.at(-1)![0], '[notes] Wiederaufnahme gescheitert')
  assert.deepEqual([on.list()[0].status, on.list()[0].error], ['failed', 'recover-failed'])
  assert.equal(JSON.parse(readFileSync(join(first.dir, open, 'note.json'), 'utf8')).status, 'failed')
  on.retry(open)
  assert.deepEqual([on.list()[0].status, on.list()[0].error], ['failed', 'recover-failed'])
  // Neu mitschreiben geht erst, wenn die Aufnahme abgeschlossen ist
  on.redo(open, 'en-US')
  assert.deepEqual([on.list()[0].status, on.list()[0].error], ['failed', 'recover-failed'])
  rmSync(wav, { recursive: true })
  renameSync(`${wav}.bak`, wav)
  on.retry(open)
  const fixed = await settled(on, open)
  assert.deepEqual([fixed.status, fixed.error, fixed.lines], ['done', undefined, 2])
  first.cleanup()
  done.cleanup()
})

test('Mitschrift: Löschen scheitert, die Mitschrift bleibt (auch nach einem Neustart) und lässt sich danach löschen', { skip: process.getuid?.() === 0 }, async () => {
  const { dir, notes, cleanup } = store(fakeHelper())
  const id = notes.start(meta)
  for (let i = 1; i <= 4; i++) notes.audio(id, chunk(3000), chunk(3000), T0 + i * 250)
  await notes.finish(id, T0 + 5000)
  await settled(notes, id)
  // Ordner schreibgeschützt: nichts lässt sich löschen
  chmodSync(join(dir, id), 0o555)
  assert.throws(() => notes.delete(id), /EACCES|EPERM/)
  assert.equal(notes.list().length, 1)
  chmodSync(join(dir, id), 0o755)
  // Ein Rest Ton, der sich nicht löschen lässt (geschützter Ordner an seiner Stelle): note.json bleibt
  const stuck = join(dir, id, 'p0-me.wav')
  mkdirSync(join(stuck, 'x'), { recursive: true })
  writeFileSync(join(stuck, 'x', 'y'), '')
  chmodSync(join(stuck, 'x'), 0o555)
  // note.json neu anlegen, damit es im Ordner vor dem Rest steht (tmpfs listet das Neueste zuerst)
  const json = readFileSync(join(dir, id, 'note.json'))
  rmSync(join(dir, id, 'note.json'))
  writeFileSync(join(dir, id, 'note.json'), json)
  // macOS meldet hier ENOTEMPTY statt EACCES
  assert.throws(() => notes.delete(id), /EACCES|EPERM|ENOTEMPTY/)
  assert.ok(existsSync(join(dir, id, 'note.json')))
  const restarted = new CallNotes({ dir, helper: fakeHelper(), ...LANG, changed: () => {}, log: quiet })
  assert.deepEqual(
    restarted.list().map((n) => n.id),
    [id]
  )
  chmodSync(join(stuck, 'x'), 0o755)
  notes.delete(id)
  assert.equal(notes.list().length, 0)
  assert.ok(!existsSync(join(dir, id)))
  // Nur der leere Ordner bleibt (Ordner aller Mitschriften schreibgeschützt): Die Mitschrift ist trotzdem gelöscht
  const other = notes.start(meta)
  for (let i = 1; i <= 4; i++) notes.audio(other, chunk(3000), chunk(3000), T0 + i * 250)
  await notes.finish(other, T0 + 5000)
  await settled(notes, other)
  chmodSync(dir, 0o555)
  assert.doesNotThrow(() => notes.delete(other))
  chmodSync(dir, 0o755)
  assert.equal(notes.list().length, 0)
  assert.deepEqual(readdirSync(join(dir, other)), [])
  cleanup()
})

test('Mitschrift: Beenden während der Zusammenfassung lässt sie offen, die nächste wartet', async () => {
  const helper = fakeHelper()
  let fail: (e: Error) => void = () => {}
  let calls = 0
  helper.summarize = () => {
    calls++
    return new Promise((_ok, no) => (fail = no))
  }
  const { dir, notes, cleanup } = store(helper)
  const a = notes.start(meta)
  for (let i = 1; i <= 4; i++) notes.audio(a, chunk(3000), chunk(3000), T0 + i * 250)
  await notes.finish(a, T0 + 5000)
  const b = notes.start({ ...meta, start: T0 + 60_000 })
  for (let i = 1; i <= 4; i++) notes.audio(b, chunk(3000), chunk(3000), T0 + 60_000 + i * 250)
  await notes.finish(b, T0 + 65_000)
  for (let i = 0; i < 50 && !calls; i++) await new Promise((r) => setTimeout(r, 10))
  // App endet: stopAll(), dann bricht der Helfer ab
  await notes.stopAll()
  fail(new NoteError('failed', 'stopped'))
  await new Promise((r) => setTimeout(r, 100))
  const saved = (id: string) => JSON.parse(readFileSync(join(dir, id, 'note.json'), 'utf8'))
  assert.equal(saved(a).status, 'summarizing')
  assert.equal(saved(a).transcript.length, 2)
  assert.ok(existsSync(join(dir, a, 'p0-me.wav')))
  assert.equal(saved(b).status, 'transcribing')
  assert.equal(calls, 1)
  cleanup()
})

test('Mitschrift: ohne Hilfsprogramm scheitert sie mit „unsupported“', async () => {
  const helper = fakeHelper()
  helper.present = false
  const { notes, cleanup } = store(helper)
  const id = notes.start(meta)
  for (let i = 1; i <= 4; i++) notes.audio(id, chunk(3000), chunk(3000), T0 + i * 250)
  await notes.finish(id, T0 + 5000)
  assert.equal((await settled(notes, id)).error, 'unsupported')
  cleanup()
})

// ---------- Sprache und aufgehobener Ton ----------

// Verkleinern wie afconvert: neue Datei neben der WAV-Datei
const fakeCompress = async (wav: string) => {
  const out = wav.replace(/\.wav$/, '.m4a')
  writeFileSync(out, 'aac')
  return out
}

async function recorded(notes: CallNotes, start = meta.start): Promise<string> {
  const id = notes.start({ ...meta, start })
  for (let i = 1; i <= 4; i++) notes.audio(id, chunk(3000), chunk(3000), start + i * 250)
  await notes.finish(id, start + 60_000)
  await settled(notes, id)
  return id
}

// Bis die Warteschlange (Verkleinern) durch ist
const drained = () => new Promise((r) => setTimeout(r, 50))

test('Ton aufheben: verkleinert, mit Frist, neu mitschreiben in einer anderen Sprache, danach gelöscht', async () => {
  const helper = fakeHelper()
  let now = T0 + 120_000
  const { dir, notes, cleanup } = store(helper, { keepAudioDays: () => 30, compress: fakeCompress, now: () => now })
  const id = await recorded(notes)
  await drained()
  assert.deepEqual(readdirSync(join(dir, id)).sort(), ['note.json', 'p0-me.m4a', 'p0-others.m4a'])
  const info = notes.list()[0]
  assert.equal(info.audio, true)
  assert.equal(info.audioUntil, T0 + 60_000 + 30 * 86_400_000)
  assert.equal(info.language, 'de-DE')
  // Falsche Sprache erwischt: auf Englisch neu, aus dem verkleinerten Ton
  helper.calls.length = 0
  notes.redo(id, 'en-US')
  assert.equal(notes.list()[0].status, 'transcribing')
  // Bis das neue Transkript da ist, bleibt das alte samt Zusammenfassung
  assert.equal(notes.get(id)!.transcript.length, 2)
  assert.ok(notes.get(id)!.summary)
  const again = await settled(notes, id)
  assert.equal(again.status, 'done')
  assert.equal(again.language, 'en-US')
  assert.deepEqual(helper.calls.slice(0, 2), ['transcribe:p0-me.m4a:en-US', 'transcribe:p0-others.m4a:en-US'])
  assert.match(helper.calls[2], /^summarize:en-US:/)
  assert.equal(notes.get(id)!.locale, 'en-US')
  assert.equal(again.lines, 2)
  // Noch nicht abgelaufen: bleibt
  notes.expire()
  assert.ok(existsSync(join(dir, id, 'p0-me.m4a')))
  // Frist um: Ton weg, neu mitschreiben geht nicht mehr, der Text bleibt
  now = T0 + 31 * 86_400_000
  notes.expire()
  assert.deepEqual(readdirSync(join(dir, id)), ['note.json'])
  assert.equal(notes.list()[0].audio, false)
  assert.equal(notes.list()[0].audioUntil, undefined)
  notes.redo(id, 'de-DE')
  assert.equal(notes.list()[0].status, 'done')
  assert.equal(notes.get(id)!.transcript.length, 2)
  // Nach einem Neustart weiß die Mitschrift, dass der Ton fehlt
  const restarted = new CallNotes({ dir, helper, ...LANG, keepAudioDays: () => 30, changed: () => {}, log: quiet })
  assert.equal(restarted.list()[0].audio, false)
  cleanup()
})

test('Ton aufheben: „bis ich lösche“ ohne Frist, „nicht aufheben“ löscht wie bisher, kürzer gestellt löscht Älteres', async () => {
  let days = -1
  const { dir, notes, cleanup } = store(fakeHelper(), { keepAudioDays: () => days, compress: fakeCompress, now: () => T0 + 400 * 86_400_000 })
  const keep = await recorded(notes)
  await drained()
  assert.equal(notes.list()[0].audio, true)
  assert.equal(notes.list()[0].audioUntil, undefined)
  notes.expire()
  assert.ok(existsSync(join(dir, keep, 'p0-me.m4a')))
  // Auf 7 Tage gestellt: Der Ton von vor über einem Jahr geht
  days = 7
  notes.expire()
  assert.deepEqual(readdirSync(join(dir, keep)), ['note.json'])
  days = 0
  const gone = await recorded(notes, T0 + 400 * 86_400_000)
  await drained()
  assert.deepEqual(readdirSync(join(dir, gone)), ['note.json'])
  assert.equal(notes.list().find((n) => n.id === gone)!.audio, false)
  cleanup()
})

test('Ton aufheben: lässt er sich nicht verkleinern, bleibt die WAV-Datei, und neu mitschreiben nimmt sie', async () => {
  const helper = fakeHelper()
  const warnings: unknown[][] = []
  const { dir, notes, cleanup } = store(helper, {
    keepAudioDays: () => 30,
    compress: async () => {
      throw new Error('afconvert fehlt')
    },
    log: { ...quiet, warn: (...a: unknown[]) => warnings.push(a) }
  })
  const id = await recorded(notes)
  await drained()
  assert.deepEqual(readdirSync(join(dir, id)).sort(), ['note.json', 'p0-me.wav', 'p0-others.wav'])
  assert.equal(warnings[0][0], '[notes] Ton nicht verkleinert')
  helper.calls.length = 0
  notes.redo(id, 'auto')
  await settled(notes, id)
  assert.deepEqual(helper.calls.slice(0, 2), ['transcribe:p0-me.wav:de-DE+en-US', 'transcribe:p0-others.wav:de-DE+en-US'])
  // Nach einem Ende zwischen Verkleinern und Löschen der WAV-Datei: beim Start nur noch die WAV-Datei weg
  writeFileSync(join(dir, id, 'p0-me.m4a'), 'aac')
  let compressed = 0
  const restarted = new CallNotes({ dir, helper, ...LANG, keepAudioDays: () => 30, compress: async (w) => (compressed++, fakeCompress(w)), changed: () => {}, log: quiet })
  restarted.recover()
  await drained()
  assert.equal(compressed, 1)
  assert.deepEqual(readdirSync(join(dir, id)).sort(), ['note.json', 'p0-me.m4a', 'p0-others.m4a'])
  cleanup()
})

test('Neu mitschreiben scheitert: Transkript, Zusammenfassung und Sprache bleiben, der Grund steht dabei', async () => {
  const helper = fakeHelper()
  const { dir, notes, cleanup } = store(helper, { keepAudioDays: () => 30, compress: fakeCompress })
  const id = await recorded(notes)
  await drained()
  const before = notes.get(id)!
  helper.transcribe = fakeHelper({ failTranscribe: 'locale-unsupported' }).transcribe
  notes.redo(id, 'fr-FR')
  const after = await settled(notes, id)
  assert.deepEqual([after.status, after.error, after.redoError, after.language], ['done', undefined, 'locale-unsupported', 'de-DE'])
  const n = notes.get(id)!
  assert.deepEqual([n.transcript, n.summary, n.locale], [before.transcript, before.summary, before.locale])
  assert.equal(n.audio, true)
  // Der nächste Versuch klappt: neues Transkript, neue Zusammenfassung, Hinweis weg
  helper.transcribe = fakeHelper({ heard: { me: 'en-US', others: 'en-US' } }).transcribe
  helper.calls.length = 0
  notes.redo(id, 'en-US')
  const ok = await settled(notes, id)
  assert.deepEqual([ok.status, ok.redoError, ok.language], ['done', undefined, 'en-US'])
  assert.match(helper.calls.find((c) => c.startsWith('summarize'))!, /^summarize:en-US:/)
  // Ende mitten im Neu-Mitschreiben: Der nächste Start macht es fertig, mit der neuen Sprache
  const stopped = store(helper, { keepAudioDays: () => 30, compress: fakeCompress })
  const other = await recorded(stopped.notes)
  await drained()
  helper.transcribe = () => new Promise(() => {})
  stopped.notes.redo(other, 'en-US')
  await stopped.notes.stopAll()
  const fresh = fakeHelper()
  helper.transcribe = fresh.transcribe
  const restarted = new CallNotes({ dir: stopped.dir, helper, ...LANG, keepAudioDays: () => 30, now: () => T0 + 120_000, changed: () => {}, log: quiet })
  restarted.recover()
  const resumed = await settled(restarted, other)
  assert.deepEqual([resumed.status, resumed.language, resumed.redoError], ['done', 'en-US', undefined])
  assert.deepEqual(fresh.calls, ['transcribe:p0-me.m4a:en-US', 'transcribe:p0-others.m4a:en-US'])
  assert.ok(existsSync(join(dir, id, 'p0-me.m4a')))
  // In der anderen Sprache nichts verstanden: Die bisherige Mitschrift bleibt
  helper.transcribe = async () => ({ segments: [], found: [] })
  const kept = notes.get(id)!
  notes.redo(id, 'fr-FR')
  const empty = await settled(notes, id)
  assert.deepEqual([empty.status, empty.redoError, empty.language, empty.lines], ['done', 'redo-empty', 'en-US', kept.lines])
  assert.deepEqual(notes.get(id)!.summary, kept.summary)
  stopped.cleanup()
  cleanup()
})

test('Ton aufheben: Gescheiterte behalten ihn mindestens einen Tag, danach „Ton gelöscht“ statt „Erneut versuchen“', async () => {
  let now = T0 + 120_000
  let days = 0
  const helper = fakeHelper({ failTranscribe: 'timeout' })
  const { dir, notes, cleanup } = store(helper, { keepAudioDays: () => days, compress: fakeCompress, now: () => now })
  const id = await recorded(notes)
  await drained()
  let n = notes.list()[0]
  assert.deepEqual([n.status, n.error, n.audio, n.audioUntil], ['failed', 'timeout', true, T0 + 60_000 + 86_400_000])
  assert.deepEqual(readdirSync(join(dir, id)).sort(), ['note.json', 'p0-me.m4a', 'p0-others.m4a'])
  now = T0 + 2 * 86_400_000
  notes.expire()
  n = notes.list()[0]
  assert.deepEqual([n.status, n.error, n.audio], ['failed', 'audio-gone', false])
  assert.deepEqual(readdirSync(join(dir, id)), ['note.json'])
  // „Bis ich lösche“: auch Gescheiterte ohne Frist
  days = -1
  const kept = await recorded(notes, T0 + 3_600_000)
  await drained()
  notes.expire()
  assert.deepEqual([notes.get(kept)!.audio, notes.get(kept)!.audioUntil], [true, undefined])
  cleanup()
})

test('Ton aufheben: Ablauf während des Verkleinerns wartet, halb verkleinerte Dateien gehen mit', async () => {
  let now = T0 + 120_000
  let release = () => {}
  const { dir, notes, cleanup } = store(fakeHelper(), {
    keepAudioDays: () => 7,
    now: () => now,
    compress: async (wav) => {
      writeFileSync(wav.replace(/\.wav$/, '.m4a.part'), 'aa')
      await new Promise<void>((r) => (release = r))
      renameSync(wav.replace(/\.wav$/, '.m4a.part'), wav.replace(/\.wav$/, '.m4a'))
      return wav.replace(/\.wav$/, '.m4a')
    }
  })
  const id = await recorded(notes)
  await drained()
  now = T0 + 8 * 86_400_000
  // Der Konverter läuft noch: erst danach löschen
  notes.expire()
  assert.ok(existsSync(join(dir, id, 'p0-me.m4a.part')))
  // Auch der Start (Experiment wieder an) löscht nicht unter dem Konverter weg
  notes.recover()
  assert.ok(existsSync(join(dir, id, 'p0-me.m4a.part')))
  release()
  await drained()
  release()
  await drained()
  // Danach prüft das Verkleinern die Frist selbst
  assert.deepEqual(readdirSync(join(dir, id)), ['note.json'])
  // Ende mitten im Verkleinern: Beim Ablauf geht auch die halbe Datei
  let now2 = T0 + 120_000
  const { dir: dir2, notes: notes2, cleanup: cleanup2 } = store(fakeHelper(), { keepAudioDays: () => 7, now: () => now2 })
  const other = await recorded(notes2)
  writeFileSync(join(dir2, other, 'p0-me.m4a.part'), 'aa')
  now2 = T0 + 8 * 86_400_000
  // Dazu ein Stück, das ein Absturz nicht mehr in note.json schaffte
  writeFileSync(join(dir2, other, 'p1-me.wav'), Buffer.alloc(44))
  notes2.expire()
  assert.deepEqual(readdirSync(join(dir2, other)), ['note.json'])
  cleanup2()
  cleanup()
})

test('Automatisch: Zusammenfassung in der meistgesprochenen Sprache, Wechsel im Anruf gilt für den ganzen Anruf', async () => {
  const helper = fakeHelper({ heard: { me: 'de-DE', others: 'en-US' } })
  const { notes, cleanup } = store(helper, { language: () => 'auto' })
  const id = await recorded(notes)
  const n = notes.get(id)!
  assert.equal(n.language, 'auto')
  // „Hallo Tim“ (Gegenseite, Englisch) und „Hallo Kim“ (ich, Deutsch) gleich lang: die erste mit dem meisten Text
  assert.equal(n.locale, 'de-DE')
  assert.ok(helper.calls.includes('transcribe:p0-me.wav:de-DE+en-US'))
  // Im Anruf umgestellt: nach dem Auflegen nur noch in dieser Sprache
  helper.calls.length = 0
  const live = notes.start({ ...meta, start: T0 + 3_600_000 })
  assert.equal(notes.languageOf(live), 'auto')
  notes.setLanguage(live, 'en-US')
  assert.equal(notes.languageOf(live), 'en-US')
  for (let i = 1; i <= 4; i++) notes.audio(live, chunk(3000), chunk(3000), T0 + 3_600_000 + i * 250)
  await notes.finish(live, T0 + 3_700_000)
  await settled(notes, live)
  assert.deepEqual(helper.calls.slice(0, 2), ['transcribe:p0-me.wav:en-US', 'transcribe:p0-others.wav:en-US'])
  // Nach dem Anruf ändert setLanguage nichts mehr, dafür gibt es „Neu mitschreiben“
  notes.setLanguage(live, 'de-DE')
  assert.equal(notes.languageOf(live), 'en-US')
  cleanup()
})

test('Ältere Mitschriften: fertige ohne Ton, gescheiterte mit Ton und ihrer Sprache', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-'))
  const old = { id: 'old', accountId: 'a1', kind: 'call', title: 'Kim', start: T0, end: T0 + 60_000, participants: [], status: 'done', transcript: [], lines: 0, locale: 'de-DE', parts: [], marks: [], me: 'Tim', others: 'Kim', updatedAt: 0 }
  mkdirSync(join(dir, 'old'))
  writeFileSync(join(dir, 'old', 'note.json'), JSON.stringify(old))
  mkdirSync(join(dir, 'bad'))
  writeFileSync(join(dir, 'bad', 'note.json'), JSON.stringify({ ...old, id: 'bad', status: 'failed', locale: 'en-US', start: T0 + 1 }))
  const notes = new CallNotes({ dir, helper: fakeHelper(), ...LANG, keepAudioDays: () => 30, changed: () => {}, log: quiet })
  const [bad, done] = notes.list()
  assert.deepEqual([done.id, done.audio, done.language], ['old', false, 'de-DE'])
  // Gescheiterte haben die gleiche Frist wie fertige
  assert.deepEqual([bad.id, bad.audio, bad.language, bad.audioUntil], ['bad', true, 'en-US', T0 + 60_000 + 30 * 86_400_000])
  rmSync(dir, { recursive: true, force: true })
})

test('Ältere Mitschriften: beendet zwischen „fertig“ und dem Löschen, der Ton-Rest bekommt die Frist', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-'))
  const rest = { id: 'rest', accountId: 'a1', kind: 'call', title: 'Kim', start: T0, end: T0 + 60_000, participants: [], status: 'done', transcript: [], lines: 0, locale: 'de-DE', parts: [{ start: T0, samples: 16000, peak: { me: 3000, others: 3000 } }], marks: [], me: 'Tim', others: 'Kim', updatedAt: 0 }
  mkdirSync(join(dir, 'rest'))
  writeFileSync(join(dir, 'rest', 'note.json'), JSON.stringify(rest))
  writeFileSync(join(dir, 'rest', 'p0-me.wav'), Buffer.alloc(44))
  let now = T0 + 120_000
  const notes = new CallNotes({ dir, helper: fakeHelper(), ...LANG, keepAudioDays: () => 7, now: () => now, compress: fakeCompress, changed: () => {}, log: quiet })
  assert.equal(notes.list()[0].audio, true)
  notes.recover()
  await drained()
  assert.deepEqual(readdirSync(join(dir, 'rest')).sort(), ['note.json', 'p0-me.m4a'])
  now = T0 + 8 * 86_400_000
  notes.expire()
  assert.deepEqual(readdirSync(join(dir, 'rest')), ['note.json'])
  rmSync(dir, { recursive: true, force: true })
})

test('Ton aufheben: lässt sich eine Mitschrift beim Ablauf nicht sichern, laufen die anderen trotzdem ab', { skip: process.getuid?.() === 0 }, async () => {
  let now = T0 + 120_000
  const warnings: unknown[][] = []
  const { dir, notes, cleanup } = store(fakeHelper(), { keepAudioDays: () => 7, now: () => now, log: { ...quiet, warn: (...a: unknown[]) => warnings.push(a) } })
  const first = await recorded(notes)
  const second = await recorded(notes, T0 + 60_000)
  await drained()
  // note.json der ersten lässt sich nicht mehr schreiben
  mkdirSync(join(dir, first, 'note.json.tmp'))
  writeFileSync(join(dir, first, 'note.json.tmp', 'x'), '')
  now = T0 + 9 * 86_400_000
  assert.doesNotThrow(() => notes.expire())
  assert.deepEqual(readdirSync(join(dir, second)), ['note.json'])
  assert.deepEqual(readdirSync(join(dir, first)).sort(), ['note.json', 'note.json.tmp'])
  assert.equal(warnings.at(-1)![0], '[notes] Mitschrift nicht gesichert')
  cleanup()
})

test('Ton aufheben: nicht abgeschlossene Aufnahme bleibt WAV, nach der Frist ist sie weg', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-'))
  const bad = { id: 'bad', accountId: 'a1', kind: 'call', title: 'Kim', start: T0, participants: [], status: 'failed', error: 'recover-failed', transcript: [], lines: 0, locale: 'de-DE', parts: [{ start: T0, samples: 16000, peak: { me: 3000, others: 3000 } }], marks: [], me: 'Tim', others: 'Kim', updatedAt: 0 }
  mkdirSync(join(dir, 'bad'))
  writeFileSync(join(dir, 'bad', 'note.json'), JSON.stringify(bad))
  writeFileSync(join(dir, 'bad', 'p0-me.wav'), Buffer.alloc(10))
  let now = T0 + 3_600_000
  let compressed = 0
  const notes = new CallNotes({ dir, helper: fakeHelper(), ...LANG, keepAudioDays: () => 7, now: () => now, compress: async (w) => (compressed++, fakeCompress(w)), changed: () => {}, log: quiet })
  notes.recover(false)
  await drained()
  assert.equal(compressed, 0)
  assert.deepEqual(readdirSync(join(dir, 'bad')).sort(), ['note.json', 'p0-me.wav'])
  assert.equal(notes.list()[0].audioUntil, T0 + 7 * 86_400_000)
  now = T0 + 8 * 86_400_000
  notes.expire()
  assert.deepEqual(readdirSync(join(dir, 'bad')), ['note.json'])
  assert.deepEqual([notes.list()[0].error, notes.list()[0].audio], ['audio-gone', false])
  rmSync(dir, { recursive: true, force: true })
})

test('afconvert: erst fertig, dann umbenannt; scheitert es, bleibt keine halbe Datei', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'afconvert-'))
  const wav = join(dir, 'p0-me.wav')
  writeFileSync(wav, 'RIFF')
  const fake = (name: string, body: string) => {
    const bin = join(dir, name)
    writeFileSync(bin, `#!${process.execPath}\nconst a = process.argv.slice(2)\n${body}\n`)
    chmodSync(bin, 0o755)
    return bin
  }
  const ok = fake('ok.mjs', "import { writeFileSync } from 'node:fs'; writeFileSync(a.at(-1), 'aac ' + a.slice(0, -2).join(' '))")
  assert.equal(await compressAudio(wav, ok), join(dir, 'p0-me.m4a'))
  assert.equal(readFileSync(join(dir, 'p0-me.m4a'), 'utf8'), 'aac -f m4af -d aac -b 24000')
  const bad = fake('bad.mjs', "import { writeFileSync } from 'node:fs'; writeFileSync(a.at(-1), 'halb'); process.exit(1)")
  const wav2 = join(dir, 'p1-me.wav')
  writeFileSync(wav2, 'RIFF')
  await assert.rejects(compressAudio(wav2, bad))
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith('p1')), ['p1-me.wav'])
  rmSync(dir, { recursive: true, force: true })
})

// ---------- Hilfsprozess ----------

const MAC = { platform: 'darwin', arch: 'arm64', release: '25.0.0' }

function fakeBinary(dir: string, mode: 'ok' | 'hang' | 'serial'): string {
  const bin = join(dir, `${mode}.mjs`)
  writeFileSync(
    bin,
    `#!${process.execPath}
import { createInterface } from 'node:readline'
console.log(JSON.stringify({ ready: true }))
const queue = []
let busy = false
// Wie der Swift-Helfer: eine Zeile nach der anderen; im Modus serial dauert Mitschreiben 400 ms
const next = () => {
  if (busy || !queue.length) return
  busy = true
  const r = queue.shift()
  setTimeout(() => { answer(r); busy = false; next() }, ${JSON.stringify(mode)} === 'serial' && r.op === 'transcribe' ? 400 : 0)
}
createInterface({ input: process.stdin }).on('line', (l) => {
  if (${JSON.stringify(mode)} === 'hang') return
  queue.push(JSON.parse(l))
  next()
})
function answer(r) {
  if (r.op === 'status') console.log(JSON.stringify({ id: r.id, speech: 'download', model: 'ready', languages: ['de-DE', 'en-US', 7] }))
  if (r.op === 'transcribe') {
    if (r.file.endsWith('bad.wav')) return console.log(JSON.stringify({ id: r.id, error: 'locale-unsupported', message: 'no model' }))
    console.log(JSON.stringify({ id: r.id, progress: 'download' }))
    // Deutsch versteht das deutsche Modell sicherer; dazu eine Sprache, die nicht angefragt war
    const results = r.locales.map((l) => ({ locale: l, segments: [{ start: 0.5, end: 1, text: l + ' ' + r.file, conf: l === 'de-DE' ? 0.9 : 0.4, words: 8 }, { start: 'x', text: 'kaputt' }] }))
    results.push({ locale: 'xx', segments: [{ start: 0.5, end: 1, text: 'fremd', conf: 1, words: 99 }] })
    console.log(JSON.stringify({ id: r.id, results }))
  }
  if (r.op === 'summarize') console.log(JSON.stringify({ id: r.id, summary: { overview: r.text.length + ' Zeichen', points: ['a', '', 3], decisions: [], tasks: null } }))
}
`
  )
  chmodSync(bin, 0o755)
  return bin
}

test('Hilfsprozess: Anfragen mit ID, Fortschritt, Fehlercodes und bereinigte Antworten', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-helper-'))
  const h = new NotesHelper(fakeBinary(dir, 'ok'), { log: quiet, ...MAC, idleMs: 50 })
  assert.equal(h.present, true)
  assert.deepEqual(await h.status('de-DE'), { speech: 'download', model: 'ready', languages: ['de-DE', 'en-US'] })
  const steps: string[] = []
  const [one, sum] = await Promise.all([h.transcribe('/x/me.wav', ['en-US'], 2000, (s) => steps.push(s)), h.summarize('Tim: Hallo', 'de-DE', 2000)])
  assert.deepEqual(one, { segments: [{ start: 0.5, end: 1, text: 'en-US /x/me.wav', conf: 0.4, words: 8 }], found: [{ locale: 'en-US', text: 15 }] })
  assert.deepEqual(steps, ['download'])
  assert.deepEqual(sum, { overview: '10 Zeichen', points: ['a'], decisions: [], tasks: [] })
  // Zwei Sprachen: die sicherere gewinnt, Ergebnisse für nicht angefragte Sprachen zählen nicht
  const auto = await h.transcribe('/x/others.m4a', ['en-US', 'de-DE'], 2000)
  assert.deepEqual(auto.segments.map((x) => x.text), ['de-DE /x/others.m4a'])
  assert.deepEqual(auto.found, [{ locale: 'de-DE', text: 19 }])
  await assert.rejects(h.transcribe('/x/bad.wav', ['xx'], 2000), (e: NoteError) => e.code === 'locale-unsupported')
  // Nach der Leerlaufzeit beendet, die nächste Anfrage startet ihn neu
  await new Promise((r) => setTimeout(r, 150))
  assert.equal((await h.status('en-US')).speech, 'download')
  h.stop()
  rmSync(dir, { recursive: true, force: true })
})

test('Hilfsprozess: hängt er, gibt es timeout und einen neuen Start', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-helper-'))
  const h = new NotesHelper(fakeBinary(dir, 'hang'), { log: quiet, ...MAC })
  await assert.rejects(h.transcribe('/x/me.wav', ['de-DE'], 100), (e: NoteError) => e.code === 'timeout')
  await assert.rejects(h.summarize('x', 'de-DE', 100), (e: NoteError) => e.code === 'timeout')
  // Beim Beenden der App startet eine wartende Anfrage keinen neuen Helfer
  const queued = h.status('de-DE')
  h.close()
  await assert.rejects(queued, (e: NoteError) => e.code === 'failed')
  await assert.rejects(h.summarize('x', 'de-DE', 100), /closed/)
  rmSync(dir, { recursive: true, force: true })
})

test('Hilfsprozess: eine Anfrage nach der anderen, die Zeit läuft erst, wenn sie dran ist', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-helper-'))
  const h = new NotesHelper(fakeBinary(dir, 'serial'), { log: quiet, ...MAC })
  // Mitschreiben dauert 400 ms, die Zusammenfassung dahinter hat nur 300 ms
  const [one, sum] = await Promise.all([h.transcribe('/x/me.wav', ['de-DE'], 2000), h.summarize('Tim: Hallo', 'de-DE', 300)])
  assert.equal(one.segments.length, 1)
  assert.equal(sum.overview, '10 Zeichen')
  h.stop()
  rmSync(dir, { recursive: true, force: true })
})

test('Hilfsprozess: außerhalb von macOS, auf Intel, vor macOS 26 oder ohne Datei nicht vorhanden', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-helper-'))
  assert.equal(new NotesHelper(fakeBinary(dir, 'ok'), { log: quiet, ...MAC }).present, true)
  assert.equal(new NotesHelper(fakeBinary(dir, 'ok'), { log: quiet, ...MAC, arch: 'x64' }).present, false)
  assert.equal(new NotesHelper(fakeBinary(dir, 'ok'), { log: quiet, ...MAC, release: '24.6.0' }).present, false)
  const linux = new NotesHelper(fakeBinary(dir, 'ok'), { log: quiet, platform: 'linux' })
  assert.equal(linux.present, false)
  await assert.rejects(linux.status('de-DE'), (e: NoteError) => e.code === 'unsupported')
  assert.equal(new NotesHelper(join(dir, 'fehlt'), { log: quiet, ...MAC }).present, false)
  rmSync(dir, { recursive: true, force: true })
})

// ---------- MCP ----------

test('MCP get_call_notes: Liste mit Zusammenfassung, Transkript per note_id, aus ohne Experiment', async () => {
  const info: CallNoteInfo = note('n1', { title: 'Weekly', kind: 'meeting', start: T0, end: T0 + 30 * 60_000, participants: ['Anna'], summary: { overview: 'Plan', points: [], decisions: ['Ja'], tasks: ['Anna: Angebot'] } })
  const store = {
    list: () => [info, note('n0', { start: T0 - 86_400_000, status: 'failed', error: 'model-unavailable', lines: 0 })],
    get: (id: string) => (id === 'n1' ? { ...info, locale: 'de-DE', transcript: [{ id: '1', speaker: 'Anna', at: T0 + 60_000, text: 'Hallo' }] } : null)
  }
  let on = true
  const account = { id: 'a1', info: () => ({ id: 'a1', upn: 'tim@firma.de', label: 'Firma', status: 'ready' }), chats: () => [] } as never
  const tools = createTools({ accounts: () => [account], saveFile: async (n) => n, callNotes: () => (on ? store : null) })
  const tool = tools.find((t) => t.name === 'get_call_notes')!
  const list = (await tool.run({})) as { notes: any[] }
  assert.deepEqual(
    list.notes.map((n) => [n.note_id, n.kind, n.duration_min, n.status, n.error, n.account]),
    [
      ['n1', 'meeting', 30, 'done', undefined, 'tim@firma.de'],
      ['n0', 'call', undefined, 'failed', 'model-unavailable', 'tim@firma.de']
    ]
  )
  assert.deepEqual(list.notes[0].summary.tasks, ['Anna: Angebot'])
  const since = (await tool.run({ since: '2026-12-10' })) as { notes: any[] }
  assert.deepEqual(since.notes.map((n) => n.note_id), ['n1'])
  const one = (await tool.run({ note_id: 'n1' })) as { transcript: string; locale: string }
  assert.match(one.transcript, /^\d\d:\d\d Anna: Hallo$/)
  await assert.rejects(tool.run({ note_id: 'zz' }), /Keine Mitschrift/)
  on = false
  await assert.rejects(tool.run({}), /Mitschriften sind aus/)
})
