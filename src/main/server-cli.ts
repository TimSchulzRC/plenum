// Befehl „plenum“ für den Headless-Client (docs/headless.md): Anmeldung im Terminal bei Microsoft, iCloud und Plenum
// Sync, Konten, Gastmandanten und die Adresse des MCP-Servers. Spricht mit dem laufenden Plenum über die Routen der
// Seite des Servers (server-page.ts) auf einem Unix-Socket im Datenordner, unter Windows über eine Named Pipe
// (cli-socket.ts). Läuft in Electron als Node (ELECTRON_RUN_AS_NODE), ohne Chromium, deshalb ohne
// Electron-Abhängigkeiten.
//
// „plenum serve“, „update“ und „uninstall“ erledigt das Startskript aus der Installation (scripts/install-headless.sh,
// unter Windows scripts/install-headless.ps1).
import { fstatSync, openSync } from 'node:fs'
import { Agent, request } from 'node:http'
import type { Socket } from 'node:net'
import { homedir } from 'node:os'
import { ReadStream } from 'node:tty'
import { join } from 'node:path'
import { createInterface, type Interface } from 'node:readline'
import { resolveLocale, setLocale, t } from '@shared/i18n'
import { mcpCommand, mcpRemoteCommand, type McpRemoteInfo } from '@shared/mcp'
import type { AccountStatus, TenantInfo } from '@shared/types'
import { cliAddress, MAX_SOCKET_PATH, PROOF_HEADER } from './cli-socket'
import type { AbandonResult, ServerAccount, ServerICloud, ServerMcpRemote, ServerSync, SignInPage } from './server-page'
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

// Sprache aus der Umgebung wie bei anderen Programmen im Terminal. fallback: Sprache des Systems, wenn die Umgebung
// keine nennt (Windows setzt LANG nicht).
export function cliLocale(env: NodeJS.ProcessEnv, fallback?: string): 'de' | 'en' {
  const tag = env.LC_ALL || env.LC_MESSAGES || env.LANG || ''
  if (tag && tag !== 'C' && tag !== 'POSIX') return resolveLocale('system', [tag.split('.')[0]])
  return resolveLocale('system', fallback ? [fallback] : [])
}

// Datenordner wie bei Electron (app.getPath('appData') + Name), PLENUM_USER_DATA_DIR wie in index.ts
export function dataDir(env: NodeJS.ProcessEnv, home: string, variant: AppVariant, platform: NodeJS.Platform = 'linux'): string {
  const custom = env.PLENUM_USER_DATA_DIR || env.TE_USER_DATA_DIR
  if (custom) return custom
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), dataName(variant))
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', dataName(variant))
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

// Konto zu einer Eingabe: ID, Mailadresse oder Teil von Name oder Adresse, ohne Groß- und Kleinschreibung. Zu einer
// Adresse gehören auch die Gastmandanten des Kontos, angemeldet wird dann das Hauptkonto.
export function findAccounts(accounts: ServerAccount[], query: string): ServerAccount[] {
  const q = query.trim().toLowerCase()
  const byId = accounts.filter((a) => a.id === query.trim())
  if (byId.length) return byId
  const byAddress = accounts.filter((a) => a.address?.toLowerCase() === q)
  if (byAddress.length) return byAddress.some((a) => !a.parentId) ? byAddress.filter((a) => !a.parentId) : byAddress
  // Eine ganze Adresse meint genau dieses Konto, nicht alex@example.com.au für alex@example.com
  if (looksLikeAddress(q)) return []
  return accounts.filter((a) => a.label.toLowerCase().includes(q) || !!a.address?.toLowerCase().includes(q))
}

export const looksLikeAddress = (s: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim())

// Wie man ein Konto anmeldet, das hier noch wartet
export function signInHint(a: Pick<ServerAccount, 'id' | 'address' | 'parentId' | 'status'>): string | undefined {
  if (a.parentId || (a.status !== 'login-required' && a.status !== 'error')) return undefined
  return `plenum login ${a.address ?? a.id}`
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
    ['plenum status', t('Dienst, Konten, Plenum Sync und Port des MCP-Servers zeigen')],
    [`plenum login ${account}`, t('Microsoft-Konto hinzufügen oder anmelden, im Terminal. Mit Adresse genau dieses Konto.')],
    [`plenum tenants ${account}`, t('Gastmandanten eines Kontos hinzufügen')],
    [`plenum icloud ${t('[apple-id]')}`, t('iCloud-Konto hinzufügen oder sein app-spezifisches Passwort eingeben')],
    [`plenum logout ${account}`, t('Konto mit seiner Anmeldung von diesem Rechner entfernen')],
    [`plenum sync login ${t('[adresse]')}`, t('Bei Plenum Sync anmelden, mit Code per Mail. Bringt Konten und Einstellungen deiner anderen Geräte.')],
    ['plenum sync status', t('Stand von Plenum Sync zeigen')],
    ['plenum sync logout', t('Bei Plenum Sync abmelden, die Konten bleiben hier')],
    ['plenum mcp', t('Befehle zeigen, die den MCP-Server bei Claude Code und Codex eintragen')],
    ['plenum mcp remote', t('MCP über den Plenum-Server: Stand zeigen')],
    ['plenum mcp remote on|off', t('Für claude.ai, die Claude-App und andere Rechner erreichbar machen oder nicht mehr')],
    ['plenum mcp remote url', t('Adresse und Befehl für Claude Code zeigen')],
    ['plenum mcp remote rotate', t('Neue Adresse erzeugen, die bisherige hört auf zu gehen')],
    ['plenum update', t('Neueste Version installieren')],
    ['plenum uninstall', t('Plenum von diesem Rechner entfernen')],
    ['plenum serve', t('Im Vordergrund starten (sonst läuft Plenum als Dienst)')]
  ]
  const width = Math.max(...rows.map(([c]) => c.length)) + 2
  return [t('Plenum ohne Fenster: MCP-Server für Agenten auf diesem Rechner.'), '', t('Befehle:'), ...rows.map(([c, d]) => `  ${c.padEnd(width)}${d}`)].join('\n')
}

class CliError extends Error {}

const abortError = (): Error => Object.assign(new Error('aborted'), { name: 'AbortError' })
// Wie der Dienst der Installation startet (scripts/install-headless.sh und .ps1)
export function startHint(platform: NodeJS.Platform): string {
  if (platform === 'win32') return t('Plenum läuft nicht. Starte die Aufgabe mit „schtasks /run /tn Plenum“ oder im Vordergrund mit „plenum serve“.')
  if (platform === 'darwin') return t('Plenum läuft nicht. Starte den Dienst mit „launchctl kickstart gui/$(id -u)/io.github.timschulzrc.plenum“ oder im Vordergrund mit „plenum serve“.')
  return t('Plenum läuft nicht. Starte den Dienst mit „systemctl --user start plenum“ oder im Vordergrund mit „plenum serve“.')
}

let notRunningText = ''
const notRunning = (): CliError => new CliError(notRunningText || startHint(process.platform))

interface Response {
  status: number
  body: unknown
}

// Spricht mit der Seite des Servers über den Unix-Socket im Datenordner oder die Named Pipe (cli-socket.ts), ohne
// Schlüssel. Ohne Adresse (keine plenum.pipe unter Windows) läuft Plenum nicht.
export class ServerClient {
  private readonly socket: string | undefined
  // Windows: Nachweis aus plenum.pipe. Eine Antwort ohne ihn kommt nicht von Plenum. Etwas mit Inhalt
  // (Passwörter, Codes) geht nur über die Verbindung, deren Antwort ihn eben gezeigt hat: Eine neue Verbindung
  // könnte schon bei einem anderen Prozess unter dem alten Namen landen.
  private readonly proof: string | undefined
  private readonly agent: Agent | undefined
  private proven: Socket | undefined

  constructor(socket: string | undefined, proof?: string) {
    this.socket = socket
    this.proof = proof
    // Eine Verbindung, die offen bleibt, damit die Anfrage mit Inhalt die eben geprüfte nimmt
    this.agent = proof ? new Agent({ keepAlive: true, maxSockets: 1 }) : undefined
  }

  async call(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
    if (this.proof && body !== undefined) await this.send('GET', '/state', undefined, signal)
    return this.send(method, path, body, signal)
  }

  private send(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
    if (!this.socket) return Promise.reject(notRunning())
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
          agent: this.agent,
          method,
          path,
          headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {},
          timeout: 30_000,
          signal
        },
        (res) => {
          if (this.proof) {
            if (res.headers[PROOF_HEADER] !== this.proof) {
              res.resume()
              return fail(notRunning())
            }
            this.proven = res.socket
          }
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
      if (this.proof && data) {
        req.once('socket', (s: Socket) => {
          if (s !== this.proven || s.destroyed) {
            req.destroy()
            return fail(notRunning())
          }
          req.end(data)
        })
      } else req.end(data)
    })
  }

  async json<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const res = await this.call(method, path, body)
    // 422: Meldung für den Nutzer (Code falsch, iCloud lehnt ab), ohne „Fehlgeschlagen“ davor
    if (res.status === 422 && typeof res.body === 'string' && res.body) throw new CliError(res.body)
    if (res.status < 200 || res.status >= 300) throw new CliError(t('Fehlgeschlagen: {error}', { error: typeof res.body === 'string' && res.body ? res.body : String(res.status) }))
    return res.body as T
  }

  state(): Promise<ServerState> {
    return this.json('GET', '/state')
  }
}

export interface ServerState {
  accounts: ServerAccount[]
  mcp: { url: string; claude: string; codex: string } | null
  icloud?: ServerICloud[]
  sync?: ServerSync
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

// Zeile zu Plenum Sync für „status“ und „sync status“
export function syncText(sync: ServerSync | undefined, now = Date.now()): string {
  if (!sync || sync.status === 'unavailable') return t('In diesem Build nicht verfügbar.')
  const email = sync.email ?? ''
  switch (sync.status) {
    case 'signed-out':
      return t('Nicht angemeldet. „plenum sync login“ bringt Konten und Einstellungen deiner anderen Geräte hierher.')
    case 'code-sent':
      return t('Wartet auf den Code, den Plenum an {email} geschickt hat.', { email: sync.pendingEmail ?? '' })
    case 'connecting':
      return t('{email} – verbindet …', { email })
    case 'syncing':
      return t('{email} – gleicht ab …', { email })
    case 'offline':
      return t('{email} – Server nicht erreichbar, Änderungen gehen später raus.', { email })
    case 'error':
      return t('{email} – Fehler: {error}', { email, error: sync.error ?? '' })
    default: {
      const minutes = sync.lastSyncedAt ? Math.max(0, Math.round((now - sync.lastSyncedAt) / 60_000)) : undefined
      if (minutes === undefined) return t('{email} – abgeglichen', { email })
      return minutes < 1 ? t('{email} – gerade abgeglichen', { email }) : t('{email} – abgeglichen vor {n} min', { email, n: String(minutes) })
    }
  }
}

function printAccounts(term: Terminal, state: ServerState): void {
  const mains = state.accounts.filter((a) => !a.parentId)
  const icloud = state.icloud ?? []
  if (!mains.length && !icloud.length) term.print(`  ${t('Noch kein Konto. Melde dich mit „plenum login“ an.')}`)
  for (const a of mains) {
    const name = a.address && a.address.toLowerCase() !== a.label.toLowerCase() ? `${a.label} <${a.address}>` : a.label
    const hint = signInHint(a)
    term.print(`  ${name} – ${statusText(a)}${hint ? `: ${hint}` : ''}`)
    for (const g of state.accounts.filter((x) => x.parentId === a.id)) term.print(`    ${g.label} – ${statusText(g)}`)
  }
  for (const c of icloud) {
    const hint = c.needsPassword ? `: plenum icloud ${c.appleId}` : ''
    term.print(`  iCloud ${c.label} – ${c.needsPassword ? t('Passwort fehlt') : statusText(c)}${hint}`)
  }
}

// Ohne Adressen: Die tragen den Schlüssel, und die Ausgabe von „status“ landet leicht in einem Protokoll.
async function cmdStatus(term: Terminal, client: ServerClient): Promise<number> {
  const state = await client.state()
  term.print(t('Plenum läuft ohne Fenster.'), '', t('Konten'))
  printAccounts(term, state)
  if (state.sync) term.print('', t('Plenum Sync'), `  ${syncText(state.sync)}`)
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

// MCP von überall: dieselbe Adresse wie in den Einstellungen von Plenum mit Fenster (docs/server.md)
function printRemote(term: Terminal, name: string, info: McpRemoteInfo, address: boolean): void {
  term.print(t('MCP von überall'))
  if (info.status === 'connecting') return term.print(`  ${t('Verbindet mit dem Plenum-Server …')}`)
  if (!info.enabled) return term.print(`  ${t('Aus. Einschalten mit „plenum mcp remote on“.')}`)
  term.print(`  ${t('An.')} ${info.answering ? t('Dieses Gerät beantwortet Aufrufe.') : t('Dieses Gerät beantwortet keine Aufrufe, ein anderes Gerät mit Plenum muss es tun.')}`)
  if (!info.url || !info.endpoint || !info.secret) return term.print('', remoteForeign())
  if (!address) return term.print(`  ${t('Adresse zeigen mit „plenum mcp remote url“.')}`)
  term.print(
    '',
    t('Für claude.ai und die Claude-App (Einstellungen › Konnektoren › eigener Konnektor):'),
    `  ${info.url}`,
    t('Für Claude Code auf einem anderen Rechner:'),
    `  ${mcpRemoteCommand(`${name}-remote`, info.endpoint, info.secret)}`,
    '',
    t('Wer die Adresse kennt, kann über jedes erreichbare Gerät alles lesen, was Plenum aus deinen Konten lädt, Mail-Entwürfe anlegen und deine Abwesenheit setzen.')
  )
}

const remoteForeign = () => t('Die Adresse hat ein anderes Gerät erzeugt, sie steht nur dort. „plenum mcp remote rotate“ erzeugt hier eine neue, die bisherige hört dann auf zu gehen.')

async function cmdMcpRemote(term: Terminal, client: ServerClient, sub: string | undefined): Promise<number> {
  let { name, info } = await client.json<ServerMcpRemote>('GET', '/mcp-remote')
  if (!info || info.status === 'unavailable') throw new CliError(t('Dieser Build kennt keinen Plenum-Server, MCP von überall gibt es hier nicht.'))
  if (info.status === 'signed-out') throw new CliError(t('Dafür musst du bei Plenum Sync angemeldet sein: „plenum sync login“.'))
  if (info.status === 'unsupported') throw new CliError(t('Der Plenum-Server kennt den Fernzugriff noch nicht.'))
  switch (sub ?? 'status') {
    case 'status':
      printRemote(term, name, info, false)
      return 0
    case 'on':
      ;({ name, info } = await client.json<ServerMcpRemote>('POST', '/mcp-remote/on', {}))
      if (info) printRemote(term, name, info, true)
      return 0
    case 'off':
      await client.json<ServerMcpRemote>('POST', '/mcp-remote/off', {})
      term.print(t('MCP von überall ist aus. Die Adresse antwortet nicht mehr, bis du sie wieder einschaltest.'))
      return 0
    case 'url':
      if (!info.enabled) throw new CliError(t('MCP von überall ist aus. Einschalten mit „plenum mcp remote on“.'))
      if (!info.url) throw new CliError(remoteForeign())
      printRemote(term, name, info, true)
      return 0
    case 'rotate':
      if (info.enabled && !isYes(await term.ask(`${t('Neue Adresse erzeugen? Die bisherige hört sofort auf zu gehen.')} ${t('[j/N]')} `), false)) return 1
      ;({ name, info } = await client.json<ServerMcpRemote>('POST', '/mcp-remote/rotate', {}))
      if (info) printRemote(term, name, info, true)
      return 0
    default:
      throw new CliError(t('Unbekannter Befehl: {command}', { command: `mcp remote ${sub}` }))
  }
}

async function cmdLogin(term: Terminal, client: ServerClient, query: string | undefined): Promise<number> {
  const state = await client.state()
  const { accounts } = state
  let id: string | undefined
  let fresh = false
  let address: string | undefined
  if (query) {
    const matches = findAccounts(accounts, query)
    // Apple-ID eines iCloud-Kontos: dessen Passwort eingeben
    const ic = (state.icloud ?? []).find((c) => c.appleId.toLowerCase() === query.trim().toLowerCase())
    if (!matches.length && ic) return cmdICloud(term, client, ic.appleId)
    // Unbekannte Adresse: neues Konto, Microsoft trägt die Adresse schon ein
    if (!matches.length && looksLikeAddress(query)) address = query.trim()
    else {
      const a = await chooseAccount(term, accounts, query, () => true)
      if (!a) return 1
      // Gastmandanten melden sich über ihr Hauptkonto an
      id = a.parentId && accounts.some((x) => x.id === a.parentId) ? a.parentId : a.id
    }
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
    term.print(address ? t('Neues Konto {address}: Die Anmeldung bei Microsoft startet …', { address }) : t('Neues Konto: Die Anmeldung bei Microsoft startet …'))
    id = (await client.json<{ id: string }>('POST', '/add', address ? { address } : {})).id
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
  const state = await client.state()
  const { accounts } = state
  if (!accounts.length && !state.icloud?.length) {
    term.print(t('Noch kein Konto. Melde dich mit „plenum login“ an.'))
    return 0
  }
  const icloud = (state.icloud ?? []).map((c): ServerAccount => ({ id: c.id, label: `iCloud ${c.label}`, address: c.appleId, status: c.status }))
  const a = await chooseAccount(term, [...accounts, ...icloud], query, () => true)
  if (!a) return 1
  const confirm = icloud.includes(a)
    ? t('„{name}“ entfernen? Das gespeicherte Passwort wird gelöscht.', { name: a.label })
    : t('„{name}“ entfernen? Die Anmeldung auf diesem Rechner wird gelöscht, Gastmandanten des Kontos auch.', { name: a.label })
  // Plenum Sync entfernt das Konto auch auf den anderen Geräten
  const synced = !!state.sync?.email && !['signed-out', 'unavailable', 'code-sent'].includes(state.sync.status)
  const question = synced ? `${confirm} ${t('Mit Plenum Sync verschwindet es auch auf deinen anderen Geräten.')}` : confirm
  if (!isYes(await term.ask(`${question} ${t('[j/N]')} `), false)) return 1
  await client.json('POST', `/remove/${a.id}`, {})
  term.print(t('Entfernt.'))
  return 0
}

// iCloud: app-spezifisches Passwort, von Apple unter account.apple.com › Anmeldung und Sicherheit
async function cmdICloud(term: Terminal, client: ServerClient, appleIdArg: string | undefined): Promise<number> {
  const appleId = appleIdArg?.trim() || (await term.ask(t('Apple-ID: '))).trim()
  if (!appleId) return 1
  term.print(t('Plenum braucht ein app-spezifisches Passwort, nicht das Passwort der Apple-ID. Anlegen unter account.apple.com › Anmeldung und Sicherheit › App-spezifische Passwörter.'))
  const password = (await term.ask(t('App-spezifisches Passwort (verdeckt): '), { secret: true })).trim()
  if (!password) return 1
  term.print(t('Prüfe die Anmeldung bei iCloud …'))
  await client.json('POST', '/icloud', { appleId, password })
  term.print(t('{name} ist verbunden.', { name: appleId }))
  return 0
}

const SYNC_WAIT = 60_000
const CODE_TRIES = 5

async function cmdSync(term: Terminal, client: ServerClient, sub: string | undefined, arg: string | undefined): Promise<number> {
  const sync = await client.json<ServerSync>('GET', '/sync')
  if (sync.status === 'unavailable') throw new CliError(t('Dieser Build kennt keinen Plenum-Server, Plenum Sync gibt es hier nicht.'))
  if (!sub || sub === 'status') {
    term.print(t('Plenum Sync'), `  ${syncText(sync)}`)
    if (sync.storage === 'file') term.print('', t('Ohne Schlüsselbund liegen die Anmeldung bei Plenum Sync und iCloud-Passwörter im Klartext in Dateien, die nur dein Benutzer lesen kann (siehe docs/headless.md).'))
    return sync.status === 'error' ? 1 : 0
  }
  if (sub === 'logout') {
    if (sync.status === 'signed-out') {
      term.print(t('Nicht angemeldet.'))
      return 0
    }
    await client.json('POST', '/sync/logout', {})
    term.print(t('Bei Plenum Sync abgemeldet. Die Konten bleiben auf diesem Rechner.'))
    return 0
  }
  if (sub !== 'login') throw new CliError(t('Unbekannter Befehl: {command}', { command: `sync ${sub}` }))
  if (sync.email && sync.status !== 'signed-out' && sync.status !== 'code-sent') {
    term.print(t('Schon bei Plenum Sync angemeldet als {email}. Abmelden mit „plenum sync logout“.', { email: sync.email }))
    return 0
  }
  const email = arg?.trim() || (await term.ask(t('Mailadresse für Plenum Sync: '))).trim()
  if (!email) return 1
  await client.json('POST', '/sync/code', { email })
  term.print(t('Plenum hat einen Code an {email} geschickt. Er gilt zehn Minuten.', { email }))
  term.onInterrupt = () => {
    term.print('', t('Anmeldung abgebrochen.'))
    void client.call('POST', '/sync/cancel', {}).finally(() => process.exit(130))
  }
  try {
    for (let i = 0; ; i++) {
      const code = (await term.ask(t('Code aus der Mail: '))).trim()
      if (!code) {
        await client.call('POST', '/sync/cancel', {}).catch(() => undefined)
        term.print(t('Anmeldung abgebrochen.'))
        return 1
      }
      try {
        await client.json('POST', '/sync/verify', { email, code })
        break
      } catch (e) {
        if (!(e instanceof CliError) || i + 1 >= CODE_TRIES) throw e
        term.print(e.message)
      }
    }
  } finally {
    term.onInterrupt = undefined
  }
  term.print(t('Angemeldet als {email}. Plenum gleicht ab …', { email }))
  const end = Date.now() + SYNC_WAIT
  let now = await client.json<ServerSync>('GET', '/sync')
  while (now.status !== 'synced' && now.status !== 'error' && Date.now() < end) {
    await sleep(1000)
    now = await client.json<ServerSync>('GET', '/sync')
  }
  term.print(`  ${syncText(now)}`)
  if (now.storage === 'file') term.print(t('Ohne Schlüsselbund liegt die Anmeldung im Klartext in einer Datei, die nur dein Benutzer lesen kann (siehe docs/headless.md).'))
  const state = await client.state()
  const waiting = state.accounts.filter((a) => signInHint(a))
  const icloud = (state.icloud ?? []).filter((c) => c.needsPassword)
  if (waiting.length || icloud.length) {
    term.print('', t('Diese Konten brauchen hier noch eine Anmeldung:'))
    for (const a of waiting) term.print(`  ${signInHint(a)}`)
    for (const c of icloud) term.print(`  plenum icloud ${c.appleId}`)
  } else {
    term.print('', t('Konten'))
    printAccounts(term, state)
  }
  return now.status === 'error' ? 1 : 0
}

export interface CliEnv {
  env: NodeJS.ProcessEnv
  home: string
  variant: AppVariant
  platform?: NodeJS.Platform
  // Sprache des Systems, wenn die Umgebung keine nennt
  systemLocale?: string
  // Für Tests, sonst das Terminal
  input?: NodeJS.ReadableStream
  output?: NodeJS.WritableStream
  errors?: NodeJS.WritableStream
}

export async function runCli(argv: string[], ctx: CliEnv): Promise<number> {
  setLocale(cliLocale(ctx.env, ctx.systemLocale))
  const platform = ctx.platform ?? process.platform
  notRunningText = startHint(platform)
  const out = ctx.output ?? process.stdout
  const errors = ctx.errors ?? process.stderr
  const [command = 'status', arg, arg2] = argv
  if (['help', '--help', '-h'].includes(command)) {
    out.write(`${helpText()}\n`)
    return 0
  }
  // Für die Skripte zum Entfernen: Datenordner dieser Version, Dev-Builds haben einen eigenen
  if (command === 'data-dir') {
    out.write(`${dataDir(ctx.env, ctx.home, ctx.variant, platform)}\n`)
    return 0
  }
  if (['serve', 'update', 'uninstall'].includes(command)) {
    errors.write(`${t('„plenum {command}“ gibt es nur mit dem Befehl aus der Installation (docs/headless.md).', { command })}\n`)
    return 2
  }
  const handlers: Record<string, true> = { status: true, login: true, tenants: true, logout: true, mcp: true, icloud: true, sync: true }
  if (!handlers[command]) {
    errors.write(`${t('Unbekannter Befehl: {command}', { command })}\n\n${helpText()}\n`)
    return 2
  }
  const dir = dataDir(ctx.env, ctx.home, ctx.variant, platform)
  const target = cliAddress(dir, platform)
  if (platform !== 'win32' && target && Buffer.byteLength(target.address) > MAX_SOCKET_PATH) {
    errors.write(`${t('Der Pfad zum Datenordner ist für den Socket zu lang: {path}', { path: target.address })}\n`)
    return 1
  }
  const client = new ServerClient(target?.address, target?.proof)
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
      case 'icloud':
        return await cmdICloud(term, client, arg)
      case 'sync':
        return await cmdSync(term, client, arg, arg2)
      case 'mcp':
        if (arg === 'remote') return await cmdMcpRemote(term, client, arg2)
        printMcp(term, (await client.state()).mcp)
        return 0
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

// Electron als Node ist unter Windows ein Programm ohne eigene Konsole. Die Ausgaben leitet Electron selbst in die
// Konsole, aus der es gestartet wurde, die Eingabe nicht: Node setzt dafür NUL ein, ein Zeichengerät. Dann liest
// der Befehl direkt aus der Konsole (CONIN$). Pipe oder Datei bleiben die Eingabe.
export const needsConsoleInput = (stdin: { isCharacterDevice(): boolean } | undefined): boolean => !stdin || stdin.isCharacterDevice()

function windowsConsoleInput(): NodeJS.ReadableStream | undefined {
  if (process.platform !== 'win32' || process.stdin.isTTY) return undefined
  let stdin: { isCharacterDevice(): boolean } | undefined
  try {
    stdin = fstatSync(0)
  } catch {
    // keine Eingabe vorhanden
  }
  if (!needsConsoleInput(stdin)) return undefined
  try {
    // Als Gerät: Node machte aus „CONIN$“ einen Pfad im aktuellen Ordner
    return new ReadStream(openSync('\\\\.\\CONIN$', 'r+'))
  } catch {
    return undefined
  }
}

export function defaultCliEnv(variant: AppVariant): CliEnv {
  return {
    env: process.env,
    home: homedir(),
    variant,
    systemLocale: process.platform === 'win32' ? Intl.DateTimeFormat().resolvedOptions().locale : undefined,
    input: windowsConsoleInput()
  }
}
