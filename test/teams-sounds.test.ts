import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { isTeamsSound, teamsSoundUrls } from '../src/shared/teams-sounds.ts'
import { TeamsSounds } from '../src/main/teams-sounds.ts'
import { playTeamsSound } from '../src/renderer/src/lib/teams-sound.ts'

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 1, 2, 3])

function audio(bytes = MP3, type = 'audio/mpeg', status = 200): Response {
  return new Response(bytes, { status, headers: { 'content-type': type } })
}

async function withDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'plenum-sounds-'))
  try {
    await fn(join(dir, 'sounds'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('Teams-Töne kommen vom Teams-CDN wie in der Web-App', () => {
  assert.deepEqual(teamsSoundUrls('ring'), [
    'https://statics.teams.cdn.office.net/evergreen-assets/audio/ring.mp3',
    'https://teams.public.onecdn.static.microsoft/evergreen-assets/audio/ring.mp3'
  ])
  assert.equal(teamsSoundUrls('ringback')[0], 'https://statics.teams.cdn.office.net/evergreen-assets/audio/Teams_Call_Ringing.mp3')
  assert.equal(isTeamsSound('ring'), true)
  assert.equal(isTeamsSound('toString'), false)
  assert.equal(isTeamsSound('../ring'), false)
})

test('lädt einen Ton einmal und nimmt danach die Datei im Datenordner', async () => {
  await withDir(async (dir) => {
    const urls: string[] = []
    const logs: string[] = []
    const first = new TeamsSounds({ dir, fetch: async (u) => (urls.push(u), audio()), log: (l) => logs.push(l) })
    assert.deepEqual(await first.get('ringback'), MP3)
    assert.deepEqual(new Uint8Array(await readFile(join(dir, 'Teams_Call_Ringing.mp3'))), MP3)
    assert.deepEqual(logs, ['Teams-Ton ringback: geladen (0 KB)'])

    const offline = new TeamsSounds({ dir, fetch: async () => Promise.reject(new Error('offline')), log: (l) => logs.push(l) })
    assert.deepEqual(await offline.get('ringback'), MP3)
    assert.equal(urls.length, 1)
  })
})

test('versucht die zweite Adresse und nimmt nur Audio', async () => {
  await withDir(async (dir) => {
    const urls: string[] = []
    const answers = [audio(MP3, 'text/html'), audio()]
    const sounds = new TeamsSounds({ dir, fetch: async (u) => (urls.push(u), answers.shift()!), log: () => undefined })
    assert.deepEqual(await sounds.get('ring'), MP3)
    assert.deepEqual(urls, teamsSoundUrls('ring'))
  })
})

test('ohne Datei null und eine Logzeile, beim nächsten Mal ein neuer Versuch', async () => {
  await withDir(async (dir) => {
    const logs: string[] = []
    let calls = 0
    const sounds = new TeamsSounds({ dir, fetch: async () => (calls++, audio(MP3, 'audio/mpeg', 404)), log: (l) => logs.push(l) })
    assert.equal(await sounds.get('ring'), null)
    assert.deepEqual(logs, ['Teams-Ton ring: nicht ladbar (HTTP 404), Ersatzton'])
    assert.equal(await sounds.get('ring'), null)
    assert.equal(calls, 4)
  })
})

test('gleichzeitige Anfragen teilen sich einen Download, Unbekanntes lädt nichts', async () => {
  await withDir(async (dir) => {
    let calls = 0
    const sounds = new TeamsSounds({ dir, fetch: async () => (calls++, audio()), log: () => undefined })
    const [a, b] = await Promise.all([sounds.get('ring'), sounds.get('ring')])
    assert.deepEqual(a, MP3)
    assert.deepEqual(b, MP3)
    assert.equal(await sounds.get('Teams_Call_Ended'), null)
    assert.equal(calls, 1)
  })
})

// ---------- Abspielen ----------

class FakeNode {
  connected: unknown[] = []
  connect(n: unknown): unknown {
    this.connected.push(n)
    return n
  }
}

class FakeContext {
  destination = new FakeNode()
  currentTime = 0
  closed = false
  sink?: string
  sources: { buffer: unknown; loop: boolean; started: boolean; stopped: boolean }[] = []
  gains: { gain: { value: number; target?: number } }[] = []
  decoded: number[] = []
  createGain() {
    const g = Object.assign(new FakeNode(), {
      gain: {
        value: 1,
        target: undefined as number | undefined,
        setTargetAtTime(v: number) {
          this.target = v
        }
      }
    })
    this.gains.push(g)
    return g
  }
  createBufferSource() {
    const s = Object.assign(new FakeNode(), {
      buffer: null as unknown,
      loop: false,
      started: false,
      stopped: false,
      start() {
        s.started = true
      },
      stop() {
        s.stopped = true
      }
    })
    this.sources.push(s)
    return s
  }
  async decodeAudioData(buf: ArrayBuffer) {
    this.decoded.push(buf.byteLength)
    return { duration: 7.6 }
  }
  async setSinkId(id: string) {
    this.sink = id
  }
  async close() {
    this.closed = true
  }
}

function deps(ctx: FakeContext, bytes: Uint8Array | null | Promise<Uint8Array | null>) {
  return { context: () => ctx as unknown as AudioContext, bytes: async () => bytes }
}

test('spielt die Teams-Datei in Schleife auf dem gewählten Lautsprecher', async () => {
  const ctx = new FakeContext()
  let fallbacks = 0
  const loop = playTeamsSound('ringback', { gain: 0.5, sink: 'spk', fallback: () => (fallbacks++, () => undefined) }, deps(ctx, MP3))
  assert.equal(await loop.source, 'teams')
  assert.equal(ctx.sink, 'spk')
  assert.deepEqual(ctx.decoded, [MP3.byteLength])
  assert.equal(ctx.sources.length, 1)
  assert.equal(ctx.sources[0].loop, true)
  assert.equal(ctx.sources[0].started, true)
  assert.equal(ctx.gains[0].gain.value, 0.5)
  assert.equal(fallbacks, 0)
  loop.setGain(0)
  assert.equal(ctx.gains[0].gain.target, 0)
  loop.stop()
  assert.equal(ctx.sources[0].stopped, true)
  assert.equal(ctx.closed, true)
})

test('ohne Datei spielt der Ersatzton und endet mit stop', async () => {
  const ctx = new FakeContext()
  let stopped = false
  const loop = playTeamsSound('ring', { gain: 1, fallback: () => () => (stopped = true) }, deps(ctx, null))
  assert.equal(await loop.source, 'fallback')
  assert.equal(ctx.sources.length, 0)
  loop.stop()
  assert.equal(stopped, true)
  assert.equal(ctx.closed, true)
})

test('beendet vor dem Laden: es startet nichts mehr', async () => {
  const ctx = new FakeContext()
  let release!: (b: Uint8Array) => void
  let fallbacks = 0
  const loop = playTeamsSound('ring', { gain: 1, fallback: () => (fallbacks++, () => undefined) }, deps(ctx, new Promise((r) => (release = r))))
  loop.stop()
  release(MP3)
  await loop.source
  assert.equal(ctx.sources.length, 0)
  assert.equal(fallbacks, 0)
  assert.equal(ctx.closed, true)
})
