// Grenze zur iPhone-App: Was die App selbst ausführt (Konto, Anmeldung, Tokens, PhoneApi), darf weder Electron
// noch Node brauchen. React Native (Hermes) hat kein Buffer, kein process und keine node:-Module.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { TokenStore } from '../src/main/engine/tokens.ts'
import { TeamsAccountCore } from '../src/main/teams-account.ts'
import type { AccountEngine, RequestOptions } from '../src/main/engine/api-engine.ts'
import type { Family } from '../src/main/engine/tokens.ts'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const ENTRIES = [
  'src/main/teams-account.ts',
  'src/main/phone/api.ts',
  'src/main/own-tokens.ts',
  'src/main/engine/silent-auth.ts',
  'src/main/engine/teams-auth.ts',
  'src/main/engine/tokens.ts',
  'src/main/engine/api-engine.ts',
  'src/shared/base64.ts',
  'src/shared/sha256.ts'
]
const BUILTIN = new Set(builtinModules)

// import … from '…', export … from '…' und import '…'. Reine Typ-Importe (import type, export type) fallen
// beim Übersetzen weg und zählen nicht.
const STATEMENT = /^\s*(?:import|export)\s+(type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?['"]([^'"]+)['"]/gm

function file(path: string): string | undefined {
  for (const p of [path, `${path}.ts`, `${path}.tsx`, join(path, 'index.ts')]) if (existsSync(p) && statSync(p).isFile()) return p
  return undefined
}

function target(from: string, spec: string): string | undefined {
  if (spec.startsWith('@shared/')) return file(join(ROOT, 'src/shared', spec.slice('@shared/'.length)))
  if (spec.startsWith('.')) return file(resolve(dirname(from), spec))
  return undefined
}

// Kommentare raus, damit ein „Buffer“ im Kommentar nicht zählt
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function walk(): { files: string[]; problems: string[] } {
  const seen = new Set<string>()
  const problems: string[] = []
  const queue = ENTRIES.map((e) => join(ROOT, e))
  while (queue.length) {
    const path = queue.pop()!
    if (seen.has(path)) continue
    seen.add(path)
    const name = relative(ROOT, path)
    const source = code(readFileSync(path, 'utf8'))
    for (const m of source.matchAll(STATEMENT)) {
      if (m[1]) continue
      const spec = m[2]
      if (spec === 'electron' || spec.startsWith('node:') || BUILTIN.has(spec) || BUILTIN.has(spec.split('/')[0])) {
        problems.push(`${name} lädt ${spec}`)
        continue
      }
      const next = target(path, spec)
      if (next) queue.push(next)
      else problems.push(`${name} lädt das Paket ${spec} (läuft es in React Native? Dann hier zulassen)`)
    }
    if (/\bBuffer\b/.test(source)) problems.push(`${name} nimmt Buffer (stattdessen @shared/base64)`)
    if (/(?<!typeof )\bprocess\.|__dirname|__filename/.test(source)) problems.push(`${name} nimmt process oder __dirname`)
    if (/\brequire\(|\bimport\(/.test(source)) problems.push(`${name} lädt dynamisch`)
  }
  return { files: [...seen].map((p) => relative(ROOT, p)).sort(), problems }
}

test('Kern für die iPhone-App: weder Electron noch Node, weder Buffer noch process', () => {
  const { files, problems } = walk()
  assert.deepEqual(problems, [])
  // Der Weg folgt den Importen wirklich (sonst prüfte der Test nichts)
  for (const f of ['src/main/engine/api.ts', 'src/main/engine/mail.ts', 'src/main/engine/parse.ts', 'src/shared/i18n/index.ts']) assert.ok(files.includes(f), f)
  // Die Desktop-Seite bleibt draußen
  for (const f of ['src/main/account.ts', 'src/main/log.ts', 'src/main/engine/engine.ts', 'src/main/engine/silent-auth-transport.ts']) assert.ok(!files.includes(f), f)
})

test('Der Prüfer erkennt Electron, Node und Buffer', () => {
  const sample = code(`import { app } from 'electron'\nimport type { Session } from 'electron'\n// Buffer im Kommentar\nconst b = Buffer.from('x')\n`)
  const specs = [...sample.matchAll(STATEMENT)].filter((m) => !m[1]).map((m) => m[2])
  assert.deepEqual(specs, ['electron'])
  assert.equal(sample.match(/\bBuffer\b/g)?.length, 1)
})

// ---------- Ablauf ohne Electron: Chatliste über einen Netzweg mit fetch-Antworten ----------

const jwt = (claims: Record<string, unknown>) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`
const ME = '11111111-1111-1111-1111-111111111111'
const BEN = '22222222-2222-2222-2222-222222222222'
const TID = '33333333-3333-3333-3333-333333333333'
const CHAT = `19:${BEN}_${ME}@unq.gbl.spaces`

function fakeEngine(): AccountEngine & { calls: string[] } {
  const tokens = new TokenStore()
  const exp = Math.floor(Date.now() / 1000) + 3600
  tokens.addOwn({ token: jwt({ aud: 'https://chatsvcagg.teams.microsoft.com', oid: ME, tid: TID, name: 'Anna', upn: 'anna@example.org', exp }), aud: 'https://chatsvcagg.teams.microsoft.com', tid: TID, exp: exp * 1000 })
  tokens.addOwn({ token: jwt({ aud: 'https://api.spaces.skype.com', oid: ME, tid: TID, exp }), aud: 'https://api.spaces.skype.com', tid: TID, exp: exp * 1000 })
  tokens.setOwnAuthz({
    skypeToken: jwt({ exp }),
    exp: exp * 1000,
    tid: TID,
    bases: { chatsvc: 'https://teams.microsoft.com/api/chatsvc/emea', csa: 'https://teams.microsoft.com/api/csa/emea', mt: 'https://teams.microsoft.com/api/mt/emea' }
  })
  const calls: string[] = []
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  return {
    tokens,
    status: 'ready',
    startedAt: Date.now(),
    calls,
    async request(family: Family, url: string, _init?: RequestOptions) {
      calls.push(`${family} ${new URL(url).pathname}`)
      if (family === 'csa') return json({ chats: [{ id: CHAT, members: [{ mri: `8:orgid:${ME}` }, { mri: `8:orgid:${BEN}` }], isRead: false, createdAt: '2026-12-01T10:00:00Z' }], users: [{ mri: `8:orgid:${BEN}`, displayName: 'Ben Beispiel' }] })
      if (family === 'chatsvc' && url.includes('/users/ME/conversations?'))
        return json({
          conversations: [
            {
              id: CHAT,
              lastMessage: { id: '1765000000000', from: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8:orgid:${BEN}`, imdisplayname: 'Ben Beispiel', content: '<p>Hallo Anna</p>', messagetype: 'RichText/Html', originalarrivaltime: '2026-12-16T09:00:00Z' },
              properties: { consumptionhorizon: '1764000000000;1764000000000;1764000000000' },
              threadProperties: {}
            }
          ],
          _metadata: { syncState: 'https://teams.microsoft.com/api/chatsvc/emea/v1/users/ME/conversations?syncState=abc' }
        })
      if (family === 'chatsvc') return json({ messages: [] })
      return json({ value: [] })
    }
  }
}

test('Konto ohne Electron: Identität, Chatliste und Snapshot über die AccountEngine', async () => {
  const engine = fakeEngine()
  const lines: string[] = []
  const log = { info: (...a: unknown[]) => lines.push(a.join(' ')), warn: (...a: unknown[]) => lines.push(a.join(' ')), error: (...a: unknown[]) => lines.push(a.join(' ')) }
  const acct = new TeamsAccountCore({ id: 'a1', createdAt: 0 }, engine, log)
  acct.start()
  acct.adoptIdentity()
  assert.equal(acct.record.mri, `8:orgid:${ME}`)
  await acct.fullSync()
  const s = acct.snapshot()
  assert.equal(s.me?.displayName, 'Anna')
  assert.deepEqual(
    s.chats.map((c) => ({ id: c.id, title: c.title, unread: c.unread, text: c.lastMessage?.text })),
    [{ id: CHAT, title: 'Ben Beispiel', unread: true, text: 'Hallo Anna' }]
  )
  assert.equal(acct.info().unread, 1)
  assert.ok(engine.calls.includes('csa /api/csa/emea/api/v3/teams/users/me'))
  acct.stop()
})
