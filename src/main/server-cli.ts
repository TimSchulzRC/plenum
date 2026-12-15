// Befehl „plenum“ für den Servermodus (docs/headless.md): Anmeldung im Terminal, Konten, Gastmandanten und die
// Adresse des MCP-Servers. Spricht mit dem laufenden Plenum über die Routen der Seite des Servers (server-page.ts)
// auf einem Unix-Socket im Datenordner (cli-socket.ts). Läuft in Electron als Node (ELECTRON_RUN_AS_NODE), ohne
// Chromium, deshalb ohne Electron-Abhängigkeiten.
//
// „plenum serve“, „update“ und „uninstall“ erledigt das Startskript aus scripts/install-server.sh.
import { request } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface, type Interface } from 'node:readline'
import { resolveLocale, setLocale, t } from '@shared/i18n'
import { mcpCommand } from '@shared/mcp'
import type { AccountStatus, TenantInfo } from '@shared/types'
import { cliSocketPath, MAX_SOCKET_PATH } from './cli-socket'
import type { AbandonResult, ServerAccount, SignInPage } from './server-page'
import { dataName, type AppVariant } from './variant'

const POLL = 350
// So lange muss eine Seite gleich bleiben, bevor das Terminal sie zeigt. Zwischenstände beim Wechsel fallen so weg.
const SETTLE = 2
// Nach dem Abschicken: so lange auf eine neue Seite warten, dann die alte noch einmal zeigen
const SUBMIT_WAIT = 10_000
const CONNECT_WAIT = 120_000
const OPEN_WAIT = 15_000
// Länger lädt keine Anmeldeseite
const BUSY_MAX = 60_000
// So lange wartet eine Seite ohne Felder und Knöpfe auf Microsoft, dann bricht die Anmeldung ab
const WAIT_MAX = 10 * 60_000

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
    ['plenum status', t('Dienst, Konten und Port des MCP-Servers zeigen')],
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

const abortError = (): Error => Object.assign(new Error('aborted'), { name: 'AbortError' })
const notRunning = (): CliError => new CliError(t('Plenum läuft nicht. Starte den Dienst mit „systemctl --user start plenum“ oder im Vordergrund mit „plenum serve“.'))

interface Response {
  status: number
  body: unknown
}

// Spricht mit der Seite des Servers über den Unix-Socket im Datenordner (cli-socket.ts), ohne Schlüssel
export class ServerClient {
  private readonly socket: string

  constructor(socket: string) {
    this.socket = socket
  }

  call(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    return new Promise((resolve, reject) => {
      let settled = false
      const fail = (e: Error) => {
        if (settled) return
        settled = true
        reject(e)
      }
      const lost = () => fail(signal?.aborted ? abortError() : new CliError(t('Die Verbindung zu Plenum ist abgebrochen.')))
      const req = request(
        {
          socketPath: this.socket,
          method,
          path,
          headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {},
          timeout: 30_000,
          signal
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('error', lost)
          res.on('aborted', lost)
          // Bricht die Antwort mittendrin ab, kommt kein „end“
          res.on('close', () => {
            if (!res.complete) lost()
          })
          res.on('end', () => {
            if (settled) return
            settled = true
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
        if (signal?.aborted || e.name === 'AbortError') fail(abortError())
        else if (e.code === 'ENOENT' || e.code === 'ECONNREFUSED') fail(notRunning())
        else fail(new CliError(t('Keine Verbindung zu Plenum ({error}).', { error: e.message })))
      })
      req.end(data)
    })
  }

  async json<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const res = await this.call(method, path, body)
    if (res.status < 200 || res.status >= 300) throw new CliError(t('Fehlgeschlagen: {error}', { error: typeof res.body === 'string' && res.body ? res.body : String(res.status) }))
    return res.body as T
  }

  state(): Promise<{ accounts: ServerAccount[]; mcp: { url: string; claude: string; codex: string } | null }> {
    return this.json('GET', '/state')
  }
}

// So viele vorab eingegebene Zeilen hebt das Terminal auf
const MAX_AHEAD = 50

// Eingaben im Terminal. Ein Interface für die ganze Sitzung. Zeilen, die ankommen, bevor eine Frage offen ist
// (eingefügt oder aus einer Pipe), warten auf die nächste Frage, bis die Anmeldeseite wechselt.
//
// Tasten erscheinen nur, während eine sichtbare Frage offen ist. Bei verdeckten Fragen erscheint nur die Frage,
// ohne offene Frage gar nichts: Wechselt die Seite, während jemand ein Passwort tippt, erscheint der Rest nicht.
// Das geht nur mit dem alten readline: Das aus readline/promises gibt nicht über _writeToOutput aus.
//
// readline merkt sich Gelöschtes (Strg+U, holt Strg+Y zurück) und Änderungen (Undo). Nach verdeckten Fragen und
// beim Verwerfen leert scrub() beides, sonst käme ein Passwort bei der nächsten sichtbaren Frage wieder hervor.
export class Terminal {
  private readonly rl: Interface
  private readonly output: NodeJS.WritableStream
  private readonly tty: boolean
  private mode: 'idle' | 'plain' | 'secret' = 'idle'
  private query = ''
  private readonly ahead: string[] = []
  private waiter?: { resolve(line: string): void; reject(e: Error): void }
  private closing = false
  private closed = false
  // Strg+C. Ohne eigene Behandlung endet das Programm.
  onInterrupt?: () => void
  private readonly interrupt = () => {
    if (this.onInterrupt) this.onInterrupt()
    else process.exit(130)
  }

  constructor(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout) {
    this.output = output
    this.tty = !!(input as NodeJS.ReadStream).isTTY
    this.rl = createInterface({ input, output, terminal: this.tty, historySize: 0, prompt: '' })
    const rl = this.rl as unknown as { _writeToOutput(s: string): void }
    const write = rl._writeToOutput.bind(rl)
    rl._writeToOutput = (s: string) => {
      if (this.mode === 'plain') write(s)
      else if (this.mode === 'secret') {
        if (s === '\r\n' || s === '\n') write(s)
        else if (this.query && s.startsWith(this.query)) write(this.query)
      }
    }
    this.rl.on('line', (line: string) => {
      const w = this.waiter
      if (w) w.resolve(line)
      else if (this.ahead.length < MAX_AHEAD) this.ahead.push(line)
    })
    // Im Terminal fängt readline Strg+C ab, sonst kommt es als Signal
    this.rl.on('SIGINT', this.interrupt)
    process.on('SIGINT', this.interrupt)
    // Ende der Eingabe (Strg+D, Pipe zu Ende): Die offene oder nächste Frage bricht ab
    this.rl.on('close', () => {
      this.closed = true
      if (!this.closing) this.waiter?.reject(new CliError(t('Keine Eingabe mehr, abgebrochen.')))
    })
  }

  print(...lines: string[]): void {
    for (const l of lines) this.output.write(`${l}\n`)
  }

  ask(query: string, opts: { secret?: boolean; signal?: AbortSignal } = {}): Promise<string> {
    const { signal, secret = false } = opts
    if (signal?.aborted) return Promise.reject(abortError())
    const line = this.ahead.shift()
    if (line !== undefined) {
      if (secret) this.scrub()
      // Die Antwort nur bei sichtbaren Fragen und nur im Terminal zeigen, wie beim Tippen
      this.output.write(this.tty ? `${query}${secret ? '' : line}\n` : query)
      return Promise.resolve(line)
    }
    if (this.closed) return Promise.reject(new CliError(t('Keine Eingabe mehr, abgebrochen.')))
    return new Promise((resolve, reject) => {
      const done = () => {
        this.mode = 'idle'
        this.query = ''
        this.waiter = undefined
        this.rl.setPrompt('')
        if (secret) this.scrub()
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        done()
        this.discard()
        reject(abortError())
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiter = {
        resolve: (l) => {
          done()
          resolve(l)
        },
        reject: (e) => {
          done()
          reject(e)
        }
      }
      this.query = query
      this.mode = secret ? 'secret' : 'plain'
      this.rl.setPrompt(query)
      this.rl.prompt()
    })
  }

  // Vorab Getipptes verwerfen: fertige Zeilen und die angefangene Zeile
  discard(): void {
    this.ahead.length = 0
    this.scrub()
  }

  // Angefangene Zeile, Gelöschtes und Undo leeren. Ohne Tasten: Strg+U legte den Text erst in den Speicher für
  // Strg+Y, und mit TERM=dumb wertet readline Strg+U nicht aus.
  private scrub(): void {
    const rl = this.rl as unknown as Record<symbol, unknown> & { line: string; cursor: number }
    for (const key of Object.getOwnPropertySymbols(rl)) {
      const name = key.description
      const value = rl[key]
      if ((name === '_killRing' || name === '_undoStack' || name === '_redoStack') && Array.isArray(value)) value.length = 0
      if (name === '_killRingCursor') rl[key] = 0
    }
    rl.line = ''
    rl.cursor = 0
  }

  close(): void {
    this.closing = true
    this.onInterrupt = undefined
    process.off('SIGINT', this.interrupt)
    this.rl.close()
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// Seit wann die Seite lädt, über settledPage und pageChange hinweg: Endet die Frage, weil die Seite zu lange lädt,
// bekommt settledPage keine neue Minute.
interface Loading {
  since?: number
}

// Seite lesen, bis sie sich SETTLE Abfragen lang nicht ändert. undefined: kein Anmeldefenster mehr offen. Auch eine
// Seite, die abwechselnd lädt und fertig ist, muss nach BUSY_MAX stehen.
async function settledPage(client: ServerClient, id: string, loading: Loading): Promise<SignInPage | undefined> {
  let last: SignInPage | undefined
  let same = 0
  for (;;) {
    const res = await client.call('GET', `/form/${id}`)
    // 404: Das Konto gibt es nicht mehr
    if (res.status === 204 || res.status === 404) {
      loading.since = undefined
      return undefined
    }
    if (res.status !== 200) throw new CliError(t('Fehlgeschlagen: {error}', { error: String(res.body || res.status) }))
    const page = res.body as SignInPage
    if (!page.busy && last && page.seq === last.seq) same++
    else same = 0
    // Nur aufeinanderfolgende fertige Abfragen zählen
    last = page.busy ? undefined : page
    if (last && same >= SETTLE - 1) {
      loading.since = undefined
      return last
    }
    loading.since ??= Date.now()
    if (Date.now() - loading.since > BUSY_MAX) throw new CliError(t('Die Anmeldeseite lädt seit einer Minute. Anmeldung abgebrochen.'))
    await sleep(POLL)
  }
}

type Change = 'changed' | 'closed' | 'timeout' | 'aborted'

// Wartet, bis die Seite eine andere Nummer hat als seq oder das Fenster zu ist. afterSubmit: Auch eine Seite, die
// erst lädt und danach gleich aussieht (dieselbe Fehlermeldung noch einmal), gilt als neu.
async function pageChange(client: ServerClient, id: string, seq: number, loading: Loading, signal: AbortSignal, opts: { timeout?: number; afterSubmit?: boolean } = {}): Promise<Change> {
  const end = opts.timeout ? Date.now() + opts.timeout : Infinity
  let sawBusy = false
  let idle = 0
  while (!signal.aborted) {
    let res: Response
    try {
      res = await client.call('GET', `/form/${id}`, undefined, signal)
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'aborted'
      throw e
    }
    if (res.status !== 200) return 'closed'
    const page = res.body as SignInPage
    if (page.busy) {
      sawBusy = true
      idle = 0
      loading.since ??= Date.now()
      // Lädt die Seite zu lange, endet die offene Frage, und settledPage bricht ab
      if (Date.now() - loading.since > BUSY_MAX) return 'changed'
    } else {
      // Erst eine Seite, die SETTLE Abfragen lang fertig ist, beendet das Laden
      if (++idle >= SETTLE) loading.since = undefined
      if (page.seq !== seq || (opts.afterSubmit && sawBusy)) return 'changed'
    }
    if (Date.now() > end) return 'timeout'
    await sleep(POLL)
  }
  return 'aborted'
}

type Answer = { fields: Record<string, string>; keep: string[]; action?: string } | undefined

// Fragt die Felder einer Seite ab. Ein leeres Feld zeigt die weiteren Möglichkeiten, die Werte bis dahin gehen mit.
// Ohne eindeutigen Knopf zum Abschicken stehen nach den Feldern alle Knöpfe zur Wahl, sonst nur Enter: Manche
// Seiten schicken nur über ihren Knopf ab.
async function answerFields(term: Terminal, page: SignInPage, signal: AbortSignal): Promise<Answer> {
  const others = otherActions(page)
  if (others.length) term.print(`  (${t('Leer lassen für weitere Möglichkeiten')})`)
  const fields: Record<string, string> = {}
  // Mit Enter behaltene Werte: Leert die Seite eines davon, bevor sie abschickt, geht nichts ab
  const keep: string[] = []
  for (const f of page.fields) {
    const label = f.label || t('Eingabe')
    const hints = [f.secret ? t('verdeckt') : '', f.filled ? t('ausgefüllt, Enter behält den Wert') : ''].filter(Boolean)
    const value = await term.ask(hints.length ? `${label} (${hints.join(', ')}): ` : `${label}: `, { secret: f.secret, signal })
    if (value || f.filled || !others.length) {
      if (value) fields[f.ref] = value
      else if (f.filled) keep.push(f.ref)
      continue
    }
    const action = await chooseAction(term, others, signal, 'back')
    if (action) return { fields, keep, action }
    return answerFields(term, page, signal)
  }
  const submit = submitAction(page)
  if (submit || !page.actions.length) return { fields, keep, action: submit?.ref }
  return { fields, keep, action: await chooseAction(term, page.actions, signal, 'submit') }
}

// Enter heißt: wait – weiter warten (Authenticator-App), back – zurück zu den Feldern, submit – mit Enter abschicken
async function chooseAction(term: Terminal, actions: SignInPage['actions'], signal: AbortSignal, enter: 'wait' | 'back' | 'submit'): Promise<string | undefined> {
  if (!actions.length) return undefined
  term.print(...actions.map((a, i) => `  ${i + 1}) ${a.label}`))
  const prompt = { wait: t('Nummer wählen oder warten: '), back: t('Nummer wählen, Enter für zurück: '), submit: t('Nummer wählen, Enter zum Abschicken: ') }[enter]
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
    // Nach der Anmeldung im Fenster steht noch „Anmeldung erforderlich“, bis Plenum den Code eingelöst hat
    if (!a || a.status === 'ready' || a.status === 'error' || (a.status === 'login-required' && !a.signingIn) || a.screen) return a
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
  const loading: Loading = {}
  let shown = -1
  let opening = true
  for (;;) {
    const page = await settledPage(client, id, loading)
    if (!page) {
      const a = (await client.state()).accounts.find((x) => x.id === id)
      // Gleich nach dem Hinzufügen ist das Fenster noch nicht offen. Später heißt ein geschlossenes Fenster: fertig.
      if (opening && a?.status === 'login-required' && !a.screen && !a.signingIn && Date.now() - opened < OPEN_WAIT) {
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
    opening = false
    if (page.seq !== shown) {
      // Vorab Getipptes gehört zur vorigen Seite
      term.discard()
      term.print(...renderPage(page))
    }
    shown = page.seq
    // Ändert sich die Seite, während das Terminal fragt (Fehlermeldung, Authenticator bestätigt), endet die Frage
    // und die neue Seite erscheint. Eine Seite ohne Felder und Knöpfe wartet höchstens WAIT_MAX.
    const ctl = new AbortController()
    const idle = !page.fields.length && !page.actions.length
    const watch = pageChange(client, id, page.seq, loading, ctl.signal, { timeout: idle ? WAIT_MAX : undefined }).catch((): Change => 'closed')
    const change = watch.finally(() => ctl.abort())
    let answer: Answer
    try {
      if (page.fields.length) {
        answer = await answerFields(term, page, ctl.signal)
      } else if (page.actions.length) {
        const action = await chooseAction(term, page.actions, ctl.signal, 'wait')
        answer = action ? { fields: {}, keep: [], action } : undefined
      } else {
        term.print(`  ${t('Warte auf Microsoft …')}`)
        if ((await watch) === 'timeout') throw new CliError(t('Seit zehn Minuten keine Änderung auf der Anmeldeseite. Anmeldung abgebrochen.'))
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
    const res = await client.call('POST', `/form/${id}`, { seq: page.seq, fields: answer.fields, keep: answer.keep, action: answer.action })
    if (res.status === 409) {
      term.print(`  ${t('Die Seite hat sich geändert.')}`)
      shown = -1
      continue
    }
    if (res.status === 404) continue
    if (res.status !== 200) throw new CliError(t('Fehlgeschlagen: {error}', { error: String(res.body || res.status) }))
    const after = await pageChange(client, id, page.seq, loading, new AbortController().signal, { timeout: SUBMIT_WAIT, afterSubmit: true })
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

// Ohne Adressen: Die tragen den Schlüssel, und die Ausgabe von „status“ landet leicht in einem Protokoll.
async function cmdStatus(term: Terminal, client: ServerClient): Promise<number> {
  const state = await client.state()
  term.print(t('Plenum-Server läuft.'), '', t('Konten'))
  const mains = state.accounts.filter((a) => !a.parentId)
  if (!mains.length) term.print(`  ${t('Noch kein Konto. Melde dich mit „plenum login“ an.')}`)
  for (const a of mains) {
    term.print(`  ${a.label} – ${statusText(a)}`)
    for (const g of state.accounts.filter((x) => x.parentId === a.id)) term.print(`    ${g.label} – ${statusText(g)}`)
  }
  term.print('', t('MCP-Server'))
  // Ohne MCP-Server fehlt der Zweck: Exit-Code 1, darauf wartet auch das Installationsskript
  if (!state.mcp) {
    term.print(`  ${t('Der MCP-Server läuft nicht.')}`)
    return 1
  }
  term.print(`  ${t('Läuft auf Port {port}. „plenum mcp“ zeigt die Befehle für Claude Code und Codex.', { port: new URL(state.mcp.url).port })}`)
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
  // Abbruch (Strg+C, Fehler, Zeit abgelaufen): Anmeldefenster schließen. Ein neues Konto entfernt der Server
  // wieder, außer Microsoft hat es schon angemeldet.
  const cancel = async () => {
    if (!fresh) {
      await client.call('POST', `/cancel/${accountId}`, {}).catch(() => undefined)
      return
    }
    const res = await client.call('POST', `/abandon/${accountId}`, {}).catch(() => undefined)
    const result = res?.status === 200 ? (res.body as { result?: AbandonResult }).result : undefined
    if (result === 'signed-in') term.print(t('Microsoft hat das Konto schon angemeldet, deshalb bleibt es. „plenum status“ zeigt den Stand, „plenum logout“ entfernt es.'))
    if (result === 'unknown') term.print(t('Plenum ist inzwischen neu gestartet und weiß nicht, ob Microsoft das Konto schon angemeldet hat. Es bleibt deshalb. „plenum status“ zeigt den Stand, „plenum logout“ entfernt es.'))
  }
  let interrupted = false
  term.onInterrupt = () => {
    if (interrupted) return
    interrupted = true
    term.print('', t('Anmeldung abgebrochen.'))
    void cancel().finally(() => process.exit(130))
  }
  let ok: boolean
  try {
    ok = await signInLoop(term, client, accountId)
  } catch (e) {
    term.onInterrupt = undefined
    await cancel()
    throw e
  }
  term.onInterrupt = undefined
  if (!ok) {
    if (fresh) await cancel()
    return 1
  }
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
  const socket = cliSocketPath(dataDir(ctx.env, ctx.home, ctx.variant))
  if (Buffer.byteLength(socket) > MAX_SOCKET_PATH) {
    errors.write(`${t('Der Pfad zum Datenordner ist für den Socket zu lang: {path}', { path: socket })}\n`)
    return 1
  }
  const client = new ServerClient(socket)
  const term = new Terminal(ctx.input, out)
  try {
    switch (command) {
      case 'status':
        return await cmdStatus(term, client)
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
