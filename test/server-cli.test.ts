import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { cliLocale, dataDir, findAccounts, helpText, isYes, otherActions, parseSelection, readConnection, runCli, submitAction } from '../src/main/server-cli.ts'
import { handleServerPage, parseFormSubmit, SERVER_PAGE_PREFIX, type FormSubmit, type ServerAccount, type ServerPageDeps, type SignInPage } from '../src/main/server-page.ts'
import { normalizePage, pageSignature } from '../src/main/sign-in-form.ts'
import { McpProtocol } from '../src/main/mcp/protocol.ts'
import { McpServer } from '../src/main/mcp/server.ts'

const KEY = 'a'.repeat(32)

test('Befehl plenum: Sprache aus der Umgebung, Englisch als Rückfall', () => {
  assert.equal(cliLocale({ LANG: 'de_DE.UTF-8' }), 'de')
  assert.equal(cliLocale({ LANG: 'de_DE.UTF-8', LC_ALL: 'en_US.UTF-8' }), 'en')
  assert.equal(cliLocale({ LANG: 'C' }), 'en')
  assert.equal(cliLocale({}), 'en')
})

test('Befehl plenum: Datenordner wie die App', () => {
  assert.equal(dataDir({}, '/home/u', 'nightly'), '/home/u/.config/Plenum')
  assert.equal(dataDir({}, '/home/u', 'dev'), '/home/u/.config/Plenum (dev)')
  assert.equal(dataDir({ XDG_CONFIG_HOME: '/cfg' }, '/home/u', 'stable'), '/cfg/Plenum')
  assert.equal(dataDir({ PLENUM_USER_DATA_DIR: '/data' }, '/home/u', 'stable'), '/data')
})

test('Befehl plenum: Port und Schlüssel aus mcp.json, nur gültige', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plenum-cli-'))
  try {
    const file = join(dir, 'mcp.json')
    assert.equal(readConnection(file), undefined)
    writeFileSync(file, JSON.stringify({ enabled: false, port: 47311, token: KEY }))
    assert.deepEqual(readConnection(file), { port: 47311, token: KEY })
    writeFileSync(file, JSON.stringify({ port: 47311, token: '../etc' }))
    assert.equal(readConnection(file), undefined)
    writeFileSync(file, 'kein json')
    assert.equal(readConnection(file), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Befehl plenum: Auswahl, Ja/Nein, Konto nach Name oder ID', () => {
  assert.deepEqual(parseSelection('1, 3', 3), [0, 2])
  assert.deepEqual(parseSelection('a', 2), [0, 1])
  assert.deepEqual(parseSelection('alle', 2), [0, 1])
  assert.deepEqual(parseSelection('9 x 2', 3), [1])
  assert.deepEqual(parseSelection('', 3), [])
  assert.equal(isYes('', true), true)
  assert.equal(isYes('', false), false)
  assert.equal(isYes('j', false), true)
  assert.equal(isYes('Yes', false), true)
  assert.equal(isYes('nein', true), false)
  const accounts: ServerAccount[] = [
    { id: 'a1', label: 'Anna Berg', status: 'ready' },
    { id: 'g1', label: 'Anna Berg – Partner GmbH', parentId: 'a1', status: 'ready' }
  ]
  assert.deepEqual(findAccounts(accounts, 'g1').map((a) => a.id), ['g1'])
  assert.deepEqual(findAccounts(accounts, 'partner').map((a) => a.id), ['g1'])
  assert.deepEqual(findAccounts(accounts, 'anna').map((a) => a.id), ['a1', 'g1'])
  assert.match(helpText(), /plenum login/)
})

const page = (over: Partial<SignInPage>): SignInPage => ({ seq: 1, host: 'login.microsoftonline.com', text: [], fields: [], actions: [], busy: false, ...over })

test('Anmeldeseite im Terminal: Knopf zum Abschicken nur bei Feldern und eindeutig', () => {
  const next = { ref: '2', label: 'Weiter', primary: true }
  const help = { ref: '3', label: 'Kein Zugriff?', primary: false }
  const withField = page({ fields: [{ ref: '1', label: 'E-Mail', secret: false, value: '' }], actions: [next, help] })
  assert.equal(submitAction(withField), next)
  assert.deepEqual(otherActions(withField), [help])
  const twoPrimary = page({ fields: withField.fields, actions: [next, { ...next, ref: '4', label: 'Zurück' }] })
  assert.equal(submitAction(twoPrimary), undefined)
  // Ohne Felder sind alle Knöpfe Möglichkeiten (z. B. „Angemeldet bleiben?“)
  const noFields = page({ actions: [next, help] })
  assert.equal(submitAction(noFields), undefined)
  assert.deepEqual(otherActions(noFields), [next, help])
})

test('Anmeldeseite lesen: nur erwartete Form, Passwörter ohne Wert, Nummer ohne Verweise', () => {
  const raw = {
    host: 'login.microsoftonline.com',
    text: ['Anmelden', 42, 'x'.repeat(500)],
    fields: [
      { ref: '1', label: 'Kennwort', secret: true, value: 'geheim' },
      { ref: 'x', label: 'kaputt', secret: false, value: '' }
    ],
    actions: [{ ref: '2', label: 'Anmelden', primary: true }, { ref: '3', label: '', primary: false }, 'Unsinn']
  }
  const p = normalizePage(raw)
  assert.deepEqual(p.text, ['Anmelden', 'x'.repeat(300)])
  assert.deepEqual(p.fields, [{ ref: '1', label: 'Kennwort', secret: true, value: '' }])
  assert.deepEqual(p.actions, [{ ref: '2', label: 'Anmelden', primary: true }])
  assert.deepEqual(normalizePage(undefined), { host: '', text: [], fields: [], actions: [] })
  // Neu aufgebaute Elemente (andere Verweise) sind dieselbe Seite, anderer Text nicht
  const again = normalizePage({ ...raw, fields: [{ ...raw.fields[0], ref: '7' }], actions: [{ ref: '8', label: 'Anmelden', primary: true }] })
  assert.equal(pageSignature(again), pageSignature(p))
  assert.notEqual(pageSignature({ ...p, text: ['Falsches Kennwort'] }), pageSignature(p))
})

test('Eingaben aus dem Terminal: nur Verweise und Text', () => {
  assert.deepEqual(parseFormSubmit({ seq: 2, fields: { '4': 'geheim' }, action: '5' }), { seq: 2, fields: { '4': 'geheim' }, action: '5' })
  assert.deepEqual(parseFormSubmit({ seq: 3 }), { seq: 3, fields: {}, action: undefined })
  for (const bad of [{}, { seq: -1 }, { seq: 1.5 }, { seq: 1, fields: { a: 'x' } }, { seq: 1, fields: { '1': 5 } }, { seq: 1, fields: { '1': 'x'.repeat(1001) } }, { seq: 1, fields: [] }, { seq: 1, action: 'button' }, { seq: 1, fields: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [String(i), 'x'])) }]) {
    assert.throws(() => parseFormSubmit(bad), undefined, JSON.stringify(bad).slice(0, 60))
  }
})

// Anmeldung wie bei Microsoft: E-Mail, Kennwort, „Angemeldet bleiben?“, danach ist das Fenster zu
function signInFlow() {
  const host = 'login.microsoftonline.com'
  const pages: SignInPage[] = [
    page({ seq: 1, text: ['Anmelden'], fields: [{ ref: '1', label: 'E-Mail', secret: false, value: '' }], actions: [{ ref: '2', label: 'Weiter', primary: true }, { ref: '3', label: 'Anmeldeoptionen', primary: false }] }),
    page({ seq: 2, host, text: ['Kennwort eingeben'], fields: [{ ref: '4', label: 'Kennwort', secret: true, value: '' }], actions: [{ ref: '5', label: 'Anmelden', primary: true }] }),
    page({ seq: 3, host, text: ['Angemeldet bleiben?'], actions: [{ ref: '6', label: 'Nein', primary: false }, { ref: '7', label: 'Ja', primary: true }] })
  ]
  const accounts: ServerAccount[] = []
  const fills: FormSubmit[] = []
  const calls: string[] = []
  let step = -1
  const deps: ServerPageDeps = {
    accounts: () => accounts,
    addAccount: () => {
      calls.push('add')
      accounts.push({ id: 'n1', label: 'Neues Konto', status: 'login-required', screen: { seq: 1 } })
      step = 0
      return 'n1'
    },
    signIn: (id) => void calls.push(`sign-in ${id}`),
    cancelSignIn: (id) => void calls.push(`cancel ${id}`),
    removeAccount: (id) => void calls.push(`remove ${id}`),
    tenants: () => [
      { tenantId: '22222222-2222-2222-2222-222222222222', tenantName: 'Partner GmbH', guest: true, current: false, hidden: false },
      { tenantId: '11111111-1111-1111-1111-111111111111', tenantName: 'Eigener Mandant', guest: false, current: true, hidden: false }
    ],
    addTenant: (id, tenantId, name) => {
      calls.push(`tenant ${id} ${tenantId} ${name}`)
      accounts.push({ id: 'g1', parentId: id, tenantId, label: `Anna Berg – ${name}`, status: 'connecting' })
      return 'g1'
    },
    frame: () => undefined,
    input: () => undefined,
    form: () => (step >= 0 && step < pages.length ? pages[step] : undefined),
    fill: (_id, s) => {
      if (step < 0 || step >= pages.length) return 'gone'
      if (s.seq !== pages[step].seq) return 'stale'
      fills.push(s)
      step++
      if (step === pages.length) accounts[0] = { id: 'n1', label: 'Anna Berg', status: 'ready' }
      return 'ok'
    },
    mcp: () => ({ name: 'plenum', url: `http://127.0.0.1:1/mcp/${KEY}` })
  }
  return { deps, fills, calls }
}

class Collect extends Writable {
  text = ''
  _write(chunk: Buffer, _enc: BufferEncoding, cb: () => void): void {
    this.text += chunk.toString('utf8')
    cb()
  }
}

async function until(check: () => boolean, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error(`Zeitüberschreitung: ${what}`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

async function withServer(deps: ServerPageDeps, run: (cliDataDir: string, base: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'plenum-cli-'))
  const protocol = new McpProtocol({ name: 'plenum', title: 'Plenum', version: '0', instructions: '' }, [])
  const srv = new McpServer({ file: join(dir, 'server.json'), defaultPort: 0, name: 'plenum', protocol, page: { prefix: SERVER_PAGE_PREFIX, handle: (req, res, rest) => handleServerPage(req, res, rest, deps) }, alwaysOn: true })
  try {
    await srv.start()
    const url = new URL(srv.info().url!)
    const token = url.pathname.split('/').pop()!
    // So legt die App mcp.json im Datenordner an
    const cliDir = join(dir, 'data')
    mkdirSync(cliDir)
    writeFileSync(join(cliDir, 'mcp.json'), JSON.stringify({ enabled: false, port: Number(url.port), token }))
    await run(cliDir, `${url.origin}/${SERVER_PAGE_PREFIX}/${token}`)
  } finally {
    await srv.stop()
    rmSync(dir, { recursive: true, force: true })
  }
}

test('Seite des Servers: Anmeldeseite als Text lesen und ausfüllen', async () => {
  const { deps, fills } = signInFlow()
  await withServer(deps, async (_dir, base) => {
    const origin = new URL(base).origin
    const post = (path: string, body: unknown) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) })
    // Unbekanntes Konto, noch kein Fenster
    assert.equal((await fetch(`${base}/form/nix`)).status, 404)
    deps.addAccount()
    const res = await fetch(`${base}/form/n1`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(((await res.json()) as SignInPage).fields[0].label, 'E-Mail')
    // Veraltete Seite: nichts eingeben
    assert.equal((await post('/form/n1', { seq: 9, fields: { '1': 'anna@example.com' } })).status, 409)
    assert.equal(fills.length, 0)
    assert.equal((await post('/form/n1', { seq: 1, fields: { '1': 'x' }, action: 'weiter' })).status, 400)
    assert.equal((await post('/form/n1', { seq: 1, fields: { '1': 'anna@example.com' }, action: '2' })).status, 200)
    assert.deepEqual(fills, [{ seq: 1, fields: { '1': 'anna@example.com' }, action: '2' }])
  })
})

test('plenum login: Anmeldung im Terminal bis zum verbundenen Konto, dann Gastmandanten', async () => {
  const { deps, fills, calls } = signInFlow()
  await withServer(deps, async (cliDir) => {
    const input = new PassThrough()
    const output = new Collect()
    const errors = new Collect()
    const done = runCli(['login'], { env: { LANG: 'de_DE.UTF-8', PLENUM_USER_DATA_DIR: cliDir }, home: '/nirgends', variant: 'stable', input, output, errors })
    let seen = 0
    const answer = async (prompt: string, text: string) => {
      await until(() => output.text.indexOf(prompt, seen) >= 0, prompt)
      seen = output.text.indexOf(prompt, seen) + prompt.length
      input.write(`${text}\n`)
    }
    await answer('E-Mail: ', 'anna@example.com')
    await answer('Kennwort (verdeckt): ', 'geheim')
    await answer('Nummer wählen oder warten: ', '2')
    await answer('Welche hinzufügen?', 'a')
    assert.equal(await done, 0, errors.text)
    assert.deepEqual(fills, [
      { seq: 1, fields: { '1': 'anna@example.com' }, action: '2' },
      { seq: 2, fields: { '4': 'geheim' }, action: '5' },
      { seq: 3, fields: {}, action: '7' }
    ])
    assert.deepEqual(calls, ['add', 'tenant n1 22222222-2222-2222-2222-222222222222 Partner GmbH'])
    assert.match(output.text, /── login\.microsoftonline\.com ──\n {2}Kennwort eingeben/)
    assert.match(output.text, /Anna Berg ist verbunden\./)
    assert.match(output.text, /1\) Partner GmbH/)
    assert.doesNotMatch(output.text, /Eigener Mandant/)
    assert.doesNotMatch(output.text, /geheim/)
  })
})

test('plenum status und logout: Konten, MCP-Befehle, Entfernen nur nach Rückfrage', async () => {
  const { deps, calls } = signInFlow()
  deps.addAccount()
  await withServer(deps, async (cliDir) => {
    const env = { LANG: 'en_US.UTF-8', PLENUM_USER_DATA_DIR: cliDir }
    const output = new Collect()
    assert.equal(await runCli(['status'], { env, home: '/x', variant: 'stable', input: new PassThrough(), output }), 0)
    assert.match(output.text, /Neues Konto – Sign-in required/)
    assert.match(output.text, /claude mcp add --transport http --scope user plenum 'http:\/\/127\.0\.0\.1:1\/mcp\//)

    const no = new PassThrough()
    const out2 = new Collect()
    const refused = runCli(['logout', 'neues'], { env, home: '/x', variant: 'stable', input: no, output: out2 })
    await until(() => out2.text.includes('[y/N]'), 'Rückfrage')
    no.write('\n')
    assert.equal(await refused, 1)
    assert.ok(!calls.some((c) => c.startsWith('remove')))

    const yes = new PassThrough()
    const out3 = new Collect()
    const removed = runCli(['logout', 'neues'], { env, home: '/x', variant: 'stable', input: yes, output: out3 })
    await until(() => out3.text.includes('[y/N]'), 'Rückfrage')
    yes.write('y\n')
    assert.equal(await removed, 0)
    assert.ok(calls.includes('remove n1'))
  })
})

test('plenum ohne laufendes Plenum: verständlicher Fehler statt Absturz', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plenum-cli-'))
  try {
    const errors = new Collect()
    const env = { LANG: 'en_US.UTF-8', PLENUM_USER_DATA_DIR: dir }
    assert.equal(await runCli(['status'], { env, home: '/x', variant: 'stable', input: new PassThrough(), output: new Collect(), errors }), 1)
    assert.match(errors.text, /mcp\.json is missing/)
    // Port ohne Server dahinter
    writeFileSync(join(dir, 'mcp.json'), JSON.stringify({ port: 1, token: KEY }))
    const errors2 = new Collect()
    assert.equal(await runCli(['status'], { env, home: '/x', variant: 'stable', input: new PassThrough(), output: new Collect(), errors: errors2 }), 1)
    assert.match(errors2.text, /Plenum is not running/)
    const errors3 = new Collect()
    assert.equal(await runCli(['frobnicate'], { env, home: '/x', variant: 'stable', output: new Collect(), errors: errors3 }), 2)
    assert.match(errors3.text, /Unknown command: frobnicate/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
