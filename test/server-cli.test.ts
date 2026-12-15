import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { spawnSync } from 'node:child_process'
import { connect } from 'node:net'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { cliLocale, dataDir, findAccounts, helpText, isYes, looksLikeAddress, needsConsoleInput, otherActions, parseSelection, runCli, ServerClient, signInHint, submitAction, syncText, Terminal } from '../src/main/server-cli.ts'
import { sealed } from '../src/main/secret-format.ts'
import { setLocale } from '../src/shared/i18n/index.ts'
import { cliAddress, cliSocketPath, listenCliSocket } from '../src/main/cli-socket.ts'
import { handleServerPage, parseFormSubmit, SERVER_PAGE_PREFIX, type FormSubmit, type ServerAccount, type ServerICloud, type ServerPageDeps, type ServerSync, type SignInPage } from '../src/main/server-page.ts'
import { fillScript, normalizePage, pageSignature } from '../src/main/sign-in-form.ts'
import { McpProtocol } from '../src/main/mcp/protocol.ts'
import { McpServer } from '../src/main/mcp/server.ts'
import type { McpRemoteInfo } from '../src/shared/mcp.ts'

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

// Unix-Sockets brauchen kurze Pfade, TMPDIR kann lang sein
const shortDir = (): string => mkdtempSync('/tmp/plc-')

// Socket-Datei ohne Server dahinter, wie nach einem Absturz. Ein geschlossener Server räumt seine Datei auf.
function staleSocket(path: string): void {
  spawnSync(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(path)}, () => process.kill(process.pid, 'SIGKILL'))`])
  assert.ok(statSync(path).isSocket())
}

test('Socket für den Befehl: nur für den Benutzer, ersetzt einen alten Socket, liefert die Routen ohne Schlüssel', async () => {
  const dir = shortDir()
  try {
    const path = cliSocketPath(dir)
    staleSocket(path)
    const seen: string[] = []
    const sock = await listenCliSocket(dir, async (req, res, rest) => {
      seen.push(`${req.method} ${rest}`)
      res.end('ok')
    })
    assert.equal(statSync(path).mode & 0o777, 0o600)
    const body = await new Promise<string>((resolve, reject) => {
      request({ socketPath: path, path: '/state?x=1' }, (res) => {
        let text = ''
        res.on('data', (c) => (text += c))
        res.on('end', () => resolve(text))
      })
        .on('error', reject)
        .end()
    })
    assert.equal(body, 'ok')
    assert.deepEqual(seen, ['GET /state'])
    // Eine kaputte Adresse beendet den Server nicht
    const reply = await new Promise<string>((resolve) => {
      const sock = connect(path, () => sock.write('GET http://[ HTTP/1.1\r\nHost: x\r\n\r\n'))
      let text = ''
      sock.on('data', (c) => (text += c))
      sock.on('close', () => resolve(text))
      sock.on('error', () => resolve(text))
      setTimeout(() => sock.end(), 300)
    })
    assert.match(reply, /^HTTP\/1\.1 400/)
    assert.ok(sock.server.listening)
    assert.equal(sock.address, path)
    assert.deepEqual(cliAddress(dir, 'linux'), { address: path })
    sock.close()
    assert.throws(() => statSync(path))
    await assert.rejects(listenCliSocket(join(dir, 'x'.repeat(120)), async () => undefined), /too long/)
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
  const withField = page({ fields: [{ ref: '1', label: 'E-Mail', secret: false, filled: false }], actions: [next, help] })
  assert.equal(submitAction(withField), next)
  assert.deepEqual(otherActions(withField), [help])
  const twoPrimary = page({ fields: withField.fields, actions: [next, { ...next, ref: '4', label: 'Zurück' }] })
  assert.equal(submitAction(twoPrimary), undefined)
  // Ohne Felder sind alle Knöpfe Möglichkeiten (z. B. „Angemeldet bleiben?“)
  const noFields = page({ actions: [next, help] })
  assert.equal(submitAction(noFields), undefined)
  assert.deepEqual(otherActions(noFields), [next, help])
})

test('Anmeldeseite lesen: nur erwartete Form, keine Feldwerte, keine Steuerzeichen, Nummer ohne Verweise', () => {
  const raw = {
    doc: 'd1',
    host: 'login.microsoftonline.com',
    text: ['Anmelden', 42, 'x'.repeat(500), 'Code \u001b]0;pwned\u0007 eingeben'],
    fields: [
      { ref: '1', label: 'Kennwort', secret: true, filled: true, value: 'geheim' },
      { ref: 'x', label: 'kaputt', secret: false, filled: false }
    ],
    actions: [{ ref: '2', label: 'Anmelden', primary: true }, { ref: '3', label: '', primary: false }, 'Unsinn']
  }
  const p = normalizePage(raw)
  assert.deepEqual(p.text, ['Anmelden', 'x'.repeat(300), 'Code  ]0;pwned  eingeben'])
  assert.deepEqual(p.fields, [{ ref: '1', label: 'Kennwort', secret: true, filled: true }])
  assert.deepEqual(p.actions, [{ ref: '2', label: 'Anmelden', primary: true }])
  assert.deepEqual(normalizePage(undefined), { doc: '', host: '', text: [], fields: [], actions: [] })
  // Neues Dokument mit gleichem Inhalt ist eine neue Seite
  assert.notEqual(pageSignature({ ...p, doc: 'd2' }), pageSignature(p))
  // Neu aufgebaute Elemente (andere Verweise) sind dieselbe Seite, anderer Text nicht
  const again = normalizePage({ ...raw, fields: [{ ...raw.fields[0], ref: '7' }], actions: [{ ref: '8', label: 'Anmelden', primary: true }] })
  assert.equal(pageSignature(again), pageSignature(p))
  assert.notEqual(pageSignature({ ...p, text: ['Falsches Kennwort'] }), pageSignature(p))
})

test('Eingaben aus dem Terminal: nur Verweise und Text', () => {
  assert.deepEqual(parseFormSubmit({ seq: 2, fields: { '4': 'geheim' }, action: '5' }), { seq: 2, fields: { '4': 'geheim' }, keep: [], action: '5' })
  assert.deepEqual(parseFormSubmit({ seq: 3 }), { seq: 3, fields: {}, keep: [], action: undefined })
  assert.deepEqual(parseFormSubmit({ seq: 3, fields: { '2': 'x' }, keep: ['1'] }), { seq: 3, fields: { '2': 'x' }, keep: ['1'], action: undefined })
  for (const bad of [{}, { seq: -1 }, { seq: 1, keep: '1' }, { seq: 1, keep: ['a'] }, { seq: 1, fields: { '1': 'x' }, keep: ['1'] }, { seq: 1.5 }, { seq: 1, fields: { a: 'x' } }, { seq: 1, fields: { '1': 5 } }, { seq: 1, fields: { '1': 'x'.repeat(1001) } }, { seq: 1, fields: [] }, { seq: 1, action: 'button' }, { seq: 1, fields: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [String(i), 'x'])) }]) {
    assert.throws(() => parseFormSubmit(bad), undefined, JSON.stringify(bad).slice(0, 60))
  }
})

// Anmeldung wie bei Microsoft: E-Mail, Kennwort, „Angemeldet bleiben?“, danach ist das Fenster zu
const MS_PAGES: SignInPage[] = [
  page({ seq: 1, text: ['Anmelden'], fields: [{ ref: '1', label: 'E-Mail', secret: false, filled: false }], actions: [{ ref: '2', label: 'Weiter', primary: true }, { ref: '3', label: 'Anmeldeoptionen', primary: false }] }),
  page({ seq: 2, text: ['Kennwort eingeben'], fields: [{ ref: '4', label: 'Kennwort', secret: true, filled: false }], actions: [{ ref: '5', label: 'Anmelden', primary: true }] }),
  page({ seq: 3, text: ['Angemeldet bleiben?'], actions: [{ ref: '6', label: 'Nein', primary: false }, { ref: '7', label: 'Ja', primary: true }] })
]

// end redeem: Nach der letzten Seite steht noch „Anmeldung erforderlich“, während Plenum den Code einlöst.
// signed: Microsoft hat angemeldet, das Konto verbindet sich aber nicht.
function signInFlow(pages: SignInPage[] = MS_PAGES, end: 'ready' | 'error' | 'redeem' | 'signed' = 'ready') {
  const accounts: ServerAccount[] = []
  const fills: FormSubmit[] = []
  const calls: string[] = []
  let step = -1
  let signed = false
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
    // Wie im Servermodus: entfernt nur ein Konto, das Microsoft noch nicht angemeldet hat
    abandonSignIn: (id) => {
      calls.push(`cancel ${id}`)
      const a = accounts.find((x) => x.id === id)
      if (signed || a?.signingIn || a?.status === 'ready') return 'signed-in'
      calls.push(`remove ${id}`)
      return 'removed'
    },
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
      if (step === pages.length && end === 'redeem') {
        accounts[0] = { id: 'n1', label: 'Neues Konto', status: 'login-required', signingIn: true }
        setTimeout(() => (accounts[0] = { id: 'n1', label: 'Anna Berg', status: 'ready' }), 1500)
      } else if (step === pages.length && end === 'signed') {
        signed = true
        accounts[0] = { id: 'n1', label: 'Neues Konto', status: 'login-required' }
      } else if (step === pages.length) {
        accounts[0] = end === 'ready' ? { id: 'n1', label: 'Anna Berg', status: 'ready' } : { id: 'n1', label: 'Neues Konto', status: 'error', statusDetail: 'Konto gesperrt' }
      }
      return 'ok'
    },
    mcp: () => ({ name: 'plenum', url: `http://127.0.0.1:1/mcp/${KEY}`, running: true })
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

// Wie im Servermodus: Seite am MCP-Server (Browser per Tunnel) und Socket im Datenordner (Befehl „plenum“)
async function withServer(deps: ServerPageDeps, run: (cliDataDir: string, base: string) => Promise<void>): Promise<void> {
  const dir = shortDir()
  const protocol = new McpProtocol({ name: 'plenum', title: 'Plenum', version: '0', instructions: '' }, [])
  const handle = (req: IncomingMessage, res: ServerResponse, rest: string) => handleServerPage(req, res, rest, deps)
  const srv = new McpServer({ file: join(dir, 'server.json'), defaultPort: 0, name: 'plenum', protocol, page: { prefix: SERVER_PAGE_PREFIX, handle }, alwaysOn: true })
  const cliDir = join(dir, 'data')
  mkdirSync(cliDir)
  const socket = await listenCliSocket(cliDir, handle)
  try {
    await srv.start()
    const url = new URL(srv.info().url!)
    const token = url.pathname.split('/').pop()!
    await run(cliDir, `${url.origin}/${SERVER_PAGE_PREFIX}/${token}`)
  } finally {
    socket.close()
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
    assert.deepEqual(fills, [{ seq: 1, fields: { '1': 'anna@example.com' }, keep: [], action: '2' }])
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
      { seq: 1, fields: { '1': 'anna@example.com' }, keep: [], action: '2' },
      { seq: 2, fields: { '4': 'geheim' }, keep: [], action: '5' },
      { seq: 3, fields: {}, keep: [], action: '7' }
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
    // Status ohne Adresse und Schlüssel, die zeigt nur „plenum mcp“
    assert.match(output.text, /Running on port 1\. "plenum mcp" shows/)
    assert.doesNotMatch(output.text, new RegExp(KEY))
    const mcpOut = new Collect()
    assert.equal(await runCli(['mcp'], { env, home: '/x', variant: 'stable', input: new PassThrough(), output: mcpOut }), 0)
    // Ohne MCP-Server ist der Server nicht gesund: Exit-Code 1, darauf wartet das Installationsskript. Die
    // Adresse gibt es auch, wenn der Port belegt war.
    const mcp = deps.mcp
    deps.mcp = () => ({ name: 'plenum', url: `http://127.0.0.1:1/mcp/${KEY}`, running: false })
    const down = new Collect()
    assert.equal(await runCli(['status'], { env, home: '/x', variant: 'stable', input: new PassThrough(), output: down }), 1)
    assert.match(down.text, /MCP server is not running/)
    deps.mcp = mcp
    assert.match(mcpOut.text, /claude mcp add --transport http --scope user plenum 'http:\/\/127\.0\.0\.1:1\/mcp\//)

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
  const dir = shortDir()
  try {
    const errors = new Collect()
    const env = { LANG: 'en_US.UTF-8', PLENUM_USER_DATA_DIR: dir }
    assert.equal(await runCli(['status'], { env, home: '/x', variant: 'stable', input: new PassThrough(), output: new Collect(), errors }), 1)
    assert.match(errors.text, /Plenum is not running/)
    staleSocket(cliSocketPath(dir))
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

// Startet „plenum login“ und beantwortet Fragen, sobald sie erscheinen
function loginSession(cliDir: string) {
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
  return { input, output, errors, done, answer }
}

test('plenum login: Code mit Knopf ohne Abschicken, Werte gehen mit dem gewählten Knopf', async () => {
  // Einmalcode als Textfeld, „Überprüfen“ nur per Skript (type=button), daneben ein Link
  const otp = page({
    seq: 1,
    text: ['Code eingeben'],
    fields: [{ ref: '1', label: 'Code', secret: true, filled: false }],
    actions: [
      { ref: '2', label: 'Überprüfen', primary: false },
      { ref: '3', label: 'Andere Methode', primary: false }
    ]
  })
  const { deps, fills } = signInFlow([otp])
  await withServer(deps, async (cliDir) => {
    const s = loginSession(cliDir)
    await s.answer('Code (verdeckt): ', '123456')
    await s.answer('Nummer wählen, Enter zum Abschicken: ', '1')
    await s.answer('Welche hinzufügen?', '')
    assert.equal(await s.done, 0, s.errors.text)
    assert.deepEqual(fills, [{ seq: 1, fields: { '1': '123456' }, keep: [], action: '2' }])
    assert.doesNotMatch(s.output.text, /123456/)
  })
})

test('plenum login: leeres Feld zeigt die Möglichkeiten, bisherige Werte gehen mit', async () => {
  const three = page({
    seq: 1,
    text: ['Anmelden'],
    fields: [
      { ref: '1', label: 'Benutzer', secret: false, filled: true },
      { ref: '2', label: 'Name', secret: false, filled: false },
      { ref: '3', label: 'Code', secret: true, filled: false }
    ],
    actions: [
      { ref: '4', label: 'Anmelden', primary: true },
      { ref: '5', label: 'Code senden', primary: false }
    ]
  })
  const { deps, fills } = signInFlow([three])
  await withServer(deps, async (cliDir) => {
    const s = loginSession(cliDir)
    // Ausgefülltes Feld: Enter behält den Wert (keep), die Seite gibt ihn nicht heraus
    await s.answer('Benutzer (ausgefüllt, Enter behält den Wert): ', '')
    await s.answer('Name: ', 'Anna')
    await s.answer('Code (verdeckt): ', '')
    await s.answer('Nummer wählen, Enter für zurück: ', '1')
    await s.answer('Welche hinzufügen?', '')
    assert.equal(await s.done, 0, s.errors.text)
    assert.deepEqual(fills, [{ seq: 1, fields: { '2': 'Anna' }, keep: ['1'], action: '5' }])
  })
})

test('plenum login: fehlgeschlagene Anmeldung entfernt das neue Konto', async () => {
  const { deps, calls } = signInFlow([MS_PAGES[0]], 'error')
  await withServer(deps, async (cliDir) => {
    const s = loginSession(cliDir)
    await s.answer('E-Mail: ', 'anna@example.com')
    assert.equal(await s.done, 1)
    assert.match(s.output.text, /Die Anmeldung ist fehlgeschlagen: Konto gesperrt/)
    assert.deepEqual(calls, ['add', 'cancel n1', 'remove n1'])
  })
})

test('plenum login: wartet, solange Plenum den Code nach dem Fenster einlöst', async () => {
  const { deps, calls } = signInFlow([MS_PAGES[0]], 'redeem')
  await withServer(deps, async (cliDir) => {
    const s = loginSession(cliDir)
    await s.answer('E-Mail: ', 'anna@example.com')
    // Ohne signingIn wartete der Befehl 15 s auf ein Fenster und entfernte danach das Konto
    await until(() => s.output.text.includes('Anna Berg ist verbunden.'), 'verbunden', 6000)
    assert.deepEqual(calls, ['add'])
    s.input.end()
    await s.done
  })
})

test('plenum login: Ein von Microsoft angemeldetes Konto bleibt, auch wenn es sich nicht verbindet', async () => {
  const { deps, calls } = signInFlow([MS_PAGES[0]], 'signed')
  await withServer(deps, async (cliDir) => {
    const s = loginSession(cliDir)
    await s.answer('E-Mail: ', 'anna@example.com')
    assert.equal(await s.done, 1)
    assert.match(s.output.text, /Die Anmeldung wurde nicht abgeschlossen\./)
    assert.match(s.output.text, /Microsoft hat das Konto schon angemeldet, deshalb bleibt es\./)
    // Fenster zu, aber nicht entfernt
    assert.deepEqual(calls, ['add', 'cancel n1'])
  })
})

test('plenum login: nach einem Neustart von Plenum bleibt das Konto beim Abbruch', async () => {
  const { deps, calls } = signInFlow([MS_PAGES[0]], 'error')
  deps.abandonSignIn = (id) => {
    calls.push(`abandon ${id}`)
    return 'unknown'
  }
  await withServer(deps, async (cliDir) => {
    const s = loginSession(cliDir)
    await s.answer('E-Mail: ', 'anna@example.com')
    assert.equal(await s.done, 1)
    assert.match(s.output.text, /Plenum ist inzwischen neu gestartet und weiß nicht, ob Microsoft das Konto schon angemeldet hat\./)
    assert.deepEqual(calls, ['add', 'abandon n1'])
  })
})

test('plenum login: Ende der Eingabe bricht ab und entfernt das neue Konto', async () => {
  const { deps, fills, calls } = signInFlow()
  await withServer(deps, async (cliDir) => {
    const s = loginSession(cliDir)
    await until(() => s.output.text.includes('E-Mail: '), 'E-Mail')
    s.input.end()
    assert.equal(await s.done, 1)
    assert.match(s.errors.text, /Keine Eingabe mehr/)
    assert.deepEqual(fills, [])
    assert.deepEqual(calls, ['add', 'cancel n1', 'remove n1'])
  })
})

test('plenum: vorab eingegebene Zeilen warten auf die nächste Frage', async () => {
  const { deps, calls } = signInFlow()
  deps.addAccount()
  deps.addAccount()
  await withServer(deps, async (cliDir) => {
    const input = new PassThrough()
    const output = new Collect()
    // Beide Antworten auf einmal, bevor eine Frage da ist
    input.write('2\ny\n')
    const code = await runCli(['logout', 'neues'], { env: { LANG: 'en_US.UTF-8', PLENUM_USER_DATA_DIR: cliDir }, home: '/x', variant: 'stable', input, output })
    assert.equal(code, 0)
    assert.ok(calls.includes('remove n1'))
  })
})

test('plenum: abgebrochene Antwort im Server', async () => {
  const dir = shortDir()
  const socket = await listenCliSocket(dir, async (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' })
    // Kopf und ein Teil der Antwort sind unterwegs, dann reißt die Verbindung ab
    res.write('{"acc', () => setTimeout(() => res.socket?.destroy(), 20))
  })
  try {
    const errors = new Collect()
    const code = await runCli(['status'], { env: { LANG: 'en_US.UTF-8', PLENUM_USER_DATA_DIR: dir }, home: '/x', variant: 'stable', input: new PassThrough(), output: new Collect(), errors })
    assert.equal(code, 1)
    assert.match(errors.text, /connection to Plenum was lost/)
  } finally {
    socket.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// Terminal wie über SSH: Tasten kommen einzeln, readline zeigt sie selbst an
function fakeTty() {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => input })
  const output = Object.assign(new Collect(), { isTTY: true, columns: 80 })
  return { input, output }
}

test('Terminal: nach einer abgebrochenen verdeckten Frage erscheint nichts vom Weitertippen', async () => {
  const { input, output } = fakeTty()
  const term = new Terminal(input, output)
  try {
    const ctl = new AbortController()
    const asked = term.ask('Kennwort (verdeckt): ', { secret: true, signal: ctl.signal })
    input.write('geh')
    await new Promise((r) => setImmediate(r))
    // Die Seite wechselt mitten im Tippen
    ctl.abort()
    await assert.rejects(asked, { name: 'AbortError' })
    input.write('eim\r')
    await new Promise((r) => setImmediate(r))
    // Neue Seite: Vorab Getipptes gehört nicht zu ihr
    term.discard()
    const next = term.ask('E-Mail: ')
    input.write('anna@example.com\r')
    assert.equal(await next, 'anna@example.com')
    assert.match(output.text, /Kennwort \(verdeckt\): /)
    assert.match(output.text, /anna@example\.com/)
    assert.doesNotMatch(output.text, /geh|eim/)
  } finally {
    term.close()
  }
})

test('Terminal: Strg+Y holt kein gelöschtes Passwort zurück', async () => {
  // Mit TERM=dumb wertet readline Strg+U und Strg+Y nicht aus, der Test braucht ein echtes Terminal
  const term0 = process.env.TERM
  process.env.TERM = 'xterm-256color'
  const { input, output } = fakeTty()
  const term = new Terminal(input, output)
  try {
    const secret = term.ask('Kennwort (verdeckt): ', { secret: true })
    // Tippfehler: alles löschen (Strg+U), dann richtig
    input.write('geheim\u0015x\r')
    assert.equal(await secret, 'x')
    const next = term.ask('E-Mail: ')
    input.write('\u0019a\r')
    assert.equal(await next, 'a')
    assert.doesNotMatch(output.text, /geheim/)
  } finally {
    term.close()
    if (term0 === undefined) delete process.env.TERM
    else process.env.TERM = term0
  }
})

test('Terminal mit TERM=dumb: abgebrochenes Passwort landet nicht in der nächsten Antwort', async () => {
  const term0 = process.env.TERM
  process.env.TERM = 'dumb'
  const { input, output } = fakeTty()
  const term = new Terminal(input, output)
  try {
    const ctl = new AbortController()
    const asked = term.ask('Kennwort (verdeckt): ', { secret: true, signal: ctl.signal })
    input.write('geh')
    await new Promise((r) => setImmediate(r))
    ctl.abort()
    await assert.rejects(asked, { name: 'AbortError' })
    const next = term.ask('E-Mail: ')
    input.write('anna@example.com\r')
    assert.equal(await next, 'anna@example.com')
    assert.doesNotMatch(output.text, /geh/)
  } finally {
    term.close()
    if (term0 === undefined) delete process.env.TERM
    else process.env.TERM = term0
  }
})

test('Befehl plenum: Datenordner unter macOS und Windows, Pipe-Name aus plenum.pipe', () => {
  assert.equal(dataDir({}, '/Users/u', 'stable', 'darwin'), '/Users/u/Library/Application Support/Plenum')
  assert.equal(dataDir({ APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, 'C:\\Users\\u', 'dev', 'win32'), join('C:\\Users\\u\\AppData\\Roaming', 'Plenum (dev)'))
  const dir = shortDir()
  try {
    // Ohne Datei läuft Plenum nicht, fremder Inhalt zählt nicht
    assert.equal(cliAddress(dir, 'win32'), undefined)
    writeFileSync(join(dir, 'plenum.pipe'), 'C:\\Windows\\evil\n')
    assert.equal(cliAddress(dir, 'win32'), undefined)
    const name = `\\\\.\\pipe\\plenum-${'ab'.repeat(16)}`
    // Ohne Nachweis zählt die Datei nicht
    writeFileSync(join(dir, 'plenum.pipe'), `${name}\n`)
    assert.equal(cliAddress(dir, 'win32'), undefined)
    writeFileSync(join(dir, 'plenum.pipe'), `${name}\r\n${'cd'.repeat(16)}\r\n`)
    assert.deepEqual(cliAddress(dir, 'win32'), { address: name, proof: 'cd'.repeat(16) })
    assert.deepEqual(cliAddress(dir, 'linux'), { address: join(dir, 'plenum.sock') })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  assert.equal(cliLocale({}, 'de-DE'), 'de')
  assert.equal(cliLocale({ LANG: 'en_US.UTF-8' }, 'de-DE'), 'en')
})

test('Befehl plenum data-dir: Datenordner für die Skripte zum Entfernen, auch ohne laufendes Plenum', async () => {
  const out = new PassThrough()
  let text = ''
  out.on('data', (c: Buffer) => (text += c.toString()))
  assert.equal(await runCli(['data-dir'], { env: {}, home: '/Users/u', variant: 'dev', platform: 'darwin', input: new PassThrough(), output: out }), 0)
  assert.equal(text, '/Users/u/Library/Application Support/Plenum (dev)\n')
})

test('Befehl plenum: Konto nach Adresse, Gastmandanten melden sich über das Hauptkonto an', () => {
  const accounts: ServerAccount[] = [
    { id: 'a1', label: 'Anna Berg', address: 'anna@example.com', status: 'ready' },
    { id: 'g1', label: 'Anna Berg (Partner GmbH)', address: 'anna@example.com', parentId: 'a1', status: 'login-required' },
    { id: 'b1', label: 'bob@example.com', address: 'bob@example.com', status: 'login-required' },
    { id: 'n1', label: 'Neues Konto', status: 'error' }
  ]
  assert.deepEqual(findAccounts(accounts, 'ANNA@example.com').map((a) => a.id), ['a1'])
  assert.deepEqual(findAccounts(accounts, 'example.com').map((a) => a.id), ['a1', 'g1', 'b1'])
  // Eine ganze Adresse trifft nur genau dieses Konto
  assert.deepEqual(findAccounts([...accounts, { id: 'c1', label: 'Anna', address: 'anna@example.com.au', status: 'ready' }], 'anna@example.com.au').map((a) => a.id), ['c1'])
  assert.deepEqual(findAccounts(accounts, 'bob@example.co'), [])
  assert.equal(signInHint(accounts[0]), undefined)
  assert.equal(signInHint(accounts[1]), undefined)
  assert.equal(signInHint(accounts[2]), 'plenum login bob@example.com')
  assert.equal(signInHint(accounts[3]), 'plenum login n1')
  assert.equal(looksLikeAddress('bob@example.com'), true)
  assert.equal(looksLikeAddress('bob'), false)
})

test('Befehl plenum: Stand von Plenum Sync als Zeile', () => {
  setLocale('en')
  const now = Date.UTC(2026, 11, 15, 12)
  assert.match(syncText(undefined), /Not available/)
  assert.match(syncText({ status: 'signed-out', storage: 'file' }), /plenum sync login/)
  assert.equal(syncText({ status: 'synced', email: 'anna@example.com', lastSyncedAt: now - 10_000, storage: 'file' }, now), 'anna@example.com – synced just now')
  assert.equal(syncText({ status: 'synced', email: 'anna@example.com', lastSyncedAt: now - 5 * 60_000, storage: 'keyring' }, now), 'anna@example.com – synced 5 min ago')
  assert.equal(syncText({ status: 'error', email: 'anna@example.com', error: 'kaputt', storage: 'file' }, now), 'anna@example.com – error: kaputt')
})

test('Geheimnisse: ohne Schlüsselbund als Klartext mit Vorsilbe, verschlüsselte Werte bleiben lesbar', () => {
  const encrypt = (s: string) => Buffer.from(`enc:${s}`).toString('base64')
  const decrypt = (s: string) => Buffer.from(s, 'base64').toString().replace(/^enc:/, '')
  assert.equal(sealed.seal('geheim', 'file', encrypt), 'plain:geheim')
  assert.equal(sealed.open('plain:geheim', decrypt), 'geheim')
  const enc = sealed.seal('geheim', 'keyring', encrypt)
  assert.doesNotMatch(enc, /geheim|:/)
  assert.equal(sealed.open(enc, decrypt), 'geheim')
})

// Headless-Client mit Plenum Sync und iCloud: wie signInFlow, dazu die Routen nur für den Socket
function headlessFlow() {
  remote = { status: 'ready', enabled: false, endpoint: ENDPOINT, foreign: false, answers: true, answering: false }
  const flow = signInFlow()
  const accounts = flow.deps.accounts()
  let sync: ServerSync = { status: 'signed-out', storage: 'file' }
  const icloud: ServerICloud[] = []
  const add = flow.deps.addAccount
  flow.deps.addAccount = (address) => {
    flow.calls.push(`address ${address ?? '-'}`)
    return add(address)
  }
  flow.deps.terminal = {
    sync: () => sync,
    requestCode: async (email) => {
      flow.calls.push(`code ${email}`)
      sync = { status: 'code-sent', pendingEmail: email, storage: 'file' }
    },
    verifyCode: async (email, code) => {
      flow.calls.push(`verify ${email} ${code}`)
      if (code !== '123456') throw new Error('Der Code stimmt nicht.')
      sync = { status: 'connecting', email, storage: 'file' }
      // Platzhalter von den anderen Geräten, danach abgeglichen
      setTimeout(() => {
        accounts.push({ id: 'p1', label: 'Bob Berg', address: 'bob@example.com', status: 'login-required' })
        icloud.push({ id: 'i1', appleId: 'carla@icloud.com', label: 'Carla', status: 'login-required', needsPassword: true })
        sync = { status: 'synced', email, lastSyncedAt: Date.now(), storage: 'file' }
      }, 1200)
    },
    cancelCode: () => void flow.calls.push('cancel-code'),
    signOutSync: async () => {
      flow.calls.push('sync-logout')
      sync = { status: 'signed-out', storage: 'file' }
    },
    icloud: () => icloud,
    setICloud: async (appleId, password) => {
      flow.calls.push(`icloud ${appleId} ${password}`)
      const c = icloud.find((x) => x.appleId === appleId)
      if (c) Object.assign(c, { needsPassword: undefined, status: 'ready' })
      return c?.id ?? 'i2'
    },
    mcpRemote: () => remote,
    setMcpRemote: async (on) => {
      flow.calls.push(`remote ${on ? 'on' : 'off'}`)
      remote = on ? withSecret(remote.secret ?? 'a'.repeat(43)) : { ...remote, enabled: false, answering: false }
      return remote
    },
    rotateMcpRemote: async () => {
      flow.calls.push('remote rotate')
      remote = withSecret('b'.repeat(43))
      return remote
    }
  }
  return flow
}

// MCP von überall im falschen Plenum: erst angemeldet und aus
const ENDPOINT = 'https://example.convex.site/mcp'
let remote: McpRemoteInfo
const withSecret = (secret: string): McpRemoteInfo => ({ ...remote, enabled: true, answering: true, foreign: false, secret, url: `${ENDPOINT}/${secret}` })

test('plenum sync login: Code per Mail im Terminal, falscher Code darf noch einmal, danach die wartenden Konten', async () => {
  const { deps, calls } = headlessFlow()
  await withServer(deps, async (cliDir) => {
    const env = { LANG: 'en_US.UTF-8', PLENUM_USER_DATA_DIR: cliDir }
    const input = new PassThrough()
    const output = new Collect()
    const errors = new Collect()
    const done = runCli(['sync', 'login', 'anna@example.com'], { env, home: '/x', variant: 'stable', input, output, errors })
    await until(() => output.text.includes('Code from the email: '), 'Frage nach dem Code')
    input.write('000000\n')
    await until(() => output.text.includes('Der Code stimmt nicht.'), 'Meldung zum falschen Code')
    input.write('123456\n')
    assert.equal(await done, 0, errors.text)
    assert.deepEqual(calls.filter((c) => /^(code|verify)/.test(c)), ['code anna@example.com', 'verify anna@example.com 000000', 'verify anna@example.com 123456'])
    assert.match(output.text, /Plenum sent a code to anna@example\.com/)
    assert.match(output.text, /anna@example\.com – synced just now/)
    assert.match(output.text, /stored as plain text in a file only your user can read/)
    assert.match(output.text, /These accounts still need to sign in here:\n {2}plenum login bob@example\.com\n {2}plenum icloud carla@icloud\.com/)

    // status zeigt Plenum Sync und wie die wartenden Konten angemeldet werden
    const status = new Collect()
    assert.equal(await runCli(['status'], { env, home: '/x', variant: 'stable', input: new PassThrough(), output: status }), 0)
    assert.match(status.text, /Bob Berg <bob@example\.com> – Sign-in required: plenum login bob@example\.com/)
    assert.match(status.text, /iCloud Carla – Password missing: plenum icloud carla@icloud\.com/)
    assert.match(status.text, /Plenum Sync\n {2}anna@example\.com – synced/)

    // Apple-ID bei „login“: Passwort verdeckt abfragen
    const icloudIn = new PassThrough()
    const icloudOut = new Collect()
    const icloudDone = runCli(['login', 'carla@icloud.com'], { env, home: '/x', variant: 'stable', input: icloudIn, output: icloudOut })
    await until(() => icloudOut.text.includes('App-specific password (hidden): '), 'Frage nach dem Passwort')
    icloudIn.write('abcd-efgh-ijkl-mnop\n')
    assert.equal(await icloudDone, 0)
    assert.ok(calls.includes('icloud carla@icloud.com abcd-efgh-ijkl-mnop'))
    assert.match(icloudOut.text, /carla@icloud\.com is connected\./)

    // iCloud-Konten lassen sich über den Socket entfernen
    const rmIn = new PassThrough()
    rmIn.write('y\n')
    const rmOut = new Collect()
    assert.equal(await runCli(['logout', 'carla@icloud.com'], { env, home: '/x', variant: 'stable', input: rmIn, output: rmOut }), 0, rmOut.text)
    assert.ok(calls.includes('remove i1'))

    // Abmelden behält die Konten
    const out = new Collect()
    assert.equal(await runCli(['sync', 'logout'], { env, home: '/x', variant: 'stable', input: new PassThrough(), output: out }), 0)
    assert.ok(calls.includes('sync-logout'))
    assert.match(out.text, /accounts stay on this machine/)
  })
})

test('plenum login <adresse>: neues Konto mit vorausgefüllter Adresse, Logout warnt bei Plenum Sync', async () => {
  const { deps, calls } = headlessFlow()
  await withServer(deps, async (cliDir) => {
    const env = { LANG: 'en_US.UTF-8', PLENUM_USER_DATA_DIR: cliDir }
    const input = new PassThrough()
    const output = new Collect()
    const errors = new Collect()
    const done = runCli(['login', 'new@example.com'], { env, home: '/x', variant: 'stable', input, output, errors })
    await until(() => output.text.includes('E-Mail: '), 'erste Anmeldeseite')
    // Ende der Eingabe bricht ab, das neue Konto geht wieder
    input.end()
    assert.equal(await done, 1)
    assert.match(output.text, /New account new@example\.com: starting the Microsoft sign-in/)
    assert.ok(calls.includes('address new@example.com'))
    assert.ok(calls.includes('remove n1'))
  })
  // Bei angemeldetem Plenum Sync sagt die Rückfrage, dass das Konto überall verschwindet
  const flow = headlessFlow()
  flow.deps.accounts().push({ id: 'a1', label: 'Anna Berg', address: 'anna@example.com', status: 'ready' })
  await flow.deps.terminal!.verifyCode('anna@example.com', '123456')
  await withServer(flow.deps, async (cliDir) => {
    const input = new PassThrough()
    const output = new Collect()
    input.write('n\n')
    assert.equal(await runCli(['logout', 'anna@example.com'], { env: { LANG: 'en_US.UTF-8', PLENUM_USER_DATA_DIR: cliDir }, home: '/x', variant: 'stable', input, output }), 1)
    assert.match(output.text, /also goes away on your other devices/)
    assert.ok(!flow.calls.includes('remove a1'))
  })
})

test('plenum mcp remote: an, Adresse, neue Adresse nur nach Rückfrage, aus', async () => {
  const { deps, calls } = headlessFlow()
  await withServer(deps, async (cliDir) => {
    const env = { LANG: 'en_US.UTF-8', PLENUM_USER_DATA_DIR: cliDir }
    const cli = async (args: string[], answer = '') => {
      const input = new PassThrough()
      if (answer) input.write(answer)
      const output = new Collect()
      const errors = new Collect()
      const code = await runCli(args, { env, home: '/x', variant: 'stable', input, output, errors })
      return { code, text: output.text, errors: errors.text }
    }
    let r = await cli(['mcp', 'remote'])
    assert.equal(r.code, 0)
    assert.match(r.text, /MCP from anywhere\n {2}Off\. Turn it on with "plenum mcp remote on"\./)
    r = await cli(['mcp', 'remote', 'url'])
    assert.equal(r.code, 1)
    assert.match(r.errors, /MCP from anywhere is off/)

    r = await cli(['mcp', 'remote', 'on'])
    assert.equal(r.code, 0)
    assert.match(r.text, /On\. This device answers requests\./)
    assert.match(r.text, new RegExp(`Custom connector\\):\\n {2}${ENDPOINT}/a{43}\\n`, 'i'))
    assert.match(r.text, new RegExp(`claude mcp add --transport http --scope user plenum-remote '${ENDPOINT}' --header 'Authorization: Bearer a{43}'`))
    r = await cli(['mcp', 'remote'])
    assert.match(r.text, /Show the address with "plenum mcp remote url"\./)
    assert.doesNotMatch(r.text, /a{43}/)

    // Neue Adresse: Nein bricht ab, Ja tauscht
    r = await cli(['mcp', 'remote', 'rotate'], 'n\n')
    assert.equal(r.code, 1)
    assert.ok(!calls.includes('remote rotate'))
    r = await cli(['mcp', 'remote', 'rotate'], 'y\n')
    assert.equal(r.code, 0)
    assert.match(r.text, new RegExp(`${ENDPOINT}/b{43}`))

    // Adresse von einem anderen Gerät: hier unbekannt
    remote = { ...remote, url: undefined, secret: undefined, foreign: true }
    r = await cli(['mcp', 'remote', 'url'])
    assert.equal(r.code, 1)
    assert.match(r.errors, /Another device created the address/)

    r = await cli(['mcp', 'remote', 'off'])
    assert.equal(r.code, 0)
    assert.match(r.text, /MCP from anywhere is off/)
    assert.deepEqual(calls.filter((c) => c.startsWith('remote')), ['remote on', 'remote rotate', 'remote off'])

    // Ohne Plenum Sync: klarer Hinweis
    remote = { ...remote, status: 'signed-out' }
    r = await cli(['mcp', 'remote', 'on'])
    assert.equal(r.code, 1)
    assert.match(r.errors, /Sign in to Plenum Sync for this: "plenum sync login"/)
  })
})

test('Seite am MCP-Server: kein Plenum Sync und kein iCloud, Adresse für neue Konten geprüft', async () => {
  const { deps } = signInFlow()
  const call = async (method: string, path: string, body?: unknown) => {
    let status = 0
    let text = ''
    const res = {
      headersSent: false,
      writeHead(s: number) {
        status = s
        this.headersSent = true
        return this
      },
      end(b?: unknown) {
        text = b === undefined ? '' : String(b)
      }
    } as unknown as ServerResponse
    const req = Object.assign(new PassThrough(), { method, url: path }) as unknown as IncomingMessage
    ;(req as unknown as PassThrough).end(body === undefined ? undefined : JSON.stringify(body))
    await handleServerPage(req, res, path, deps)
    return { status, text }
  }
  assert.notEqual((await call('GET', '/sync')).status, 200)
  assert.equal((await call('POST', '/sync/code', { email: 'anna@example.com' })).status, 404)
  assert.equal((await call('POST', '/icloud', { appleId: 'a@icloud.com', password: 'x' })).status, 404)
  assert.equal((await call('POST', '/add', { address: 'kein-mail' })).status, 400)
  assert.equal((await call('POST', '/add', { address: 'anna@example.com' })).status, 200)
})

test('Befehl plenum unter Windows: ohne Eingabe (NUL) aus der Konsole lesen, Pipe und Datei bleiben', () => {
  assert.equal(needsConsoleInput(undefined), true)
  assert.equal(needsConsoleInput({ isCharacterDevice: () => true }), true)
  assert.equal(needsConsoleInput({ isCharacterDevice: () => false }), false)
})

test('Anmeldeseite: autocomplete ist eine Liste, getrennt an Leerzeichen', () => {
  // Im Skript für die Seite muss der Backslash ankommen, sonst trennt split(/s+/) am Buchstaben s
  assert.match(fillScript('d', [], []), /\.split\(\/\\s\+\/\)/)
})

test('Befehl plenum unter Windows: nichts mit Inhalt an eine Pipe ohne Nachweis oder über eine neue Verbindung', async () => {
  const dir = shortDir()
  const seen: string[] = []
  const servers: Server[] = []
  // Antwortet mit dem Nachweis proof, schließt nach /state die Verbindung, wenn close gesetzt ist
  const serve = async (name: string, proof: string, close = false): Promise<string> => {
    const srv = createServer((req, res) => {
      let body = ''
      req.on('data', (c: Buffer) => (body += c.toString()))
      req.on('end', () => {
        seen.push(`${req.method} ${req.url} ${body}`.trim())
        res.writeHead(200, { 'content-type': 'application/json', 'x-plenum-proof': proof, ...(close ? { connection: 'close' } : {}) })
        res.end('{}')
      })
    })
    servers.push(srv)
    const path = join(dir, name)
    await new Promise<void>((r) => srv.listen(path, r))
    return path
  }
  const right = 'b'.repeat(32)
  try {
    // Fremder Server unter dem alten Namen: Das Passwort geht nicht hinaus
    await assert.rejects(new ServerClient(await serve('a', 'falsch'), right).json('POST', '/fill/x', { password: 'geheim' }), /Plenum/)
    assert.deepEqual(seen, ['GET /state'])
    // Nachweis kam, dann eine neue Verbindung: Die könnte schon woanders landen
    seen.length = 0
    await assert.rejects(new ServerClient(await serve('b', right, true), right).json('POST', '/fill/x', { password: 'geheim' }), /Plenum/)
    assert.deepEqual(seen, ['GET /state'])
    // Mit Nachweis: jede Anfrage mit Inhalt direkt nach einer Probe über dieselbe Verbindung
    seen.length = 0
    const client = new ServerClient(await serve('c', right), right)
    await client.json('POST', '/fill/x', { password: 'geheim' })
    await client.json('POST', '/fill/x', { password: 'geheim' })
    assert.deepEqual(seen, ['GET /state', 'POST /fill/x {"password":"geheim"}', 'GET /state', 'POST /fill/x {"password":"geheim"}'])
  } finally {
    for (const srv of servers) {
      srv.close()
      srv.closeAllConnections()
    }
    rmSync(dir, { recursive: true, force: true })
  }
})
