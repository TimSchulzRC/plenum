import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request } from 'node:http'
import { displayProblem, modeFeatures, serverModeRequested } from '../src/main/server-mode.ts'
import { handleServerPage, parseScreenInput, SERVER_PAGE_PREFIX, type ScreenInput, type ServerAccount, type ServerPageDeps } from '../src/main/server-page.ts'
import { McpProtocol } from '../src/main/mcp/protocol.ts'
import { McpServer } from '../src/main/mcp/server.ts'

test('Headless-Client: per --headless oder PLENUM_HEADLESS=1', () => {
  assert.equal(serverModeRequested(['/opt/Plenum/plenum', '--headless'], {}), true)
  assert.equal(serverModeRequested(['/opt/Plenum/plenum'], { PLENUM_HEADLESS: '1' }), true)
  assert.equal(serverModeRequested(['/opt/Plenum/plenum', '--server'], { PLENUM_HEADLESS: '0' }), false)
})

test('Servermodus: still gegenüber Teams, ohne Fenster; sonst alles wie bisher', () => {
  assert.deepEqual(modeFeatures(true), { ui: false, presence: false, calls: false, notifications: false, updates: false, agent: false, autoSignIn: false })
  assert.ok(Object.values(modeFeatures(false)).every(Boolean))
})

test('Servermodus: Hinweis nur ohne Bildschirm und ohne Headless-Plattform unter Linux', () => {
  assert.match(displayProblem('linux', '', {})!, /--headless --ozone-platform=headless/)
  assert.equal(displayProblem('linux', 'headless', {}), undefined)
  assert.equal(displayProblem('linux', '', { DISPLAY: ':99' }), undefined)
  assert.equal(displayProblem('linux', '', { WAYLAND_DISPLAY: 'wayland-0' }), undefined)
  assert.equal(displayProblem('darwin', '', {}), undefined)
  assert.equal(displayProblem('win32', '', {}), undefined)
})

test('Eingaben für das Anmeldefenster: nur bekannte Arten und Tasten', () => {
  assert.deepEqual(parseScreenInput({ type: 'click', x: 10.4, y: 20.6 }), { type: 'click', x: 10, y: 21 })
  assert.deepEqual(parseScreenInput({ type: 'key', key: 'Enter' }), { type: 'key', key: 'Enter', shift: false, ctrl: false })
  assert.deepEqual(parseScreenInput({ type: 'key', key: 'a', ctrl: true }), { type: 'key', key: 'a', shift: false, ctrl: true })
  assert.deepEqual(parseScreenInput({ type: 'text', text: 'anna@example.com' }), { type: 'text', text: 'anna@example.com' })
  for (const bad of [{ type: 'key', key: 'F12' }, { type: 'click', x: 'a', y: 1 }, { type: 'text', text: '' }, { type: 'eval', code: '1' }, null]) {
    assert.throws(() => parseScreenInput(bad))
  }
})

function fakeDeps() {
  const inputs: { id: string; ev: ScreenInput }[] = []
  const calls: string[] = []
  const accounts: ServerAccount[] = [
    { id: 'main1', label: 'Anna Berg', status: 'ready', tenantId: '11111111-1111-1111-1111-111111111111' },
    { id: 'new1', label: 'Neues Konto', status: 'login-required', screen: { seq: 3 } }
  ]
  const deps: ServerPageDeps = {
    accounts: () => accounts,
    addAccount: () => {
      calls.push('add')
      return 'acct2'
    },
    signIn: (id) => void calls.push(`sign-in ${id}`),
    cancelSignIn: (id) => void calls.push(`cancel ${id}`),
    removeAccount: async (id) => void calls.push(`remove ${id}`),
    abandonSignIn: (id) => {
      calls.push(`abandon ${id}`)
      return 'removed'
    },
    tenants: async () => [
      { tenantId: '22222222-2222-2222-2222-222222222222', tenantName: 'Partner GmbH', guest: true, current: false, hidden: false },
      { tenantId: '11111111-1111-1111-1111-111111111111', tenantName: 'Eigener Mandant', guest: false, current: true, hidden: false }
    ],
    addTenant: (id, tenantId, name) => {
      calls.push(`tenant ${id} ${tenantId} ${name}`)
      return 'guest1'
    },
    frame: (id) => (id === 'new1' ? { seq: 3, jpeg: Buffer.from([0xff, 0xd8, 0xff]) } : undefined),
    input: (id, ev) => void inputs.push({ id, ev }),
    form: () => undefined,
    fill: () => 'gone',
    mcp: () => ({ name: 'plenum', url: 'http://127.0.0.1:1/mcp/abc', running: true })
  }
  return { deps, inputs, calls }
}

// fetch setzt den Host-Kopf selbst, für die Host-Prüfung braucht es http.request
function rawGet(url: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers: { host } }, (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('error', reject)
    req.end()
  })
}

test('Seite des Servers: Schlüssel, Host, Konten, Bild, Eingaben, Gastmandanten', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plenum-server-'))
  const { deps, inputs, calls } = fakeDeps()
  const protocol = new McpProtocol({ name: 'plenum', title: 'Plenum', version: '0', instructions: '' }, [])
  // Servermodus mit demselben Datenordner wie die App: Ihr Schalter „aus“ bleibt gespeichert
  writeFileSync(join(dir, 'mcp.json'), JSON.stringify({ enabled: false, port: 0 }))
  const srv = new McpServer({ file: join(dir, 'mcp.json'), defaultPort: 0, name: 'plenum', protocol, page: { prefix: SERVER_PAGE_PREFIX, handle: (req, res, rest) => handleServerPage(req, res, rest, deps) }, alwaysOn: true })
  try {
    await srv.start()
    const info = srv.info()
    assert.ok(info.running)
    assert.equal(JSON.parse(readFileSync(join(dir, 'mcp.json'), 'utf8')).enabled, false)
    const base = info.url!.replace('/mcp/', `/${SERVER_PAGE_PREFIX}/`)
    const origin = new URL(base).origin
    const post = (path: string, body: unknown = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) })

    // Ohne den richtigen Schlüssel gibt es die Seite nicht
    assert.equal((await fetch(`${origin}/${SERVER_PAGE_PREFIX}/falsch/`)).status, 404)
    assert.equal((await fetch(`${origin}/${SERVER_PAGE_PREFIX}/`)).status, 404)
    assert.equal(await rawGet(`${base}/`, 'plenum.example:80'), 403)
    assert.equal((await post('/add')).status, 200)
    assert.equal((await fetch(base + '/add', { method: 'POST', headers: { origin: 'https://evil.example' } })).status, 403)

    const page = await fetch(`${base}/`)
    assert.equal(page.status, 200)
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
    assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'/)
    assert.match(await page.text(), /<title>Plenum ohne Fenster<\/title>/)

    const state = (await (await fetch(`${base}/state`)).json()) as { accounts: ServerAccount[]; mcp: { url: string; claude: string } }
    assert.deepEqual(
      state.accounts.map((a) => a.id),
      ['main1', 'new1']
    )
    assert.equal(state.mcp.claude, "claude mcp add --transport http --scope user plenum 'http://127.0.0.1:1/mcp/abc'")

    // Bild nur, wenn es ein neueres gibt
    const frame = await fetch(`${base}/frame/new1?after=-1`)
    assert.equal(frame.status, 200)
    assert.equal(frame.headers.get('content-type'), 'image/jpeg')
    assert.equal(frame.headers.get('x-seq'), '3')
    assert.equal((await fetch(`${base}/frame/new1?after=3`)).status, 204)
    assert.equal((await fetch(`${base}/frame/unbekannt`)).status, 404)

    assert.equal((await post('/input/new1', { type: 'text', text: 'anna@example.com' })).status, 200)
    assert.equal((await post('/input/new1', { type: 'key', key: 'F12' })).status, 400)
    assert.equal((await post('/input/unbekannt', { type: 'text', text: 'x' })).status, 404)
    assert.deepEqual(inputs, [{ id: 'new1', ev: { type: 'text', text: 'anna@example.com' } }])

    assert.equal((await post('/sign-in/new1')).status, 200)
    assert.equal((await post('/cancel/new1')).status, 200)
    assert.equal((await post('/remove/new1')).status, 200)

    // Gastmandanten: nur aus der Liste des Kontos
    const tenants = (await (await fetch(`${base}/tenants/main1`)).json()) as { tenantId: string }[]
    assert.equal(tenants.length, 2)
    assert.equal((await post('/tenant/main1', { tenantId: '33333333-3333-3333-3333-333333333333' })).status, 404)
    assert.equal((await post('/tenant/main1', { tenantId: 'kein-mandant' })).status, 400)
    const added = await post('/tenant/main1', { tenantId: '22222222-2222-2222-2222-222222222222' })
    assert.deepEqual(await added.json(), { id: 'guest1' })
    assert.deepEqual(calls, ['add', 'sign-in new1', 'cancel new1', 'remove new1', 'tenant main1 22222222-2222-2222-2222-222222222222 Partner GmbH'])

    assert.equal((await fetch(`${base}/state`, { method: 'DELETE', headers: { origin } })).status, 405)

    // Ein neuer Schlüssel sperrt auch die Seite
    const fresh = await srv.resetToken()
    assert.equal((await fetch(`${base}/state`)).status, 404)
    assert.equal((await fetch(`${fresh.url!.replace('/mcp/', `/${SERVER_PAGE_PREFIX}/`)}/state`)).status, 200)
  } finally {
    await srv.setEnabled(false)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('MCP-Server ohne Seite: /server/… gibt es nicht', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plenum-server-'))
  const protocol = new McpProtocol({ name: 'plenum', title: 'Plenum', version: '0', instructions: '' }, [])
  const srv = new McpServer({ file: join(dir, 'mcp.json'), defaultPort: 0, name: 'plenum', protocol })
  try {
    const info = await srv.setEnabled(true)
    assert.equal((await fetch(`${info.url!.replace('/mcp/', `/${SERVER_PAGE_PREFIX}/`)}/`)).status, 404)
  } finally {
    await srv.setEnabled(false)
    rmSync(dir, { recursive: true, force: true })
  }
})
