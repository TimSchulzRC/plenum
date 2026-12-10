// Befehl „plenum“ für den Servermodus (docs/server.md): Anmeldung im Terminal, Konten, Gastmandanten und die
// Adresse des MCP-Servers. Spricht mit dem laufenden Plenum über die Seite des Servers (server-page.ts) auf
// 127.0.0.1, Port und Schlüssel stehen in mcp.json im Datenordner. Läuft in Electron als Node (ELECTRON_RUN_AS_NODE),
// ohne Chromium, deshalb ohne Electron-Abhängigkeiten.
//
// „plenum serve“, „update“ und „uninstall“ erledigt das Startskript aus scripts/install-server.sh.
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface, type Interface } from 'node:readline'
import { resolveLocale, setLocale, t } from '@shared/i18n'
import { mcpCommand } from '@shared/mcp'
import type { AccountStatus, TenantInfo } from '@shared/types'
import { SERVER_PAGE_PREFIX, type ServerAccount, type SignInPage } from './server-page'
import { dataName, type AppVariant } from './variant'

const POLL = 350
// So lange muss eine Seite gleich bleiben, bevor das Terminal sie zeigt. Zwischenstände beim Wechsel fallen so weg.
const SETTLE = 2
// Nach dem Abschicken: so lange auf eine neue Seite warten, dann die alte noch einmal zeigen
const SUBMIT_WAIT = 10_000
const CONNECT_WAIT = 120_000
const OPEN_WAIT = 15_000

// Sprache aus der Umgebung wie bei anderen Programmen im Terminal
export function cliLocale(env: NodeJS.ProcessEnv): 'de' | 'en' {
  const tag = env.LC_ALL || env.LC_MESSAGES || env.LANG || ''
  return resolveLocale('system', tag && tag !== 'C' && tag !== 'POSIX' ? [tag.split('.')[0]] : [])
}

// Datenordner wie bei Electron (app.getPath('appData') + Name), PLENUM_USER_DATA_DIR wie in index.ts
export function dataDir(env: NodeJS.ProcessEnv, home: string, variant: AppVariant): string {
  const custom = env.PLENUM_USER_DATA_DIR || env.TE_USER_DATA_DIR
  if (custom) return custom
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), dataName(variant))
}

export interface Connection {
  port: number
  token: string
}

export function readConnection(file: string): Connection | undefined {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { port?: unknown; token?: unknown }
    if (typeof raw.port !== 'number' || !Number.isInteger(raw.port) || typeof raw.token !== 'string' || !/^[0-9a-f]{32,}$/.test(raw.token)) return undefined
    return { port: raw.port, token: raw.token }
  } catch {
    return undefined
  }
}

export function statusText(a: Pick<ServerAccount, 'status' | 'statusDetail'>): string {
  const texts: Record<AccountStatus, string> = {
    starting: t('Startet …'),
    'login-required': t('Anmeldung erforderlich'),
    connecting: t('Verbindet …'),
    ready: t('Verbunden'),
    error: t('Fehler')
  }
  return texts[a.status] + (a.status === 'error' && a.statusDetail ? ` – ${a.statusDetail}` : '')
}

// Konto zu einer Eingabe: ID oder Teil des Namens, ohne Groß- und Kleinschreibung
export function findAccounts(accounts: ServerAccount[], query: string): ServerAccount[] {
  const q = query.trim().toLowerCase()
  const exact = accounts.filter((a) => a.id === query.trim())
  if (exact.length) return exact
  return accounts.filter((a) => a.label.toLowerCase().includes(q))
}

// Auswahl wie „1, 3“ oder „a“ (alle). Ungültige Nummern fallen weg.
export function parseSelection(input: string, count: number): number[] {
  const s = input.trim().toLowerCase()
  if (!s) return []
  if (s === 'a' || s === 'alle' || s === 'all') return Array.from({ length: count }, (_, i) => i)
  const picked = new Set<number>()
  for (const part of s.split(/[\s,]+/)) {
    const n = Number(part)
    if (Number.isInteger(n) && n >= 1 && n <= count) picked.add(n - 1)
  }
  return [...picked].sort((a, b) => a - b)
}

export function isYes(input: string, fallback: boolean): boolean {
  const s = input.trim().toLowerCase()
  if (!s) return fallback
  return ['j', 'ja', 'y', 'yes'].includes(s)
}

// Text der Anmeldeseite fürs Terminal. Knöpfe ohne Felder stehen nummeriert darunter.
export function renderPage(page: SignInPage): string[] {
  const lines = ['', `── ${page.host || t('Anmeldung')} ──`]
  for (const l of page.text) lines.push(`  ${l}`)
  return lines
}

// Weitere Möglichkeiten: alle Knöpfe außer dem, der das Formular abschickt, wenn es Felder gibt
export function otherActions(page: SignInPage): SignInPage['actions'] {
  const primary = submitAction(page)
  return page.actions.filter((a) => a !== primary)
}

// Knopf, der das Formular abschickt: nur wenn es genau einen gibt, sonst Enter
export function submitAction(page: SignInPage): SignInPage['actions'][number] | undefined {
  if (!page.fields.length) return undefined
  const primary = page.actions.filter((a) => a.primary)
  return primary.length === 1 ? primary[0] : undefined
}

export function helpText(): string {
  const account = t('[konto]')
  const rows: [string, string][] = [
    ['plenum status', t('Dienst, Konten und MCP-Adresse zeigen')],
    [`plenum login ${account}`, t('Microsoft-Konto hinzufügen oder neu anmelden, im Terminal')],
    [`plenum tenants ${account}`, t('Gastmandanten eines Kontos hinzufügen')],
    [`plenum logout ${account}`, t('Konto mit seiner Anmeldung von diesem Server entfernen')],
    ['plenum mcp', t('Befehle zeigen, die den MCP-Server bei Claude Code und Codex eintragen')],
    ['plenum update', t('Neueste Version installieren')],
    ['plenum uninstall', t('Plenum von diesem Server entfernen')],
    ['plenum serve', t('Im Vordergrund starten (sonst läuft Plenum als Dienst)')]
  ]
  const width = Math.max(...rows.map(([c]) => c.length)) + 2
  return [t('Plenum-Server: MCP-Server für Agenten auf diesem Rechner, ohne Fenster.'), '', t('Befehle:'), ...rows.map(([c, d]) => `  ${c.padEnd(width)}${d}`)].join('\n')
}

class CliError extends Error {}

interface Response {
  status: number
  body: unknown
}

// Spricht mit der Seite des Servers. Der Schlüssel steht im Pfad wie im Browser.
export class ServerClient {
  private readonly conn: Connection

  constructor(conn: Connection) {
    this.conn = conn
  }

  call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response> {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: this.conn.port,
          method,
          path: `/${SERVER_PAGE_PREFIX}/${this.conn.token}${path}`,
          headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {},
          timeout: 30_000
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8')
            let parsed: unknown = text
            if (res.headers['content-type']?.includes('json')) {
              try {
                parsed = JSON.parse(text)
              } catch {
                parsed = text
              }
            }
            resolve({ status: res.statusCode ?? 0, body: parsed })
          })
        }
      )
      req.on('timeout', () => req.destroy(new Error('timeout')))
      req.on('error', (e: NodeJS.ErrnoException) => {
        if (e.code === 'ECONNREFUSED') reject(new CliError(t('Plenum läuft nicht. Starte den Dienst mit „systemctl --user start plenum“ oder im Vordergrund mit „plenum serve“.')))
        else reject(new CliError(t('Keine Verbindung zu Plenum ({error}).', { error: e.message })))
      })
      req.end(data)
    })
  }

  async json<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const res = await this.call(method, path, body)
    if (res.status === 404 && path === '/state') throw new CliError(t('Plenum läuft, aber nicht im Servermodus.'))
    if (res.status < 200 || res.status >= 300) throw new CliError(t('Fehlgeschlagen: {error}', { error: typeof res.body === 'string' && res.body ? res.body : String(res.status) }))
    return res.body as T
  }

  state(): Promise<{ accounts: ServerAccount[]; mcp: { url: string; claude: string; codex: string } | null }> {
    return this.json('GET', '/state')
  }
}

// Eingaben im Terminal. Ein Interface für die ganze Sitzung, damit nichts aus einer Pipe verloren geht.
// Verdeckte Eingaben zeigen keine Zeichen, wie bei sudo. Das geht nur mit dem alten readline: Das aus
// readline/promises gibt nicht über _writeToOutput aus.
export class Terminal {
  private readonly rl: Interface
  private readonly output: NodeJS.WritableStream
  private muted = false
  private closing = false
  private closed = false
  private pending = false
  // Strg+C oder Ende der Eingabe. Ohne eigene Behandlung endet das Programm.
  onInterrupt?: () => void

  constructor(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout) {
    this.output = output
    this.rl = createInterface({ input, output, terminal: !!(input as NodeJS.ReadStream).isTTY, historySize: 0 })
    const rl = this.rl as unknown as { _writeToOutput(s: string): void }
    const write = rl._writeToOutput.bind(rl)
    rl._writeToOutput = (s: string) => {
      if (!this.muted || s === '\r\n' || s === '\n') write(s)
    }
    const stop = () => {
      if (this.onInterrupt) this.onInterrupt()
      else process.exit(130)
    }
    this.rl.on('SIGINT', stop)
    // Ende der Eingabe: nur ein Abbruch, wenn gerade eine Frage offen ist oder eine Anmeldung läuft
    this.rl.on('close', () => {
      this.closed = true
      if (!this.closing && (this.pending || this.onInterrupt)) stop()
    })
  }

  print(...lines: string[]): void {
    for (const l of lines) this.output.write(`${l}\n`)
  }

  ask(query: string, opts: { secret?: boolean; signal?: AbortSignal } = {}): Promise<string> {
    return new Promise((resolve, reject) => {
      const { signal } = opts
      if (this.closed) return reject(new CliError(t('Keine Eingabe mehr, abgebrochen.')))
      if (signal?.aborted) return reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      const onAbort = () => {
        this.muted = false
        this.pending = false
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.pending = true
      this.rl.question(query, signal ? { signal } : {}, (answer) => {
        signal?.removeEventListener('abort', onAbort)
        this.muted = false
        this.pending = false
        resolve(answer)
      })
      // Erst nach der Ausgabe der Frage stumm schalten
      this.muted = !!opts.secret
    })
  }

  close(): void {
    this.closing = true
    this.onInterrupt = undefined
    this.rl.close()
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// Seite lesen, bis sie sich SETTLE Abfragen lang nicht ändert. undefined: kein Anmeldefenster mehr offen.
async function settledPage(client: ServerClient, id: string, signal?: AbortSignal): Promise<SignInPage | undefined> {
  let last: SignInPage | undefined
  let same = 0
  for (;;) {
    if (signal?.aborted) return last
    const res = await client.call('GET', `/form/${id}`)
    if (res.status === 204) return undefined
    if (res.status !== 200) throw new CliError(t('Fehlgeschlagen: {error}', { error: String(res.body || res.status) }))
    const page = res.body as SignInPage
    if (!page.busy && last && page.seq === last.seq) same++
    else same = 0
    if (!page.busy) last = page
    if (last && same >= SETTLE - 1) return last
    await sleep(POLL)
  }
}

// Wartet, bis die Seite eine andere Nummer hat als seq oder das Fenster zu ist. afterSubmit: Auch eine Seite, die
// erst lädt und danach gleich aussieht (dieselbe Fehlermeldung noch einmal), gilt als neu.
async function pageChange(client: ServerClient, id: string, seq: number, signal: AbortSignal, opts: { timeout?: number; afterSubmit?: boolean } = {}): Promise<'changed' | 'closed' | 'timeout'> {
  const end = opts.timeout ? Date.now() + opts.timeout : Infinity
  let sawBusy = false
  while (!signal.aborted) {
    const res = await client.call('GET', `/form/${id}`)
    if (res.status === 204) return 'closed'
    const page = res.body as SignInPage
    if (res.status === 200 && page.busy) sawBusy = true
    if (res.status === 200 && !page.busy && (page.seq !== seq || (opts.afterSubmit && sawBusy))) return 'changed'
    if (Date.now() > end) return 'timeout'
    await sleep(POLL)
  }
  return 'timeout'
}

type Answer = { fields: Record<string, string>; action?: string } | undefined

// Fragt die Felder einer Seite ab. Ein leeres Feld zeigt die weiteren Möglichkeiten.
async function answerFields(term: Terminal, page: SignInPage, signal: AbortSignal): Promise<Answer> {
  const others = otherActions(page)
  if (others.length) term.print(`  (${t('Leer lassen für weitere Möglichkeiten')})`)
  const fields: Record<string, string> = {}
  for (const f of page.fields) {
    const label = f.label || t('Eingabe')
    const prompt = f.secret ? `${label} (${t('verdeckt')}): ` : f.value ? `${label} [${f.value}]: ` : `${label}: `
    const value = await term.ask(prompt, { secret: f.secret, signal })
    if (value) {
      fields[f.ref] = value
      continue
    }
    if (f.value) continue
    const action = await chooseAction(term, others, signal, false)
    if (action) return { fields: {}, action }
    return answerFields(term, page, signal)
  }
  return { fields, action: submitAction(page)?.ref }
}

// waiting: Die Seite wartet auf etwas anderes (Authenticator-App), Enter heißt weiter warten
async function chooseAction(term: Terminal, actions: SignInPage['actions'], signal: AbortSignal, waiting: boolean): Promise<string | undefined> {
  if (!actions.length) return undefined
  term.print(...actions.map((a, i) => `  ${i + 1}) ${a.label}`))
  const prompt = waiting ? t('Nummer wählen oder warten: ') : t('Nummer wählen, Enter für zurück: ')
  for (;;) {
    const input = await term.ask(prompt, { signal })
    if (!input.trim()) return undefined
    const n = Number(input.trim())
    if (Number.isInteger(n) && n >= 1 && n <= actions.length) return actions[n - 1].ref
  }
}

async function waitForAccount(term: Terminal, client: ServerClient, id: string): Promise<ServerAccount | undefined> {
  const end = Date.now() + CONNECT_WAIT
  let said = false
  for (;;) {
    const a = (await client.state()).accounts.find((x) => x.id === id)
    if (!a || a.status === 'ready' || a.status === 'error' || a.status === 'login-required' || a.screen) return a
    if (!said) {
      term.print('', t('Angemeldet. Plenum verbindet das Konto …'))
      said = true
    }
    if (Date.now() > end) return a
    await sleep(1000)
  }
}

// Führt durch die Anmeldeseite, bis das Fenster zu ist. true: Microsoft hat angemeldet.
async function signInLoop(term: Terminal, client: ServerClient, id: string): Promise<boolean> {
  const opened = Date.now()
  let shown = -1
  for (;;) {
    const page = await settledPage(client, id)
    if (!page) {
      const a = (await client.state()).accounts.find((x) => x.id === id)
      // Gleich nach dem Hinzufügen ist das Fenster noch nicht offen
      if (a?.status === 'login-required' && !a.screen && Date.now() - opened < OPEN_WAIT) {
        await sleep(POLL)
        continue
      }
      const done = await waitForAccount(term, client, id)
      if (done?.status === 'ready') {
        term.print(t('{name} ist verbunden.', { name: done.label }))
        return true
      }
      if (done?.screen) continue
      term.print(done?.status === 'error' ? t('Die Anmeldung ist fehlgeschlagen: {error}', { error: done.statusDetail ?? '' }) : t('Die Anmeldung wurde nicht abgeschlossen.'))
      return false
    }
    if (page.seq !== shown) term.print(...renderPage(page))
    shown = page.seq
    // Ändert sich die Seite, während das Terminal fragt (Fehlermeldung, Authenticator bestätigt), endet die Frage
    // und die neue Seite erscheint
    const ctl = new AbortController()
    const change = pageChange(client, id, page.seq, ctl.signal)
      .catch(() => undefined)
      .then(() => ctl.abort())
    let answer: Answer
    try {
      if (page.fields.length) {
        answer = await answerFields(term, page, ctl.signal)
      } else if (page.actions.length) {
        const action = await chooseAction(term, page.actions, ctl.signal, true)
        answer = action ? { fields: {}, action } : undefined
      } else {
        term.print(`  ${t('Warte auf Microsoft …')}`)
        await change
        answer = undefined
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') throw e
      term.print('')
      answer = undefined
    } finally {
      ctl.abort()
      await change
    }
    if (!answer) continue
    const res = await client.call('POST', `/form/${id}`, { seq: page.seq, fields: answer.fields, action: answer.action })
    if (res.status === 409) {
      term.print(`  ${t('Die Seite hat sich geändert.')}`)
      shown = -1
      continue
    }
    if (res.status === 404) continue
    if (res.status !== 200) throw new CliError(t('Fehlgeschlagen: {error}', { error: String(res.body || res.status) }))
    const after = await pageChange(client, id, page.seq, new AbortController().signal, { timeout: SUBMIT_WAIT, afterSubmit: true })
    // Dieselbe Seite noch einmal (Fehlermeldung wiederholt) oder nichts passiert: noch einmal zeigen
    if (after !== 'closed') shown = -1
  }
}

async function chooseAccount(term: Terminal, accounts: ServerAccount[], query: string | undefined, filter: (a: ServerAccount) => boolean): Promise<ServerAccount | undefined> {
  const candidates = (query ? findAccounts(accounts, query) : accounts).filter(filter)
  if (query && !candidates.length) throw new CliError(t('Kein Konto passt zu „{query}“.', { query }))
  if (candidates.length <= 1) return candidates[0]
  term.print(...candidates.map((a, i) => `  ${i + 1}) ${a.label}`))
  for (;;) {
    const input = (await term.ask(t('Welches Konto? '))).trim()
    if (!input) return undefined
    const n = Number(input)
    if (Number.isInteger(n) && n >= 1 && n <= candidates.length) return candidates[n - 1]
  }
}

async function cmdStatus(term: Terminal, client: ServerClient, conn: Connection): Promise<number> {
  const state = await client.state()
  term.print(t('Plenum-Server läuft auf Port {port}.', { port: conn.port }), '', t('Konten'))
  const mains = state.accounts.filter((a) => !a.parentId)
  if (!mains.length) term.print(`  ${t('Noch kein Konto. Melde dich mit „plenum login“ an.')}`)
  for (const a of mains) {
    term.print(`  ${a.label} – ${statusText(a)}`)
    for (const g of state.accounts.filter((x) => x.parentId === a.id)) term.print(`    ${g.label} – ${statusText(g)}`)
  }
  printMcp(term, state.mcp)
  return 0
}

function printMcp(term: Terminal, mcp: { url: string; claude: string; codex: string } | null): void {
  term.print('', t('MCP-Server'))
  if (!mcp) return term.print(`  ${t('Der MCP-Server läuft nicht.')}`)
  term.print(`  ${mcp.url}`, '', t('Für Claude Code:'), `  ${mcp.claude}`, t('Für Codex:'), `  ${mcp.codex}`)
}

async function cmdLogin(term: Terminal, client: ServerClient, query: string | undefined): Promise<number> {
  const { accounts } = await client.state()
  let id: string | undefined
  let fresh = false
  if (query) {
    const a = await chooseAccount(term, accounts, query, () => true)
    if (!a) return 1
    id = a.id
  } else {
    const waiting = accounts.filter((a) => a.status === 'login-required' || a.status === 'error')
    for (const a of waiting) {
      if (isYes(await term.ask(`${t('„{name}“ braucht eine neue Anmeldung. Jetzt anmelden?', { name: a.label })} ${t('[J/n]')} `), true)) {
        id = a.id
        break
      }
    }
  }
  if (id) {
    await client.json('POST', `/sign-in/${id}`, {})
  } else {
    term.print(t('Neues Konto: Die Anmeldung bei Microsoft startet …'))
    id = (await client.json<{ id: string }>('POST', '/add', {})).id
    fresh = true
  }
  const accountId = id
  // Strg+C: Anmeldung abbrechen, ein neues Konto ohne Anmeldung wieder entfernen
  let interrupted = false
  term.onInterrupt = () => {
    if (interrupted) return
    interrupted = true
    term.print('', t('Anmeldung abgebrochen.'))
    void client
      .call('POST', `/cancel/${accountId}`, {})
      .then(() => (fresh ? client.call('POST', `/remove/${accountId}`, {}) : undefined))
      .catch(() => undefined)
      .finally(() => process.exit(130))
  }
  const ok = await signInLoop(term, client, accountId)
  term.onInterrupt = undefined
  if (!ok) return 1
  const a = (await client.state()).accounts.find((x) => x.id === accountId)
  if (a && !a.parentId) {
    try {
      await offerTenants(term, client, a)
    } catch (e) {
      if (!(e instanceof CliError)) throw e
      term.print(e.message)
    }
  }
  term.print('', t('Agenten erreichen Plenum über den MCP-Server, „plenum mcp“ zeigt die Befehle dafür.'))
  return 0
}

async function offerTenants(term: Terminal, client: ServerClient, account: ServerAccount): Promise<void> {
  const [tenants, state] = await Promise.all([client.json<TenantInfo[]>('GET', `/tenants/${account.id}`), client.state()])
  const known = new Set(state.accounts.filter((x) => x.parentId === account.id).map((x) => x.tenantId?.toLowerCase()))
  const guests = tenants.filter((x) => x.guest && !known.has(x.tenantId.toLowerCase()))
  if (!guests.length) return
  term.print('', t('Gastmandanten von {name}:', { name: account.label }), ...guests.map((g, i) => `  ${i + 1}) ${g.tenantName || g.tenantId}`))
  const picked = parseSelection(await term.ask(t('Welche hinzufügen? Nummern mit Komma, „a“ für alle, Enter für keine: ')), guests.length)
  for (const i of picked) {
    await client.json('POST', `/tenant/${account.id}`, { tenantId: guests[i].tenantId })
    term.print(`  ${t('{name} hinzugefügt.', { name: guests[i].tenantName || guests[i].tenantId })}`)
  }
}

async function cmdTenants(term: Terminal, client: ServerClient, query: string | undefined): Promise<number> {
  const { accounts } = await client.state()
  const a = await chooseAccount(term, accounts, query, (x) => !x.parentId && x.status === 'ready')
  if (!a) {
    term.print(t('Kein angemeldetes Konto. Melde dich zuerst mit „plenum login“ an.'))
    return 1
  }
  await offerTenants(term, client, a)
  return 0
}

async function cmdLogout(term: Terminal, client: ServerClient, query: string | undefined): Promise<number> {
  const { accounts } = await client.state()
  if (!accounts.length) {
    term.print(t('Noch kein Konto. Melde dich mit „plenum login“ an.'))
    return 0
  }
  const a = await chooseAccount(term, accounts, query, () => true)
  if (!a) return 1
  const confirm = t('„{name}“ entfernen? Die Anmeldung auf diesem Server wird gelöscht, Gastmandanten des Kontos auch.', { name: a.label })
  if (!isYes(await term.ask(`${confirm} ${t('[j/N]')} `), false)) return 1
  await client.json('POST', `/remove/${a.id}`, {})
  term.print(t('Entfernt.'))
  return 0
}

export interface CliEnv {
  env: NodeJS.ProcessEnv
  home: string
  variant: AppVariant
  // Für Tests, sonst das Terminal
  input?: NodeJS.ReadableStream
  output?: NodeJS.WritableStream
  errors?: NodeJS.WritableStream
}

export async function runCli(argv: string[], ctx: CliEnv): Promise<number> {
  setLocale(cliLocale(ctx.env))
  const out = ctx.output ?? process.stdout
  const errors = ctx.errors ?? process.stderr
  const [command = 'status', arg] = argv
  if (['help', '--help', '-h'].includes(command)) {
    out.write(`${helpText()}\n`)
    return 0
  }
  if (['serve', 'update', 'uninstall'].includes(command)) {
    errors.write(`${t('„plenum {command}“ gibt es nur mit dem Befehl aus der Installation (scripts/install-server.sh).', { command })}\n`)
    return 2
  }
  const handlers: Record<string, true> = { status: true, login: true, tenants: true, logout: true, mcp: true }
  if (!handlers[command]) {
    errors.write(`${t('Unbekannter Befehl: {command}', { command })}\n\n${helpText()}\n`)
    return 2
  }
  const file = join(dataDir(ctx.env, ctx.home, ctx.variant), 'mcp.json')
  const conn = readConnection(file)
  if (!conn) {
    errors.write(`${t('Plenum hat noch keinen MCP-Server eingerichtet ({file} fehlt). Läuft der Dienst? „systemctl --user status plenum“ zeigt es.', { file })}\n`)
    return 1
  }
  const client = new ServerClient(conn)
  const term = new Terminal(ctx.input, out)
  try {
    switch (command) {
      case 'status':
        return await cmdStatus(term, client, conn)
      case 'login':
        return await cmdLogin(term, client, arg)
      case 'tenants':
        return await cmdTenants(term, client, arg)
      case 'logout':
        return await cmdLogout(term, client, arg)
      default:
        printMcp(term, (await client.state()).mcp)
        return 0
    }
  } catch (e) {
    if (e instanceof CliError) {
      errors.write(`${e.message}\n`)
      return 1
    }
    throw e
  } finally {
    term.close()
  }
}

export function defaultCliEnv(variant: AppVariant): CliEnv {
  return { env: process.env, home: homedir(), variant }
}
