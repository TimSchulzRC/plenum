// Seite des Servermodus (server-mode.ts): Konten mit Status, Konto oder Gastmandant hinzufügen und anmelden.
// Das Anmeldefenster läuft auf dem Server ohne Bildschirm. Zwei Wege führen hierher:
// - Der Befehl „plenum“ (server-cli.ts) über einen Unix-Socket im Datenordner (cli-socket.ts), nur für den
//   Benutzer lesbar, ohne Schlüssel. „plenum login“ liest das Anmeldefenster über /form als Text und füllt es
//   aus (sign-in-form.ts).
// - Als Rückfall der Browser unter /server/<schlüssel> am MCP-Server, nur über 127.0.0.1, vom eigenen Rechner aus
//   per SSH-Tunnel. Die Seite zeigt das Anmeldefenster als Bild und schickt Klicks und Tasten zurück
//   (remote-screen.ts).
//
// Ohne Electron-Abhängigkeiten, damit `pnpm test` die Seite mit erfundenen Konten prüfen kann.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { getLocale, t } from '@shared/i18n'
import { mcpCommand, type McpRemoteInfo } from '@shared/mcp'
import type { AccountStatus, TenantInfo } from '@shared/types'
import type { PlenumAccountState } from '@shared/sync/state'
import type { SecretStorage } from './secret-format'

export const SERVER_PAGE_PREFIX = 'server'

const MAX_BODY = 64 * 1024

// Eingaben für das Anmeldefenster. Tasten nur aus einer festen Liste, Text wird eingefügt.
export type ScreenInput =
  | { type: 'click'; x: number; y: number }
  | { type: 'scroll'; x: number; y: number; dy: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: ScreenKey; shift?: boolean; ctrl?: boolean }

export const SCREEN_KEYS = ['Enter', 'Backspace', 'Delete', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'a'] as const
export type ScreenKey = (typeof SCREEN_KEYS)[number]

export interface ServerAccount {
  id: string
  label: string
  // Mailadresse, für „plenum login <adresse>“. Fehlt bei einem neuen Konto vor der Anmeldung.
  address?: string
  // Gastmandant: Konto, über das die Anmeldung läuft
  parentId?: string
  tenantId?: string
  status: AccountStatus
  statusDetail?: string
  // Offenes Anmeldefenster: Bildnummer, steigt mit jedem neuen Bild
  screen?: { seq: number }
  // Microsoft hat angemeldet, das Fenster ist zu, Plenum löst den Code noch ein und holt die übrigen Tokens
  signingIn?: boolean
}

// Anmeldeseite als Text für die Anmeldung im Terminal (server-cli.ts, sign-in-form.ts). seq steigt, sobald sich
// Text, Felder oder Knöpfe ändern. ref benennt ein Element der Seite, solange sie geladen bleibt.
export interface SignInField {
  ref: string
  label: string
  // Passwort oder Einmalcode: Eingabe verdeckt
  secret: boolean
  // Feld hat schon einen Wert. Den Wert selbst gibt die Seite nicht zurück.
  filled: boolean
}

export interface SignInAction {
  ref: string
  label: string
  // Schickt das Formular ab (Knopf „Weiter“, „Anmelden“)
  primary: boolean
}

export interface SignInPage {
  seq: number
  // Host der Anmeldeseite, z. B. login.microsoftonline.com oder der Anmeldedienst der Firma
  host: string
  text: string[]
  fields: SignInField[]
  actions: SignInAction[]
  // Lädt gerade oder wartet auf Microsoft
  busy: boolean
}

// Werte für Felder der Seite mit dieser seq, danach optional einen Knopf drücken, sonst Enter. keep: ausgefüllte
// Felder, deren Wert die Antwort behält („Enter behält den Wert“). Leert die Seite eines, geht nichts ab.
export interface FormSubmit {
  seq: number
  fields: Record<string, string>
  keep?: string[]
  action?: string
}

// stale: Die Seite hat sich seit seq geändert oder hat Werte wieder geleert, nichts wurde abgeschickt
export type FormResult = 'ok' | 'stale' | 'gone'

export type AbandonResult = 'removed' | 'signed-in' | 'unknown'

// iCloud-Konto für den Befehl „plenum“. needsPassword: kam über Plenum Sync von einem anderen Gerät oder das
// gespeicherte Passwort ließ sich nicht mehr lesen.
export interface ServerICloud {
  id: string
  appleId: string
  label: string
  status: AccountStatus
  statusDetail?: string
  needsPassword?: boolean
}

// Plenum Sync und dazu, wo Plenum Geheimnisse speichert (secrets.ts)
export type ServerSync = PlenumAccountState & { storage: SecretStorage }

// Nur über den Socket des Befehls „plenum“, nicht über die Seite am MCP-Server: Plenum Sync und iCloud-Konten
export interface TerminalDeps {
  sync(): ServerSync
  requestCode(email: string): Promise<void>
  verifyCode(email: string, code: string): Promise<void>
  cancelCode(): void
  signOutSync(): Promise<void>
  icloud(): ServerICloud[]
  // Neues iCloud-Konto oder neues Passwort für ein vorhandenes. Prüft die Anmeldung bei iCloud.
  setICloud(appleId: string, password: string): Promise<string>
  // MCP von überall (mcp/remote.ts), ohne Plenum-Server im Build null
  mcpRemote(): McpRemoteInfo | null
  setMcpRemote(on: boolean): Promise<McpRemoteInfo>
  rotateMcpRemote(): Promise<McpRemoteInfo>
}

// Antwort der Route mcp-remote. name: Name des MCP-Servers für den Befehl von Claude Code
export interface ServerMcpRemote {
  name: string
  info: McpRemoteInfo | null
}

export interface ServerPageDeps {
  accounts(): ServerAccount[]
  // address: Mailadresse, die Microsoft im Anmeldefenster schon einträgt
  addAccount(address?: string): string
  signIn(id: string): void
  cancelSignIn(id: string): void
  removeAccount(id: string): Promise<void> | void
  // Abgebrochene Anmeldung eines neuen Kontos: Fenster schließen und das Konto entfernen, außer Microsoft hat es
  // schon angemeldet (signed-in) oder Plenum weiß das nicht mehr, weil es seitdem neu gestartet ist (unknown)
  abandonSignIn(id: string): Promise<AbandonResult> | AbandonResult
  tenants(id: string): Promise<TenantInfo[]> | TenantInfo[]
  addTenant(id: string, tenantId: string, tenantName?: string): Promise<string> | string
  // Aktuelles Bild des Anmeldefensters als JPEG
  frame(id: string): { seq: number; jpeg: Buffer } | undefined
  input(id: string, ev: ScreenInput): void
  // Anmeldeseite als Text, ohne offenes Anmeldefenster undefined
  form(id: string): Promise<SignInPage | undefined> | SignInPage | undefined
  fill(id: string, submit: FormSubmit): Promise<FormResult> | FormResult
  mcp(): { name: string; url?: string; running: boolean }
  terminal?: TerminalDeps
}

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const num = (v: unknown, max: number): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > max) throw new HttpError(400, 'Ungültige Zahl')
  return v
}

// Eingabe aus dem Browser prüfen, nichts Unbekanntes weitergeben
export function parseScreenInput(raw: unknown): ScreenInput {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  switch (o.type) {
    case 'click':
      return { type: 'click', x: Math.round(num(o.x, 10_000)), y: Math.round(num(o.y, 10_000)) }
    case 'scroll':
      return { type: 'scroll', x: Math.round(num(o.x, 10_000)), y: Math.round(num(o.y, 10_000)), dy: Math.round(num(o.dy, 10_000)) }
    case 'text':
      if (typeof o.text !== 'string' || !o.text || o.text.length > 1000) throw new HttpError(400, 'Ungültiger Text')
      return { type: 'text', text: o.text }
    case 'key':
      if (!SCREEN_KEYS.includes(o.key as ScreenKey)) throw new HttpError(400, 'Unbekannte Taste')
      return { type: 'key', key: o.key as ScreenKey, shift: o.shift === true, ctrl: o.ctrl === true }
    default:
      throw new HttpError(400, 'Unbekannte Eingabe')
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function text(body: Record<string, unknown>, key: string, max = 320): string {
  const v = body[key]
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new HttpError(400, `Ungültig: ${key}`)
  return v
}

// Ablehnung mit Meldung für den Nutzer (Code falsch, Server nicht erreichbar): 422, der Befehl zeigt sie so
async function userError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (e) {
    throw new HttpError(422, (e as Error).message || 'Fehler')
  }
}

const REF = /^\d{1,6}$/
const MAX_FIELDS = 10
const MAX_VALUE = 1000

// Eingaben aus dem Terminal prüfen: nur Verweise auf Elemente und Text, nichts anderes
export function parseFormSubmit(raw: unknown): FormSubmit {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (typeof o.seq !== 'number' || !Number.isInteger(o.seq) || o.seq < 0) throw new HttpError(400, 'Ungültige Seitennummer')
  const fields: Record<string, string> = {}
  const rawFields = o.fields ?? {}
  if (!rawFields || typeof rawFields !== 'object' || Array.isArray(rawFields)) throw new HttpError(400, 'Ungültige Felder')
  const entries = Object.entries(rawFields)
  if (entries.length > MAX_FIELDS) throw new HttpError(400, 'Zu viele Felder')
  for (const [ref, value] of entries) {
    if (!REF.test(ref) || typeof value !== 'string' || value.length > MAX_VALUE) throw new HttpError(400, 'Ungültiges Feld')
    fields[ref] = value
  }
  const keep = o.keep ?? []
  if (!Array.isArray(keep) || keep.length > MAX_FIELDS || keep.some((ref) => typeof ref !== 'string' || !REF.test(ref) || ref in fields)) throw new HttpError(400, 'Ungültige Felder')
  if (o.action !== undefined && (typeof o.action !== 'string' || !REF.test(o.action))) throw new HttpError(400, 'Ungültiger Knopf')
  return { seq: o.seq, fields, keep: keep as string[], action: o.action as string | undefined }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > MAX_BODY) throw new HttpError(413, 'Anfrage zu groß')
    chunks.push(c as Buffer)
  }
  if (!size) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'Kein gültiges JSON')
  }
}

// Der Schlüssel steht in der Adresse: nicht als Referer weitergeben, nicht zwischenspeichern, nicht einbetten
const BASE_HEADERS = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff' }

// rest: Pfad nach /server/<schlüssel>, z. B. „/“, „/state“, „/frame/<id>“
export async function handleServerPage(req: IncomingMessage, res: ServerResponse, rest: string, deps: ServerPageDeps): Promise<void> {
  const send = (status: number, body: string | Buffer | object, type?: string) => {
    if (res.headersSent) return
    const isObj = typeof body === 'object' && !Buffer.isBuffer(body)
    res.writeHead(status, { ...BASE_HEADERS, 'content-type': type ?? (isObj ? 'application/json' : 'text/plain; charset=utf-8') })
    res.end(isObj ? JSON.stringify(body) : body)
  }
  const method = req.method ?? 'GET'
  const [, route = '', id = ''] = rest.split('/')
  const known = (accountId: string) => {
    if (!deps.accounts().some((a) => a.id === accountId)) throw new HttpError(404, 'Konto nicht gefunden')
    return accountId
  }
  try {
    if (method === 'GET' && route === '') {
      res.writeHead(200, {
        ...BASE_HEADERS,
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob:; connect-src 'self'; base-uri 'none'; form-action 'none'"
      })
      res.end(pageHtml())
      return
    }
    if (method === 'GET' && route === 'state') {
      // Ohne laufenden MCP-Server keine Adresse: Der Installer prüft damit, ob das Update läuft
      const { name, url, running } = deps.mcp()
      const term = deps.terminal
      return send(200, {
        accounts: deps.accounts(),
        mcp: url && running ? { url, claude: mcpCommand('claude', name, url), codex: mcpCommand('codex', name, url) } : null,
        ...(term ? { icloud: term.icloud(), sync: term.sync() } : {})
      })
    }
    const term = deps.terminal
    if (term && route === 'sync') {
      if (method === 'GET' && !id) return send(200, term.sync())
      if (method !== 'POST') return send(405, 'Methode nicht erlaubt')
      const body = (await readJson(req)) as Record<string, unknown>
      switch (id) {
        case 'code': {
          const email = text(body, 'email')
          await userError(() => term.requestCode(email))
          return send(200, term.sync())
        }
        case 'verify': {
          const email = text(body, 'email')
          const code = text(body, 'code', 20)
          await userError(() => term.verifyCode(email, code))
          return send(200, term.sync())
        }
        case 'cancel':
          term.cancelCode()
          return send(200, term.sync())
        case 'logout':
          await userError(() => term.signOutSync())
          return send(200, term.sync())
        default:
          return send(404, 'Unbekannte Adresse')
      }
    }
    if (term && route === 'mcp-remote') {
      const name = deps.mcp().name
      if (method === 'GET' && !id) return send(200, { name, info: term.mcpRemote() } satisfies ServerMcpRemote)
      if (method !== 'POST') return send(405, 'Methode nicht erlaubt')
      if (id === 'on' || id === 'off') return send(200, { name, info: await userError(() => term.setMcpRemote(id === 'on')) } satisfies ServerMcpRemote)
      if (id === 'rotate') return send(200, { name, info: await userError(() => term.rotateMcpRemote()) } satisfies ServerMcpRemote)
      return send(404, 'Unbekannte Adresse')
    }
    if (term && route === 'icloud' && method === 'POST') {
      const body = (await readJson(req)) as Record<string, unknown>
      const appleId = text(body, 'appleId')
      const password = text(body, 'password', 200)
      return send(200, { id: await userError(() => term.setICloud(appleId, password)) })
    }
    if (method === 'GET' && route === 'frame') {
      const frame = deps.frame(known(id))
      const after = Number(new URL(req.url ?? '/', 'http://x').searchParams.get('after') ?? -1)
      if (!frame || frame.seq === after) {
        res.writeHead(204, BASE_HEADERS)
        res.end()
        return
      }
      res.writeHead(200, { ...BASE_HEADERS, 'content-type': 'image/jpeg', 'x-seq': String(frame.seq) })
      res.end(frame.jpeg)
      return
    }
    if (method === 'GET' && route === 'tenants') {
      return send(200, await deps.tenants(known(id)))
    }
    if (method === 'GET' && route === 'form') {
      const page = await deps.form(known(id))
      if (!page) {
        res.writeHead(204, BASE_HEADERS)
        res.end()
        return
      }
      return send(200, page)
    }
    if (method !== 'POST') return send(405, 'Methode nicht erlaubt')
    const body = (await readJson(req)) as Record<string, unknown>
    switch (route) {
      case 'add': {
        const address = body.address
        if (address !== undefined && (typeof address !== 'string' || address.length > 320 || !EMAIL.test(address.trim()))) throw new HttpError(400, 'Ungültige Adresse')
        return send(200, { id: deps.addAccount(typeof address === 'string' ? address.trim() : undefined) })
      }
      case 'sign-in':
        deps.signIn(known(id))
        return send(200, {})
      case 'cancel':
        deps.cancelSignIn(known(id))
        return send(200, {})
      case 'remove':
        // Über den Socket auch iCloud-Konten („plenum logout“)
        await deps.removeAccount(term?.icloud().some((c) => c.id === id) ? id : known(id))
        return send(200, {})
      case 'abandon':
        return send(200, { result: await deps.abandonSignIn(known(id)) })
      case 'tenant': {
        const tenantId = body.tenantId
        if (typeof tenantId !== 'string' || !/^[0-9a-f-]{36}$/i.test(tenantId)) throw new HttpError(400, 'Ungültiger Mandant')
        const tenant = (await deps.tenants(known(id))).find((x) => x.tenantId.toLowerCase() === tenantId.toLowerCase())
        if (!tenant) throw new HttpError(404, 'Mandant nicht gefunden')
        return send(200, { id: await deps.addTenant(id, tenant.tenantId, tenant.tenantName) })
      }
      case 'input':
        deps.input(known(id), parseScreenInput(body))
        return send(200, {})
      case 'form': {
        const result = await deps.fill(known(id), parseFormSubmit(body))
        if (result === 'stale') return send(409, 'Die Anmeldeseite hat sich geändert')
        if (result === 'gone') return send(404, 'Kein Anmeldefenster offen')
        return send(200, {})
      }
      default:
        return send(404, 'Unbekannte Adresse')
    }
  } catch (e) {
    if (e instanceof HttpError) return send(e.status, e.message)
    return send(500, (e as Error).message || 'Fehler')
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

// Texte der Seite in der Sprache der App
function texts() {
  return {
    title: t('Plenum ohne Fenster'),
    intro: t('Plenum läuft hier ohne Fenster und stellt den MCP-Server für Agenten auf diesem Rechner bereit. Präsenz, Anrufe und Mitteilungen bleiben aus.'),
    accounts: t('Konten'),
    none: t('Noch kein Konto. Füge eines hinzu und melde dich an.'),
    add: t('Konto hinzufügen'),
    signIn: t('Anmelden'),
    cancel: t('Abbrechen'),
    remove: t('Entfernen'),
    removeConfirm: t('„{name}“ entfernen? Die Anmeldung auf diesem Rechner wird gelöscht, Gastmandanten des Kontos auch.'),
    tenants: t('Gastmandanten'),
    addTenant: t('Hinzufügen'),
    noTenants: t('Keine weiteren Gastmandanten'),
    signInTitle: t('Anmeldung'),
    signInHint: t('Klicke ins Bild und tippe wie gewohnt. Das Fenster schließt sich nach der Anmeldung von selbst.'),
    mcp: t('MCP-Server'),
    mcpOff: t('Der MCP-Server läuft nicht.'),
    copy: t('Kopieren'),
    copied: t('Kopiert'),
    failed: t('Fehlgeschlagen: {error}'),
    status: {
      starting: t('Startet …'),
      'login-required': t('Anmeldung erforderlich'),
      connecting: t('Verbindet …'),
      ready: t('Verbunden'),
      error: t('Fehler')
    } satisfies Record<AccountStatus, string>
  }
}

function pageHtml(): string {
  const tx = texts()
  return `<!doctype html>
<html lang="${getLocale()}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(tx.title)}</title>
<style>
:root { color-scheme: light dark; --bg: #f5f5f5; --card: #fff; --fg: #1f1f1f; --muted: #666; --line: #ddd; --accent: #0f6cbd; --on-accent: #fff; --ok: #107c10; --warn: #bc4b09; --bad: #c50f1f; }
@media (prefers-color-scheme: dark) { :root { --bg: #1b1b1b; --card: #262626; --fg: #eee; --muted: #aaa; --line: #3a3a3a; --accent: #4aa3ef; --on-accent: #0b1a2b; --ok: #54b054; --warn: #f0a050; --bad: #f1707b; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 24px 16px 48px; }
h1 { font-size: 22px; margin: 0 0 4px; }
h2 { font-size: 15px; margin: 28px 0 8px; }
p { margin: 0 0 8px; color: var(--muted); }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 8px; }
.row { display: flex; align-items: center; gap: 12px; padding: 10px 14px; border-top: 1px solid var(--line); flex-wrap: wrap; }
.row:first-child { border-top: 0; }
.row.guest { padding-left: 34px; }
.name { flex: 1 1 200px; min-width: 0; overflow-wrap: anywhere; }
.status { font-size: 13px; }
.status.ready { color: var(--ok); } .status.login-required { color: var(--warn); } .status.error { color: var(--bad); } .status.starting, .status.connecting { color: var(--muted); }
.detail { display: block; font-size: 12px; color: var(--muted); }
button { font: inherit; border: 1px solid var(--line); background: var(--card); color: var(--fg); border-radius: 6px; padding: 5px 12px; cursor: pointer; }
button.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
button:disabled { opacity: .5; cursor: default; }
.empty { padding: 14px; color: var(--muted); }
.tenants { padding: 4px 14px 10px 34px; border-top: 1px dashed var(--line); }
.tenants .row { padding: 6px 0; border: 0; }
#screen { margin-top: 12px; padding: 12px; }
#screen .head { display: flex; align-items: center; gap: 12px; margin-bottom: 8px; }
#screen .head strong { flex: 1; }
#view { position: relative; display: inline-block; max-width: 100%; outline: none; border: 1px solid var(--line); border-radius: 4px; overflow: hidden; background: #fff; }
#view:focus-within { border-color: var(--accent); }
#view img { display: block; max-width: 100%; height: auto; cursor: pointer; user-select: none; -webkit-user-drag: none; }
#kb { position: absolute; left: 0; top: 0; width: 1px; height: 1px; opacity: 0; border: 0; padding: 0; resize: none; }
code { display: block; padding: 8px 10px; background: var(--bg); border-radius: 6px; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
.cmd { display: flex; gap: 8px; align-items: flex-start; padding: 10px 14px; border-top: 1px solid var(--line); }
.cmd:first-child { border-top: 0; }
.cmd code { flex: 1; }
#error { color: var(--bad); min-height: 1.4em; margin-top: 8px; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(tx.title)}</h1>
<p>${escapeHtml(tx.intro)}</p>
<h2>${escapeHtml(tx.accounts)}</h2>
<div class="card" id="accounts"></div>
<div style="margin-top:10px"><button class="primary" id="add">${escapeHtml(tx.add)}</button></div>
<div class="card" id="screen" hidden>
  <div class="head"><strong id="screen-title">${escapeHtml(tx.signInTitle)}</strong><button id="cancel">${escapeHtml(tx.cancel)}</button></div>
  <p>${escapeHtml(tx.signInHint)}</p>
  <div id="view"><img id="img" alt=""><textarea id="kb" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="${escapeHtml(tx.signInTitle)}"></textarea></div>
</div>
<div id="error" role="status"></div>
<h2>${escapeHtml(tx.mcp)}</h2>
<div class="card" id="mcp"></div>
</main>
<script>
const T = ${JSON.stringify(tx).replace(/</g, '\\u003c')};
const base = location.pathname.replace(/\\/+$/, '');
const $ = (id) => document.getElementById(id);
let state = { accounts: [], mcp: null };
let active = null;      // Konto mit offenem Anmeldefenster
let seq = -1;           // zuletzt gezeigtes Bild
let shown = null;       // Konto, dessen Bild gerade zu sehen ist
let openTenants = null; // Konto, dessen Gastmandanten aufgeklappt sind
let tenantList = [];
let chain = Promise.resolve();

function showError(e) { $('error').textContent = e ? T.failed.replace('{error}', e) : ''; }

async function call(method, path, body) {
  const res = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(await res.text() || res.status);
  return res.status === 204 ? null : res.headers.get('content-type')?.includes('json') ? res.json() : res;
}
const post = (path, body) => call('POST', path, body || {}).then((r) => { showError(); return r; }).catch((e) => { showError(e.message); });
// Eingaben der Reihe nach, damit Text und Tasten nicht überholen. Nur an das Fenster, dessen Bild zu sehen ist.
const input = (ev) => { if (active && shown === active) { const id = active; chain = chain.then(() => post('/input/' + id, ev)); } };

// Anderes Anmeldefenster: altes Bild weg, Eingaben erst wieder mit dem ersten Bild des neuen
function select(id) {
  if (id === active) return;
  active = id; seq = -1; shown = null;
  $('img').removeAttribute('src');
}

function el(tag, attrs, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) if (k === 'onclick') n.onclick = v; else if (v !== undefined && v !== false) n.setAttribute(k, v === true ? '' : v);
  for (const c of children) if (c !== null && c !== undefined) n.append(c);
  return n;
}

function render() {
  const list = $('accounts');
  list.replaceChildren();
  if (!state.accounts.length) list.append(el('div', { class: 'empty' }, T.none));
  const mains = state.accounts.filter((a) => !a.parentId);
  const ordered = mains.flatMap((m) => [m, ...state.accounts.filter((a) => a.parentId === m.id)]);
  for (const a of ordered) {
    const row = el('div', { class: 'row' + (a.parentId ? ' guest' : '') },
      el('div', { class: 'name' }, a.label, el('span', { class: 'detail status ' + a.status }, T.status[a.status] + (a.statusDetail && a.status === 'error' ? ' – ' + a.statusDetail : ''))));
    if (!a.parentId && (a.status === 'ready' || a.status === 'connecting')) row.append(el('button', { onclick: () => toggleTenants(a.id) }, T.tenants));
    if (a.status === 'login-required' || a.status === 'error') row.append(el('button', { class: 'primary', onclick: () => post('/sign-in/' + a.id).then(() => { show(a.id); refresh(); }) }, T.signIn));
    row.append(el('button', { onclick: () => confirm(T.removeConfirm.replace('{name}', a.label)) && post('/remove/' + a.id).then(refresh) }, T.remove));
    list.append(row);
    if (openTenants === a.id) {
      const box = el('div', { class: 'tenants' });
      const known = new Set(state.accounts.filter((x) => x.parentId === a.id).map((x) => x.tenantId));
      const guests = tenantList.filter((x) => x.guest && !known.has(x.tenantId));
      if (!guests.length) box.append(el('div', { class: 'detail' }, T.noTenants));
      for (const g of guests) box.append(el('div', { class: 'row' }, el('div', { class: 'name' }, g.tenantName || g.tenantId), el('button', { onclick: () => post('/tenant/' + a.id, { tenantId: g.tenantId }).then(refresh) }, T.addTenant)));
      list.append(box);
    }
  }
  // Anmeldung fertig oder abgebrochen: Bild ausblenden
  if (active && !state.accounts.some((a) => a.id === active && a.screen)) select(null);
  $('screen').hidden = !active;
  if (active) $('screen-title').textContent = T.signInTitle + ': ' + (state.accounts.find((a) => a.id === active)?.label || '');
  const mcp = $('mcp');
  mcp.replaceChildren();
  if (!state.mcp) mcp.append(el('div', { class: 'empty' }, T.mcpOff));
  else for (const text of [state.mcp.url, state.mcp.claude, state.mcp.codex]) {
    const b = el('button', { onclick: () => navigator.clipboard?.writeText(text).then(() => { b.textContent = T.copied; setTimeout(() => (b.textContent = T.copy), 1500); }) }, T.copy);
    mcp.append(el('div', { class: 'cmd' }, el('code', {}, text), b));
  }
}

async function toggleTenants(id) {
  if (openTenants === id) { openTenants = null; return render(); }
  try { tenantList = await call('GET', '/tenants/' + id); openTenants = id; render(); } catch (e) { showError(e.message); }
}

function show(id) { select(id); render(); $('kb').focus(); }

async function refresh() {
  try {
    state = await call('GET', '/state');
    // Neues Anmeldefenster ohne gewähltes: das erste zeigen
    if (!active) select(state.accounts.find((a) => a.screen)?.id ?? null);
    render();
  } catch (e) { showError(e.message); }
}

let objectUrl;
async function pullFrame() {
  const id = active;
  if (id) {
    try {
      const res = await fetch(base + '/frame/' + id + '?after=' + seq);
      if (res.status === 200) {
        const blob = await res.blob();
        // Inzwischen ein anderes Fenster gewählt: dieses Bild nicht zeigen
        if (id !== active) throw 0;
        seq = Number(res.headers.get('x-seq'));
        const url = URL.createObjectURL(blob);
        $('img').src = url;
        shown = id;
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        objectUrl = url;
      }
    } catch {}
  }
  setTimeout(pullFrame, active ? 250 : 1000);
}

// Klick ins Bild: Position im Fenster auf dem Server
function point(e) {
  const img = $('img');
  const r = img.getBoundingClientRect();
  return { x: Math.round((e.clientX - r.left) * img.naturalWidth / r.width), y: Math.round((e.clientY - r.top) * img.naturalHeight / r.height) };
}
$('img').addEventListener('mousedown', (e) => { e.preventDefault(); $('kb').focus(); input({ type: 'click', ...point(e) }); });
$('img').addEventListener('wheel', (e) => { e.preventDefault(); input({ type: 'scroll', ...point(e), dy: Math.round(e.deltaY) }); }, { passive: false });
const KEYS = new Set(['Enter', 'Backspace', 'Delete', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
$('kb').addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (KEYS.has(e.key)) { e.preventDefault(); input({ type: 'key', key: e.key, shift: e.shiftKey }); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); input({ type: 'key', key: 'a', ctrl: true }); }
});
// Getippter und eingefügter Text kommt über das Textfeld, auch mit Bildschirmtastatur und Eingabemethoden
$('kb').addEventListener('input', (e) => {
  if (e.isComposing) return;
  const text = $('kb').value;
  $('kb').value = '';
  if (text) input({ type: 'text', text });
});
$('kb').addEventListener('compositionend', () => { const text = $('kb').value; $('kb').value = ''; if (text) input({ type: 'text', text }); });
$('add').onclick = () => post('/add').then((r) => { if (r) select(r.id); refresh(); });
$('cancel').onclick = () => { const id = active; select(null); post('/cancel/' + id).then(refresh); };

refresh();
setInterval(refresh, 2000);
pullFrame();
</script>
</body>
</html>`
}
