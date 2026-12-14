import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CallNotes, type NoteMeta } from '../src/main/call-notes.ts'
import { LiveNotes, type LiveHandlers, type LiveResult, type LiveSession } from '../src/main/call-notes-live.ts'
import { mergeNotesTranscript } from '../src/shared/transcript.ts'
import type { NoteSegment } from '../src/shared/call-notes.ts'
import type { CallNotesLive, TranscriptEntry } from '../src/shared/types.ts'

const T0 = Date.parse('2026-12-10T09:00:00Z')
const quiet = { info: () => {}, warn: () => {} }
// Eine Viertelsekunde Ton (4000 Samples bei 16 kHz)
const chunk = (value: number) => new Uint8Array(new Int16Array(4000).fill(value).buffer)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await wait(10)
  }
  throw new Error(`Zeitüberschreitung: ${what}`)
}

// ---------- Zeilen zusammenführen ----------

test('Live-Zeilen: nach Beginn sortiert, ersetzt per ID, leerer Text fällt weg', () => {
  let list: TranscriptEntry[] = []
  list = mergeNotesTranscript(list, [{ id: 'a', speaker: 'Tim', at: 2000, text: 'Hallo', volatile: true }])
  list = mergeNotesTranscript(list, [{ id: 'b', speaker: 'Kim', at: 1000, text: 'Guten Morgen' }])
  assert.deepEqual(list.map((e) => e.id), ['b', 'a'])
  list = mergeNotesTranscript(list, [{ id: 'a', speaker: 'Tim', at: 2000, text: 'Hallo Kim' }])
  assert.deepEqual(list[1], { id: 'a', speaker: 'Tim', at: 2000, text: 'Hallo Kim' })
  list = mergeNotesTranscript(list, [{ id: 'b', text: '' }])
  assert.deepEqual(list.map((e) => e.id), ['a'])
})

// ---------- Live-Prozess ----------

// Wie native/call-notes --live: start, Ton, stop. Jedes Stück Ton ergibt ein vorläufiges Ergebnis der
// Gegenseite mit der bisherigen Dauer, stop das endgültige.
function fakeLive(dir: string, mode: 'ok' | 'download' | 'unsupported' | 'crash' | 'hang-stop'): string {
  const bin = join(dir, `live-${mode}.mjs`)
  writeFileSync(
    bin,
    `#!${process.execPath}
import { createInterface } from 'node:readline'
const mode = ${JSON.stringify(mode)}
if (!process.argv.includes('--live')) process.exit(3)
console.log(JSON.stringify({ ready: true }))
let seconds = 0
let running = false
const out = (o) => console.log(JSON.stringify(o))
createInterface({ input: process.stdin }).on('line', (l) => {
  const r = JSON.parse(l)
  if (r.op === 'start') {
    if (mode === 'unsupported') return out({ id: r.id, error: 'locale-unsupported', message: 'no model' })
    if (mode === 'download') out({ id: r.id, progress: 'download' })
    running = true
    out({ id: r.id, live: true })
  }
  if (r.op === 'audio' && running) {
    const me = Buffer.from(r.me, 'base64')
    const others = Buffer.from(r.others, 'base64')
    if (me.length !== others.length) process.exit(4)
    seconds += me.length / 2 / 16000
    if (mode === 'crash' && seconds > 0.4) process.exit(1)
    out({ track: 'others', final: false, segments: [{ start: 0, end: seconds, text: 'Hallo ' + seconds }] })
  }
  if (r.op === 'stop') {
    if (mode === 'hang-stop') return
    out({ track: 'others', final: true, segments: [{ start: 0, end: 0.2, text: 'Hallo.' }, { start: 0.3, end: seconds, text: 'Wie geht es?' }] })
    out({ id: r.id, live: false })
  }
})
`
  )
  chmodSync(bin, 0o755)
  return bin
}

function handlers() {
  const results: LiveResult[] = []
  const states: CallNotesLive[] = []
  const h: LiveHandlers = { result: (r) => results.push(r), status: (s) => states.push(s) }
  return { h, results, states }
}

test('Live-Prozess: startet mit --live, Zeiten ab dem ersten Ton, stop wartet auf das endgültige Ergebnis', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-live-'))
  const { h, results, states } = handlers()
  const live = new LiveNotes(fakeLive(dir, 'ok'), 'de-DE', h, { log: quiet })
  // Vor „live“ verworfen
  live.audio(chunk(1), chunk(2), T0)
  await until(() => states.at(-1)?.state === 'running', 'running')
  live.audio(chunk(1), chunk(2), T0 + 1250)
  live.audio(chunk(1), chunk(2), T0 + 1500)
  await until(() => results.length === 2, 'zwei vorläufige')
  // Erster Ton ab T0 + 1000 (Ende des Stücks minus seine Länge)
  assert.deepEqual(results[1], { track: 'others', final: false, segments: [{ from: T0 + 1000, to: T0 + 1500, text: 'Hallo 0.5' }] })
  await live.stop()
  assert.deepEqual(results.at(-1), {
    track: 'others',
    final: true,
    segments: [
      { from: T0 + 1000, to: T0 + 1200, text: 'Hallo.' },
      { from: T0 + 1300, to: T0 + 1500, text: 'Wie geht es?' }
    ]
  })
  assert.deepEqual(
    states.map((s) => s.state),
    ['starting', 'running', 'stopped']
  )
  // Nach dem Ende geht nichts mehr an den Prozess
  live.audio(chunk(1), chunk(2), T0 + 2000)
  await live.stop()
  rmSync(dir, { recursive: true, force: true })
})

test('Live-Prozess: Sprachmodell lädt erst, nicht unterstützte Sprache scheitert mit Code', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-live-'))
  const a = handlers()
  const loading = new LiveNotes(fakeLive(dir, 'download'), 'de-DE', a.h, { log: quiet })
  await until(() => a.states.at(-1)?.state === 'running', 'running')
  assert.deepEqual(
    a.states.map((s) => s.state),
    ['starting', 'download', 'running']
  )
  await loading.stop()
  const b = handlers()
  new LiveNotes(fakeLive(dir, 'unsupported'), 'xx-XX', b.h, { log: quiet })
  await until(() => b.states.at(-1)?.state === 'failed', 'failed')
  assert.deepEqual(b.states.at(-1), { state: 'failed', error: 'locale-unsupported' })
  rmSync(dir, { recursive: true, force: true })
})

test('Live-Prozess: Absturz im Anruf meldet failed, stop danach kehrt sofort zurück', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-live-'))
  const { h, states } = handlers()
  const live = new LiveNotes(fakeLive(dir, 'crash'), 'de-DE', h, { log: quiet })
  await until(() => states.at(-1)?.state === 'running', 'running')
  live.audio(chunk(1), chunk(2), T0 + 250)
  live.audio(chunk(1), chunk(2), T0 + 500)
  await until(() => states.at(-1)?.state === 'failed', 'failed')
  assert.deepEqual(states.at(-1), { state: 'failed', error: 'failed' })
  await live.stop()
  rmSync(dir, { recursive: true, force: true })
})

test('Live-Prozess: hängt er beim Beenden, endet er nach der Frist ohne Fehler', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-live-'))
  const { h, states } = handlers()
  const live = new LiveNotes(fakeLive(dir, 'hang-stop'), 'de-DE', h, { log: quiet, stopTimeout: 100 })
  await until(() => states.at(-1)?.state === 'running', 'running')
  await live.stop()
  assert.equal(states.at(-1)?.state, 'stopped')
  rmSync(dir, { recursive: true, force: true })
})

// ---------- Mitschrift mit Live-Text ----------

class FakeSession implements LiveSession {
  audioAt: number[] = []
  stopped = false
  readonly locale: string
  readonly h: LiveHandlers
  constructor(locale: string, h: LiveHandlers) {
    this.locale = locale
    this.h = h
    h.status({ state: 'starting' })
  }
  audio(_me: Uint8Array, _others: Uint8Array, at: number): void {
    this.audioAt.push(at)
  }
  async stop(): Promise<void> {
    this.stopped = true
    this.h.status({ state: 'stopped' })
  }
}

const helper = {
  present: true,
  async transcribe(): Promise<NoteSegment[]> {
    return []
  },
  async summarize() {
    return { overview: '', points: [], decisions: [], tasks: [] }
  }
}

function liveStore() {
  const dir = mkdtempSync(join(tmpdir(), 'notes-'))
  const sessions: FakeSession[] = []
  const changed: { id: string; entries: TranscriptEntry[] }[] = []
  const states: { id: string; state: CallNotesLive }[] = []
  const notes = new CallNotes({
    dir,
    helper,
    locale: () => 'de-DE',
    changed: () => {},
    log: quiet,
    live: (locale, h) => {
      const s = new FakeSession(locale, h)
      sessions.push(s)
      return s
    },
    liveChanged: (id, entries) => changed.push({ id, entries }),
    liveStatus: (id, state) => states.push({ id, state })
  })
  return { dir, notes, sessions, changed, states, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

const groupMeta: NoteMeta = { accountId: 'a1', kind: 'meeting', title: 'Planung', start: T0, me: 'Tim', others: 'Andere' }
const seg = (from: number, to: number, text: string) => ({ from: T0 + from, to: T0 + to, text })

test('Mitschrift mit Live-Text: Ton geht an die Sitzung, vorläufige Zeile wird zum ersten Satz, Sprecher aus den Marken', async () => {
  const { notes, sessions, changed, states, cleanup } = liveStore()
  const id = notes.start(groupMeta)
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].locale, 'de-DE')
  assert.deepEqual(states, [{ id, state: { state: 'starting' } }])
  notes.speaker(id, 'Anna', T0)
  notes.speaker(id, 'Bernd', T0 + 3000)
  notes.audio(id, chunk(1), chunk(2), T0 + 250)
  assert.deepEqual(sessions[0].audioAt, [T0 + 250])

  const h = sessions[0].h
  h.result({ track: 'others', final: false, segments: [seg(500, 1500, 'Guten')] })
  h.result({ track: 'others', final: false, segments: [seg(500, 2000, 'Guten Morgen')] })
  h.result({ track: 'me', final: false, segments: [seg(2500, 2800, 'Hallo')] })
  h.result({ track: 'others', final: true, segments: [seg(500, 1200, 'Guten Morgen.'), seg(3200, 4000, 'Fangen wir an.')] })
  h.result({ track: 'me', final: true, segments: [] })
  const lines = changed.map((c) => c.entries)
  assert.deepEqual(lines[0], [{ id: 'live-1', speaker: 'Anna', at: T0 + 500, text: 'Guten', volatile: true }])
  assert.equal(lines[1][0].id, 'live-1')
  assert.equal(lines[1][0].text, 'Guten Morgen')
  assert.deepEqual(lines[2], [{ id: 'live-2', speaker: 'Tim', at: T0 + 2500, text: 'Hallo', volatile: true }])
  // Endgültig: erster Satz ersetzt die vorläufige Zeile, der zweite bekommt eine neue, mit eigenem Sprecher
  assert.deepEqual(lines[3], [
    { id: 'live-1', speaker: 'Anna', at: T0 + 500, text: 'Guten Morgen.' },
    { id: 'live-3', speaker: 'Bernd', at: T0 + 3200, text: 'Fangen wir an.' }
  ])
  // Endgültig ohne Text: Die vorläufige Zeile verschwindet
  assert.deepEqual(lines[4], [{ id: 'live-2', text: '' }])
  assert.ok(changed.every((c) => c.id === id))

  let list: TranscriptEntry[] = []
  for (const c of lines) list = mergeNotesTranscript(list, c)
  assert.deepEqual(list.map((e) => `${e.speaker}: ${e.text}`), ['Anna: Guten Morgen.', 'Bernd: Fangen wir an.'])

  await notes.finish(id, T0 + 5000)
  assert.equal(sessions[0].stopped, true)
  assert.deepEqual(states.at(-1), { id, state: { state: 'stopped' } })
  cleanup()
})

test('Mitschrift mit Live-Text: Pause beendet die Sitzung, der vorläufige Text bleibt, Fortsetzen startet eine neue', async () => {
  const { notes, sessions, changed, states, cleanup } = liveStore()
  const id = notes.start({ ...groupMeta, kind: 'call', title: 'Kim', others: 'Kim' })
  sessions[0].h.result({ track: 'me', final: false, segments: [seg(0, 800, 'Also dann')] })
  notes.pause(id)
  assert.equal(sessions[0].stopped, true)
  // Ohne endgültiges Ergebnis: Die Zeile bleibt, nicht mehr vorläufig
  assert.deepEqual(changed.at(-1)?.entries, [{ id: 'live-1', speaker: 'Tim', at: T0, text: 'Also dann' }])
  assert.equal(states.at(-1)?.state.state, 'stopped')
  // Neues Stück, neue Sitzung, Nummern laufen weiter. Gegenseite ohne Marken: Name aus den Metadaten.
  notes.resume(id)
  assert.equal(sessions.length, 2)
  assert.equal(states.at(-1)?.state.state, 'starting')
  sessions[1].h.result({ track: 'others', final: true, segments: [seg(60_000, 61_000, 'Bis dann.')] })
  assert.deepEqual(changed.at(-1)?.entries, [{ id: 'live-2', speaker: 'Kim', at: T0 + 60_000, text: 'Bis dann.' }])
  // Ein spätes Ende der alten Sitzung meldet keinen Zustand mehr
  const before = states.length
  sessions[0].h.status({ state: 'stopped' })
  assert.equal(states.length, before)
  await notes.finish(id, T0 + 62_000)
  assert.equal(sessions[1].stopped, true)
  cleanup()
})

test('Mitschrift ohne Live-Prozess (kein Hilfsprogramm): Aufnahme wie bisher', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-'))
  const notes = new CallNotes({ dir, helper, locale: () => 'de-DE', changed: () => {}, log: quiet })
  const id = notes.start(groupMeta)
  notes.audio(id, chunk(1), chunk(2), T0 + 250)
  notes.pause(id)
  notes.resume(id)
  await notes.finish(id, T0 + 1000)
  rmSync(dir, { recursive: true, force: true })
})

test('Mitschrift mit Live-Text: scheitert der Start der Sitzung, läuft die Aufnahme weiter', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-'))
  const states: CallNotesLive[] = []
  const notes = new CallNotes({
    dir,
    helper,
    locale: () => 'de-DE',
    changed: () => {},
    log: quiet,
    live: () => {
      throw new Error('spawn EACCES')
    },
    liveStatus: (_id, s) => states.push(s)
  })
  const id = notes.start(groupMeta)
  assert.deepEqual(states, [{ state: 'failed', error: 'failed' }])
  for (let i = 1; i <= 5; i++) notes.audio(id, chunk(3000), chunk(2000), T0 + i * 250)
  await notes.finish(id, T0 + 2000)
  assert.equal(notes.list()[0].status !== 'recording', true)
  rmSync(dir, { recursive: true, force: true })
})
