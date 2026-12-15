// Werkzeuge des lokalen MCP-Servers. Alle lesen nur, außer set_out_of_office (draft_mail kommt aus agent/app-tools.ts). Die Daten kommen über McpAccount aus den
// laufenden Konten (siehe source.ts). Ohne Electron-Abhängigkeiten, damit `pnpm test` die
// Werkzeuge mit Testkonten prüfen kann.
import type {
  AccountInfo,
  ActivityItem,
  CalendarEvent,
  CallLogEntry,
  CallNote,
  CallNoteInfo,
  ChatSummary,
  DriveEntry,
  DriveLocation,
  DrivePage,
  DriveSources,
  MailAddress,
  MailFolder,
  MailFolderKind,
  MailMessage,
  MailSummary,
  Message,
  OutOfOffice,
  OutOfOfficeAudience,
  Person,
  Team
} from '@shared/types'
import { outOfOfficeState, replyHtml, replyText } from '@shared/out-of-office'
import type { MailQuery } from '../engine/mail'
import type { ReadFormat } from '../engine/drive'
import type { ToolDef, ToolResult } from './protocol'

export interface Page<T> {
  items: T[]
  // URL der nächstälteren Seite, wie sie der Chat-Dienst liefert
  older?: string
}

// Inhalt einer geladenen Datei: ganz im Speicher oder als Strom, den saveFile direkt in die Datei
// schreibt. Große Dateien aus OneDrive und SharePoint kommen als Strom, ohne Größengrenze.
export type FileBody = Uint8Array | AsyncIterable<Uint8Array>

export interface Download {
  data: FileBody
  contentType: string
}

export interface McpAccount {
  id: string
  info(): AccountInfo
  chats(): ChatSummary[]
  teams(): Team[]
  name(mri: string): string | undefined
  // Bekannte Person zur MRI (Name, Mailadresse), ohne Abruf
  person?(mri: string): Person | undefined
  // Profil zur MRI, wenn nötig aus dem Verzeichnis
  profile?(mri: string): Promise<Person | undefined>
  // Neueste zuerst oder in beliebiger Reihenfolge; older ist die Adresse der älteren Seite
  messages(conversationId: string, pageSize: number, older?: string): Promise<Page<Message>>
  callLog(pageSize: number, older?: string): Promise<Page<CallLogEntry>>
  activity(): Promise<ActivityItem[]>
  calendar(start: number, end: number): Promise<CalendarEvent[]>
  searchPeople(query: string): Promise<Person[]>
  download(url: string): Promise<Download>
  // E-Mail über Graph oder Outlook REST (engine/mail.ts). hasMail ist false, solange es noch keinen
  // Token dafür gibt.
  hasMail(): boolean
  mailFolders(): Promise<MailFolder[]>
  // next ist die Folgeseite aus der vorigen Antwort. Sie bleibt im Prozess, der Agent sieht sie nie.
  mailQuery(q: MailQuery, next?: string): Promise<{ items: MailSummary[]; next?: string }>
  mail(id: string): Promise<McpMail>
  mailAttachment(messageId: string, attachmentId: string): Promise<{ name: string; contentType?: string; data: Uint8Array }>
  // OneDrive und SharePoint über Graph (engine/drive.ts), nur Hauptkonten. next ist die Folgeseite aus der
  // vorigen Antwort, sie bleibt im Prozess.
  driveSources(): Promise<DriveSources>
  listDrive(loc: DriveLocation, next?: string): Promise<DrivePage>
  driveFile(driveId: string, itemId: string, format: ReadFormat): Promise<{ name: string; contentType?: string; data: FileBody; convertedFrom?: string }>
  // Abwesenheit (automatische Antworten) im Postfach des Kontos. set liefert den neuen Stand.
  outOfOffice(): Promise<OutOfOffice>
  setOutOfOffice(o: OutOfOffice): Promise<OutOfOffice>
}

// Eine Mail für den Agenten: der Text schon als Klartext (HTML umgewandelt in source.ts)
export type McpMail = Omit<MailMessage, 'bodyType' | 'body' | 'inlineImages'> & { text: string }

export interface ToolDeps {
  accounts(): McpAccount[]
  // Legt eine heruntergeladene Datei lokal ab und gibt den Pfad zurück
  saveFile(name: string, data: FileBody): Promise<string>
  // Mitschriften auf dem Mac (Experiment callNotesLab), null, wenn das Experiment aus ist
  callNotes?(): { list(): CallNoteInfo[]; get(id: string): CallNote | null } | null
  now?(): number
}

// Fehler, dessen Meldung so an den Agenten geht.
export class ToolError extends Error {
  readonly expected = true
}

const DAY = 86_400_000
const MAX_TEXT = 4000
const MAX_INLINE_IMAGE = 4 * 1024 * 1024
const MAX_INLINE_TEXT = 200_000
const MAX_MAIL_TEXT = 20_000

// ---------- Hilfen ----------

const pad = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, '0')

// Ortszeit mit Versatz, z. B. 2026-11-25T14:03:00+01:00
export function localIso(ms: number | undefined): string | undefined {
  if (!ms) return undefined
  const d = new Date(ms)
  const off = -d.getTimezoneOffset()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${off >= 0 ? '+' : '-'}${pad(off / 60)}:${pad(off % 60)}`
}

// Datum (Ortszeit, Tagesbeginn) oder Zeitpunkt nach ISO 8601
export function parseTime(v: unknown, field: string): number | undefined {
  if (v == null || v === '') return undefined
  const s = String(v).trim()
  const d = s.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (d) return new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3])).getTime()
  const t = Date.parse(s)
  if (Number.isNaN(t)) throw new ToolError(`${field}: „${s}“ ist kein Datum. Erwartet wird z. B. 2026-11-25 oder 2026-11-25T14:00:00+01:00.`)
  return t
}

// Wie parseTime, dazu „15:00“ für heute um diese Uhrzeit
function parseWhen(v: unknown, field: string, now: number): number | undefined {
  const m = typeof v === 'string' ? v.trim().match(/^(\d{1,2}):(\d{2})$/) : null
  if (!m) return parseTime(v, field)
  if (Number(m[1]) > 23 || Number(m[2]) > 59) throw new ToolError(`${field}: „${m[0]}“ ist keine Uhrzeit`)
  const d = new Date(now)
  d.setHours(Number(m[1]), Number(m[2]), 0, 0)
  return d.getTime()
}

function int(v: unknown, def: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  if (!Number.isFinite(n)) return def
  return Math.min(max, Math.max(min, Math.floor(n)))
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)} … [gekürzt, ${s.length} Zeichen]` : s
}

function words(q: string | undefined): string[] {
  return (q ?? '').toLowerCase().split(/\s+/).filter(Boolean)
}

function matchesAll(haystack: string, ws: string[]): boolean {
  const h = haystack.toLowerCase()
  return ws.every((w) => h.includes(w))
}

// Cursor für ältere Seiten: Adresse des Chat-Dienstes, gebunden an die Unterhaltung
export function encodeCursor(conversationId: string, url: string): string {
  return Buffer.from(JSON.stringify({ c: conversationId, u: url })).toString('base64url')
}

export function decodeCursor(cursor: string, conversationId: string): string {
  try {
    const o = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (o?.c === conversationId && typeof o.u === 'string') return o.u
  } catch {
    /* unten */
  }
  throw new ToolError('cursor passt nicht zu dieser Unterhaltung. Nimm next_cursor aus der letzten Antwort für dieselbe conversation_id.')
}

async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker))
  return out
}

// Bilder im Nachrichtentext liegen im Async Media Service von Teams
const AMS_HOST = /(^|\.)(asm\.skype\.com|asyncgw\.teams\.microsoft\.com)$|\.ams\./
export function imageUrls(html: string): string[] {
  const out: string[] = []
  for (const m of html.matchAll(/<img\b[^>]*?\bsrc="([^"]+)"/gi)) {
    const src = m[1].replace(/&amp;/g, '&')
    try {
      if (AMS_HOST.test(new URL(src).hostname)) out.push(src)
    } catch {
      /* keine URL */
    }
  }
  return [...new Set(out)]
}

// ---------- Konten ----------

export function label(a: McpAccount): string {
  const i = a.info()
  return i.upn || i.label
}

function resolveAccounts(deps: ToolDeps, arg: unknown): McpAccount[] {
  const all = deps.accounts()
  if (all.length === 0) throw new ToolError('In Plenum ist kein Konto angemeldet.')
  const q = str(arg)?.toLowerCase()
  if (!q) return all
  const exact = all.filter((a) => {
    const i = a.info()
    return a.id.toLowerCase() === q || i.upn?.toLowerCase() === q
  })
  if (exact.length) return exact
  const loose = all.filter((a) => {
    const i = a.info()
    return [i.label, i.displayName, i.upn, i.tenantName].some((s) => s?.toLowerCase().includes(q))
  })
  if (loose.length === 1) return loose
  const list = all.map((a) => `${label(a)} (id ${a.id})`).join(', ')
  if (loose.length > 1) throw new ToolError(`„${arg}“ passt auf mehrere Konten: ${loose.map(label).join(', ')}. Nimm die E-Mail-Adresse oder die id.`)
  throw new ToolError(`Kein Konto passt auf „${arg}“. Vorhanden: ${list}.`)
}

function readyAccounts(deps: ToolDeps, arg: unknown): { ready: McpAccount[]; warnings: string[] } {
  const ready: McpAccount[] = []
  const warnings: string[] = []
  for (const a of resolveAccounts(deps, arg)) {
    const i = a.info()
    if (i.status === 'ready') ready.push(a)
    else warnings.push(`${label(a)}: nicht verbunden (${i.status}${i.statusDetail ? `, ${i.statusDetail}` : ''})`)
  }
  if (ready.length === 0) throw new ToolError(`Kein passendes Konto ist verbunden. ${warnings.join('; ')}`)
  return { ready, warnings }
}

// Konten mit eigenem Postfach. Gastmandanten teilen sich das Postfach ihres Hauptkontos.
function mailboxAccounts(deps: ToolDeps, arg: unknown): { ready: McpAccount[]; warnings: string[] } {
  const { ready, warnings } = readyAccounts(deps, arg)
  const own = ready.filter((a) => !a.info().parentId)
  if (!own.length) throw new ToolError('Gastmandanten haben kein eigenes Postfach. Nimm das Hauptkonto aus list_accounts.')
  return { ready: own, warnings }
}

function formatOutOfOffice(o: OutOfOffice, now: number): Record<string, unknown> {
  return {
    state: outOfOfficeState(o, now),
    status: o.status,
    start: o.status === 'scheduled' ? localIso(o.start) : undefined,
    end: o.status === 'scheduled' ? localIso(o.end) : undefined,
    message: replyText(o.internalMessage) || undefined,
    external_audience: o.externalAudience,
    external_message: o.externalAudience !== 'none' ? replyText(o.externalMessage) || undefined : undefined
  }
}

const AUDIENCES: OutOfOfficeAudience[] = ['none', 'contactsOnly', 'all']

function baseId(conversationId: string): string {
  return conversationId.replace(/;messageid=\d+$/, '')
}

function knows(a: McpAccount, conversationId: string): boolean {
  const id = baseId(conversationId)
  return a.chats().some((c) => c.id === id) || a.teams().some((t) => t.channels.some((c) => c.id === id))
}

export function accountFor(deps: ToolDeps, conversationId: string, arg: unknown): McpAccount {
  const { ready } = readyAccounts(deps, arg)
  const found = ready.filter((a) => knows(a, conversationId))
  if (found.length) return found[0]
  if (ready.length === 1) return ready[0]
  throw new ToolError(`Die Unterhaltung ${conversationId} ist in keinem Konto bekannt. Gib account an.`)
}

// ---------- Unterhaltungen ----------

interface ConvRef {
  account: McpAccount
  id: string
  kind: string
  title: string
  team?: string
  members?: string[]
  lastActivity: number
  unread: boolean
  lastMessage?: ChatSummary['lastMessage']
}

function conversations(a: McpAccount): ConvRef[] {
  const out: ConvRef[] = []
  for (const c of a.chats()) {
    if (c.kind === 'channel' || c.kind === 'system' || c.hidden) continue
    const members = c.members.map((m) => c.memberNames?.[m] || a.name(m) || '').filter(Boolean)
    out.push({ account: a, id: c.id, kind: c.kind, title: c.title, members, lastActivity: c.lastActivity, unread: c.unread, lastMessage: c.lastMessage })
  }
  for (const t of a.teams()) {
    for (const ch of t.channels) {
      out.push({ account: a, id: ch.id, kind: 'channel', title: `${t.displayName} › ${ch.displayName}`, team: t.displayName, lastActivity: ch.lastActivity ?? 0, unread: ch.unread })
    }
  }
  return out
}

function titleOf(a: McpAccount, conversationId: string): { title?: string; kind?: string } {
  const c = conversations(a).find((x) => x.id === baseId(conversationId))
  return { title: c?.title, kind: c?.kind }
}

const KINDS = ['all', 'chat', 'oneOnOne', 'group', 'meeting', 'channel', 'self']

function kindMatches(kind: string, filter: string): boolean {
  if (filter === 'all') return true
  if (filter === 'chat') return kind !== 'channel'
  return kind === filter
}

// ---------- Nachrichten ----------

function formatMessage(m: Message, a: McpAccount, maxText = MAX_TEXT): Record<string, unknown> {
  const o: Record<string, unknown> = { id: m.id, time: localIso(m.time), from: m.fromName || a.name(m.from) || m.from || undefined }
  if (m.isMine) o.mine = true
  if (m.parentId && m.parentId !== m.id) o.reply_to = m.parentId
  if (m.kind === 'deleted') return { ...o, deleted: true }
  if (m.kind === 'system' || m.kind === 'call') return { ...o, event: m.systemText || m.kind }
  if (m.subject) o.subject = m.subject
  o.text = clip(m.text, maxText)
  if (m.importance) o.importance = m.importance
  if (m.editedTime) o.edited = localIso(m.editedTime)
  if (m.attachments.length) o.files = m.attachments.map((f) => ({ name: f.name, type: f.fileType, size: f.size, url: f.url }))
  const images = imageUrls(m.html)
  if (images.length) o.images = images
  if (m.reactions.length) o.reactions = m.reactions.map((r) => ({ reaction: r.key, by: r.users.map((u) => a.name(u.mri) || u.mri) }))
  return o
}

// Seiten des Chat-Dienstes holen, bis limit Nachrichten da sind oder since erreicht ist.
async function readMessages(
  a: McpAccount,
  conversationId: string,
  opts: { limit: number; since?: number; older?: string; maxPages?: number }
): Promise<{ messages: Message[]; older?: string }> {
  const out: Message[] = []
  let older = opts.older
  let first = true
  for (let page = 0; page < (opts.maxPages ?? 50) && out.length < opts.limit; page++) {
    if (!first && !older) break
    first = false
    const want = Math.min(200, opts.limit - out.length)
    const res = await a.messages(conversationId, want, older)
    older = res.older
    let reachedSince = false
    for (const m of res.items) {
      if (opts.since && m.time && m.time < opts.since) reachedSince = true
      else out.push(m)
    }
    if (reachedSince) {
      older = undefined
      break
    }
    if (res.items.length === 0) break
  }
  out.sort((x, y) => y.time - x.time || Number(y.id) - Number(x.id))
  return { messages: out.slice(0, opts.limit), older }
}

interface ScanOpts {
  accountArg: unknown
  conversationId?: string
  since: number
  until?: number
  maxConversations: number
  kind: string
}

interface ScanResult {
  found: { account: McpAccount; conv: { id: string; title: string; kind: string }; messages: Message[] }[]
  scanned: number
  skipped: number
  errors: string[]
  warnings: string[]
}

// Liest die Nachrichten der zuletzt aktiven Unterhaltungen ab since. Grundlage für Suche und Dateiliste.
async function scan(deps: ToolDeps, o: ScanOpts): Promise<ScanResult> {
  let targets: { account: McpAccount; id: string; title: string; kind: string }[]
  let warnings: string[] = []
  if (o.conversationId) {
    const a = accountFor(deps, o.conversationId, o.accountArg)
    const t = titleOf(a, o.conversationId)
    targets = [{ account: a, id: o.conversationId, title: t.title ?? o.conversationId, kind: t.kind ?? 'unknown' }]
  } else {
    const r = readyAccounts(deps, o.accountArg)
    warnings = r.warnings
    // Kanäle ohne bekannte letzte Aktivität zählen mit, landen aber hinten
    targets = r.ready
      .flatMap(conversations)
      .filter((c) => kindMatches(c.kind, o.kind) && (c.lastActivity === 0 || c.lastActivity >= o.since))
      .sort((x, y) => y.lastActivity - x.lastActivity)
      .map((c) => ({ account: c.account, id: c.id, title: c.title, kind: c.kind }))
  }
  const chosen = targets.slice(0, o.maxConversations)
  const errors: string[] = []
  const found = await pool(chosen, 4, async (t) => {
    try {
      const { messages } = await readMessages(t.account, t.id, { limit: 1000, since: o.since, maxPages: 5 })
      return { account: t.account, conv: { id: t.id, title: t.title, kind: t.kind }, messages: messages.filter((m) => !o.until || m.time <= o.until) }
    } catch (e) {
      if (errors.length < 5) errors.push(`${t.title}: ${(e as Error).message}`)
      return { account: t.account, conv: { id: t.id, title: t.title, kind: t.kind }, messages: [] }
    }
  })
  return { found, scanned: chosen.length, skipped: targets.length - chosen.length, errors, warnings }
}

// ---------- Dateien ----------

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|xml|html?|log|ya?ml|ini|cfg|conf|sql|js|ts|tsx|jsx|py|java|cs|go|rs|rb|php|sh|bat|ps1|css|svg|eml|vtt|srt)$/i

function isText(type: string, name: string): boolean {
  // xml nur als eigener Typ (application/xml, image/svg+xml), nicht in Office-Typen wie …openxmlformats…
  return /^text\/|json|(^|[/+])xml$|javascript|csv|yaml|x-sh/i.test(type) || TEXT_EXT.test(name)
}

function fileNameFrom(url: string): string {
  try {
    const u = new URL(url)
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '')
    if (/\/views\/(imgo|imgpsh|imgpsh_fullsize)/.test(u.pathname)) return 'bild'
    return last || 'datei'
  } catch {
    return 'datei'
  }
}

function extFor(type: string): string {
  const m: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'application/pdf': '.pdf' }
  return m[type.split(';')[0].trim().toLowerCase()] ?? ''
}

// Datei lokal ablegen und so zurückgeben, wie der Agent sie am besten liest: Text direkt, Bilder als
// Bild, alles andere als Pfad.
async function fileResult(deps: ToolDeps, rawName: string, contentType: string, body: FileBody, extra: Record<string, unknown> = {}): Promise<ToolResult> {
  const type = contentType.split(';')[0].trim().toLowerCase() || 'application/octet-stream'
  let name = rawName.replace(/[/\\:]/g, '_')
  if (!/\.[a-z0-9]{1,6}$/i.test(name)) name += extFor(type)
  // Ein Strom geht direkt in die Datei. Nebenbei zählt er die Bytes und behält den Anfang für Bild und Text.
  let size = 0
  let head: Uint8Array = new Uint8Array()
  let path: string
  if (body instanceof Uint8Array) {
    path = await deps.saveFile(name, body)
    size = body.byteLength
    head = body
  } else {
    const chunks: Uint8Array[] = []
    let kept = 0
    const counted = async function* () {
      for await (const chunk of body) {
        size += chunk.byteLength
        if (kept <= MAX_INLINE_IMAGE) {
          chunks.push(chunk)
          kept += chunk.byteLength
        }
        yield chunk
      }
    }
    path = await deps.saveFile(name, counted())
    head = Buffer.concat(chunks)
  }
  const info = { name, ...extra, type, size, saved_to: path }
  if (type.startsWith('image/') && type !== 'image/svg+xml' && size <= MAX_INLINE_IMAGE) {
    return {
      content: [
        { type: 'text', text: JSON.stringify(info) },
        { type: 'image', data: Buffer.from(head).toString('base64'), mimeType: type }
      ]
    }
  }
  if (isText(type, name)) {
    const text = new TextDecoder('utf-8').decode(head)
    // Vom Strom liegt nur der Anfang im Speicher (über 4 MB), das sind weit mehr als MAX_INLINE_TEXT Zeichen
    const shown = head.byteLength < size ? `${text.slice(0, MAX_INLINE_TEXT)} … [gekürzt, die ganze Datei liegt unter saved_to]` : clip(text, MAX_INLINE_TEXT)
    return { content: [{ type: 'text', text: JSON.stringify({ ...info, text: shown }) }] }
  }
  return { content: [{ type: 'text', text: JSON.stringify({ ...info, note: 'Binärdatei. Den Inhalt unter saved_to mit einem passenden Werkzeug lesen.' }) }] }
}

// ---------- OneDrive und SharePoint ----------

// Konten mit eigenem OneDrive und SharePoint. Gastmandanten liest die App (noch) nicht, ihr Graph-Token fehlt.
function driveAccounts(deps: ToolDeps, arg: unknown): { ready: McpAccount[]; warnings: string[] } {
  const { ready, warnings } = readyAccounts(deps, arg)
  const own = ready.filter((a) => !a.info().parentId)
  if (!own.length) throw new ToolError('Dateien in Gastmandanten sind noch nicht abrufbar. Nimm das Hauptkonto aus list_accounts.')
  return { ready: own, warnings }
}

function formatEntry(e: DriveEntry, a?: McpAccount): Record<string, unknown> {
  return {
    name: e.name,
    type: e.folder ? 'folder' : e.package ? 'notebook' : 'file',
    drive_id: e.driveId,
    item_id: e.id,
    account: a ? label(a) : undefined,
    location: e.location,
    size: e.size,
    items: e.childCount,
    modified: localIso(e.modified),
    modified_by: e.modifiedBy,
    shared_by: e.sharedBy,
    snippet: e.snippet,
    web_url: e.webUrl
  }
}

const DRIVE_PLACES = ['onedrive', 'recent', 'shared'] as const

// Probiert die Konten der Reihe nach (IDs gelten nur im Mandanten ihres Kontos). Scheitern alle, zählt der
// erste Fehler außer „nicht gefunden“: ein 404 aus einem fremden Mandanten verdeckt sonst den echten Grund.
async function firstAccount<T>(accounts: McpAccount[], fn: (a: McpAccount) => Promise<T>): Promise<{ a: McpAccount; value: T }> {
  let err: unknown
  for (const a of accounts) {
    try {
      return { a, value: await fn(a) }
    } catch (e) {
      if (!err || ((err as { status?: number }).status === 404 && (e as { status?: number }).status !== 404)) err = e
    }
  }
  const status = (err as { status?: number })?.status
  const hint = status === 403 ? ' Vielleicht erlaubt der Mandant diese Datei nur im Browser (web_url).' : ''
  throw new ToolError(`${(err as Error)?.message ?? 'Nicht gefunden'}${hint}`)
}

// Folgeseiten bleiben im Prozess (Graph-Adressen mit Token-Zugriff), der Agent bekommt nur einen Schlüssel
class DriveCursors {
  private map = new Map<string, { accountId: string; loc: DriveLocation; next: string }>()
  put(accountId: string, loc: DriveLocation, next: string | undefined): string | undefined {
    if (!next) return undefined
    const key = crypto.randomUUID()
    this.map.set(key, { accountId, loc, next })
    if (this.map.size > 500) this.map.delete(this.map.keys().next().value!)
    return key
  }
  take(key: string): { accountId: string; loc: DriveLocation; next: string } {
    const c = this.map.get(key)
    if (!c) throw new ToolError('cursor ist unbekannt oder abgelaufen. Ruf list_drive_folder ohne cursor neu auf.')
    return c
  }
}

// ---------- E-Mail ----------

const MAIL_ALL = ['all', 'alle', '*']
// Standardordner, wie sie Graph in der Adresse versteht (engine/mail.ts übersetzt für Outlook)
const MAIL_KINDS: MailFolderKind[] = ['inbox', 'drafts', 'sentitems', 'archive', 'deleteditems', 'junkemail']

function addr(a: MailAddress | undefined): string | undefined {
  if (!a) return undefined
  if (!a.address) return a.name
  return a.name && a.name.toLowerCase() !== a.address.toLowerCase() ? `${a.name} <${a.address}>` : a.address
}

function addrs(list: MailAddress[], max = 20): string[] | undefined {
  if (!list.length) return undefined
  const out = list.slice(0, max).map(addr).filter((x): x is string => !!x)
  if (list.length > max) out.push(`… ${list.length - max} weitere`)
  return out
}

// Konten, deren Postfach erreichbar ist. Ohne Mail-Token gibt es nur einen Hinweis.
export function mailAccounts(deps: ToolDeps, arg: unknown): { ready: McpAccount[]; warnings: string[] } {
  const r = readyAccounts(deps, arg)
  const ready = r.ready.filter((a) => a.hasMail())
  const warnings = [
    ...r.warnings,
    ...r.ready.filter((a) => !a.hasMail()).map((a) => `${label(a)}: Für dieses Konto gibt es noch keinen Zugriff auf E-Mails`)
  ]
  if (ready.length === 0) throw new ToolError(`Kein passendes Konto hat Zugriff auf E-Mails. ${warnings.join('; ')}. In ein paar Minuten erneut versuchen.`)
  return { ready, warnings }
}

// Ordner als Standardname (inbox, sentitems …), id oder Anzeigename. undefined heißt ganzes Postfach.
function resolveFolder(arg: string | undefined, folders: MailFolder[]): { id?: string; name?: string } | string {
  if (!arg || MAIL_ALL.includes(arg.toLowerCase())) return {}
  const q = arg.toLowerCase()
  const kind = MAIL_KINDS.find((k) => k === q)
  if (kind) return { id: kind, name: folders.find((f) => f.kind === kind)?.name ?? kind }
  const byId = folders.find((f) => f.id === arg)
  if (byId) return { id: byId.id, name: byId.name }
  const exact = folders.filter((f) => f.name.toLowerCase() === q)
  const loose = exact.length ? exact : folders.filter((f) => f.name.toLowerCase().includes(q))
  if (loose.length === 1) return { id: loose[0].id, name: loose[0].name }
  if (loose.length > 1) return `„${arg}“ passt auf mehrere Ordner: ${loose.map((f) => f.name).join(', ')}`
  return `Kein Ordner „${arg}“. Vorhanden: ${folders.map((f) => f.name).join(', ')}`
}

function formatMailSummary(m: MailSummary, a: McpAccount, folderName?: string): Record<string, unknown> {
  return {
    message_id: m.id,
    account: label(a),
    folder: folderName,
    received: localIso(m.received),
    from: addr(m.from),
    to: addrs(m.to, 10),
    subject: m.subject,
    preview: m.preview ? clip(m.preview, 300) : undefined,
    unread: !m.isRead || undefined,
    attachments: m.hasAttachments || undefined,
    importance: m.importance !== 'normal' ? m.importance : undefined,
    flagged: m.flagged || undefined,
    draft: m.isDraft || undefined
  }
}

// Gastkonten in weiteren Mandanten lesen dasselbe Heimatpostfach (die Mail-Tokens gehören zum
// Heimatmandanten). Ergebnisse zählen deshalb je Postfach nur einmal, und der 404 eines Mandanten ohne
// Postfach fällt weg, sobald dasselbe Postfach über ein anderes Konto antwortet.
const mailbox = (a: McpAccount) => (a.info().upn || a.id).toLowerCase()

class MailErrors {
  private list: { box: string; text: string }[] = []
  private ok = new Set<string>()
  add(a: McpAccount, text: string): void {
    this.list.push({ box: mailbox(a), text: `${label(a)}: ${text}` })
  }
  done(a: McpAccount): void {
    this.ok.add(mailbox(a))
  }
  result(): string[] | undefined {
    const out = [...new Set(this.list.filter((e) => !this.ok.has(e.box)).map((e) => e.text))]
    return out.length ? out : undefined
  }
}

function uniqueBy<T>(list: T[], key: (x: T) => string): T[] {
  const seen = new Set<string>()
  return list.filter((x) => {
    const k = key(x)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

interface MailRun {
  query?: string
  folderArg?: string
  since?: number
  until?: number
  unreadOnly: boolean
  limit: number
}

// Seiten, die eine Suche je Konto höchstens liest. Sie filtert ungelesen und den genauen Zeitraum
// erst hier, eine Seite kann dabei ganz wegfallen.
const MAX_MAIL_PAGES = 5

// Fragt die Konten (je Postfach die Anfragen nacheinander, Exchange drosselt bei vielen gleichzeitigen)
// und führt die Treffer zusammen, neueste zuerst. Jedes Konto liefert limit + 1 Mails, so ist die
// jüngste nicht gezeigte bekannt. Beim Auflisten filtert und sortiert Exchange genau nach Eingang,
// next_until beginnt dann mit der Sekunde dieser Mail (Mails derselben Sekunde kommen ein zweites
// Mal, keine fehlt). Die Suche sortiert Exchange nach Sendezeit, dort gibt es kein next_until.
async function runMailQuery(deps: ToolDeps, accountArg: unknown, o: MailRun): Promise<Record<string, unknown>> {
  const { ready, warnings } = mailAccounts(deps, accountArg)
  const errors = new MailErrors()
  const want = o.limit + 1
  const passes = (m: MailSummary) => (!o.since || m.received >= o.since) && (!o.until || m.received < o.until) && (!o.unreadOnly || m.isRead === false)
  const lists = await pool(ready, 2, async (a) => {
    try {
      const folders = await a.mailFolders().catch(() => [] as MailFolder[])
      const folder = resolveFolder(o.folderArg, folders)
      if (typeof folder === 'string') {
        errors.add(a, folder)
        return { items: [] }
      }
      let q: MailQuery = { folder: folder.id, search: o.query, since: o.since, until: o.until, unreadOnly: o.unreadOnly, top: want }
      // Lehnt Exchange den Zeitraum in der KQL-Suche ab (400), ohne ihn suchen und hier zuschneiden
      let page = await a.mailQuery(q).catch((e: unknown) => {
        if (!o.query || !(o.since || o.until) || (e as { status?: number }).status !== 400) throw e
        q = { ...q, since: undefined, until: undefined }
        return a.mailQuery(q)
      })
      const names = new Map(folders.map((f) => [f.id, f.name]))
      const kept: { m: MailSummary; a: McpAccount; folder?: string }[] = []
      for (let n = 1; ; n++) {
        for (const m of page.items) if (passes(m)) kept.push({ m, a, folder: folder.name ?? (m.folderId ? names.get(m.folderId) : undefined) })
        if (kept.length >= want || !page.next || n >= MAX_MAIL_PAGES) break
        try {
          page = await a.mailQuery(q, page.next)
        } catch (e) {
          // Was schon da ist, bleibt; der Rest gilt als nicht gelesen
          errors.add(a, (e as Error).message)
          return { items: kept, unread: true }
        }
      }
      errors.done(a)
      return { items: kept, unread: kept.length < want && !!page.next }
    } catch (e) {
      errors.add(a, (e as Error).message)
      return { items: [] }
    }
  })
  const all = uniqueBy(
    lists.flatMap((l) => l.items),
    (x) => `${mailbox(x.a)}\n${x.m.id}`
  ).sort((x, y) => y.m.received - x.m.received)
  const shown = all.slice(0, o.limit)
  const more = all.length > o.limit || lists.some((l) => l.unread)
  // Liegt die Grenze nicht vor until, käme dieselbe Abfrage noch einmal (mehr als limit Mails in einer Sekunde)
  const cut = all[o.limit]?.m.received
  const next = !o.query && cut !== undefined && (o.until === undefined || cut + 1000 < o.until) ? cut + 1000 : undefined
  if (more && next === undefined) warnings.push(o.query ? 'Es gibt weitere Treffer. Suche enger fassen, z. B. mit weiteren Wörtern, from: oder since und until.' : 'Es gibt weitere Mails, aber keine eindeutige Fortsetzung. until früher setzen.')
  return {
    mails: shown.map(({ m, a, folder }) => formatMailSummary(m, a, folder)),
    more: more || undefined,
    next_until: next === undefined ? undefined : localIso(next),
    errors: errors.result(),
    warnings: warnings.length ? warnings : undefined
  }
}

// Mail-IDs gelten nur im eigenen Postfach. Ohne account der Reihe nach probieren.
export async function findMail<T>(deps: ToolDeps, accountArg: unknown, fn: (a: McpAccount) => Promise<T>): Promise<{ a: McpAccount; value: T }> {
  const { ready } = mailAccounts(deps, accountArg)
  let last: unknown
  for (const a of ready) {
    try {
      return { a, value: await fn(a) }
    } catch (e) {
      last = e
      const status = (e as { status?: number }).status
      if (ready.length === 1 || (status !== 400 && status !== 404)) throw e
    }
  }
  throw new ToolError(`Die Mail ist in keinem Konto zu finden (${(last as Error)?.message ?? 'unbekannt'}). Gib account aus list_mail an.`)
}

// ---------- Anrufe und Mitschriften ----------

// Anrufverlauf der Konten ab since, neueste zuerst. keep wählt Einträge aus (verpasste, eine Person).
async function readCalls(
  deps: ToolDeps,
  accountArg: unknown,
  o: { since?: number; until?: number; limit: number; keep?: (e: CallLogEntry, a: McpAccount) => boolean }
): Promise<{ calls: { e: CallLogEntry; a: McpAccount }[]; errors: string[]; warnings: string[] }> {
  const { ready, warnings } = readyAccounts(deps, accountArg)
  const errors: string[] = []
  const all = await pool(ready, 2, async (a) => {
    const out: CallLogEntry[] = []
    let older: string | undefined
    try {
      for (let page = 0; page < 10 && out.length < o.limit; page++) {
        const res = await a.callLog(o.until || o.keep ? 100 : Math.min(100, o.limit), older)
        let reached = false
        for (const e of res.items) {
          if (o.since && e.time < o.since) reached = true
          else if (o.until && e.time >= o.until) continue
          else if (!o.keep || o.keep(e, a)) out.push(e)
        }
        older = res.older
        // Seiten ganz ohne Einträge (z. B. nur Testanrufe) beenden die Suche nicht, solange es ältere gibt
        if (reached || !older) break
      }
    } catch (e) {
      errors.push(`${label(a)}: ${(e as Error).message}`)
    }
    return out.map((e) => ({ e, a }))
  })
  return {
    calls: all
      .flat()
      .sort((x, y) => y.e.time - x.e.time)
      .slice(0, o.limit),
    errors,
    warnings
  }
}

function formatCall(e: CallLogEntry, a: McpAccount): Record<string, unknown> {
  return {
    time: localIso(e.time),
    direction: e.direction,
    state: e.state,
    from: localIso(e.connectedAt),
    to: localIso(e.endedAt),
    duration_sec: e.durationSec,
    peer: e.peerName || (e.peerMri ? a.name(e.peerMri) : undefined) || e.peerMri,
    peer_id: e.peerMri,
    participants: e.participants?.map((m) => a.name(m) || m),
    call_type: e.callType,
    conversation_id: e.threadId,
    conversation: e.threadId ? titleOf(a, e.threadId).title : undefined,
    account: label(a)
  }
}

function formatNote(n: CallNoteInfo, account: McpAccount | undefined): Record<string, unknown> {
  return {
    note_id: n.id,
    kind: n.kind,
    title: n.title,
    direction: n.direction,
    start: localIso(n.start),
    end: localIso(n.end),
    duration_min: n.end ? Math.max(1, Math.round((n.end - n.start) / 60_000)) : undefined,
    participants: n.participants,
    status: n.status,
    // Code wie model-unavailable (Apple Intelligence aus) oder locale-unsupported
    error: n.error,
    summary: n.summary,
    transcript_lines: n.lines,
    conversation_id: n.conversationId,
    account: account ? label(account) : undefined
  }
}

// Chat mit der Gegenseite (1:1) oder Chat der Besprechung, dessen letzte Nachricht nach after kam. Nur aus der
// Chatliste, ohne Abruf. Zeigt dem Agenten, dass eine Aufgabe aus dem Anruf überholt sein kann. Ein Anruf- oder
// Systemereignis zählt nicht. Verdeckt es eine echte Nachricht, fehlt der Hinweis, get_person_timeline liest sie.
function laterChat(a: McpAccount, after: number, ref: { peerMri?: string; conversationId?: string }): Record<string, unknown> | undefined {
  const conv = ref.conversationId ? baseId(ref.conversationId) : undefined
  const c = a
    .chats()
    .filter((x) => !x.hidden && ((!!conv && x.id === conv) || (!!ref.peerMri && x.kind === 'oneOnOne' && x.members.includes(ref.peerMri))))
    .filter((x) => !!x.lastMessage && !x.lastMessage.event && x.lastMessage.time > after)
    .sort((x, y) => y.lastMessage!.time - x.lastMessage!.time)[0]
  const last = c?.lastMessage
  if (!c || !last) return undefined
  return {
    conversation_id: c.id,
    title: c.title || undefined,
    last_message: { from: last.fromName || a.name(last.from) || undefined, time: localIso(last.time), text: clip(last.text, 300) }
  }
}

// ---------- Verlauf mit einer Person ----------

// In so vielen Gruppen- und Besprechungschats mit der Person liest der Verlauf, den zuletzt aktiven. 1:1-Chats immer.
const TIMELINE_CHATS = 8
// Seiten zu 200 Nachrichten je Chat
const TIMELINE_PAGES = 5
const TIMELINE_TEXT = 1500

// Name als Wörter, klein und ohne Satzzeichen. „Berg, Anna“ und „Anna Berg“ haben dieselben Wörter.
function nameWords(s: string | undefined): string[] {
  return (s ?? '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
}

// Alle Wörter aus want stehen im Namen: „Anna Berg (Fabrikam)“ passt auf Anna Berg, „Anna“ allein nicht
function hasWords(name: string | undefined, want: string[]): boolean {
  if (!want.length || !name) return false
  const ws = new Set(nameWords(name))
  return want.every((w) => ws.has(w))
}

// Wer gemeint ist: Teams-Kennungen (in jedem Mandanten eine eigene), Mailadressen und der Name als Wörter
interface Who {
  name: string
  mris: Set<string>
  emails: Set<string>
  words: string[]
}

interface Known {
  mri: string
  name?: string
  email?: string
}

// Teams-Kennung und Adresse entscheiden: Wer eine andere hat, ist eine andere Person, auch bei gleichem Namen. Den
// Namen vergleichen nur Einträge ohne beides (Telefonnummern, Teilnehmer einer Mitschrift).
function isWho(w: Who, p: { mri?: string; name?: string; email?: string }): boolean {
  if (p.mri && w.mris.has(p.mri)) return true
  if (p.email && w.emails.has(p.email.toLowerCase())) return true
  if ((p.mri?.startsWith('8:') && w.mris.size) || (p.email && w.emails.size)) return false
  return hasWords(p.name, w.words)
}

const addressOf = (p: Person | undefined): string | undefined => [p?.email, p?.upn].find((x) => x?.includes('@'))?.toLowerCase()

function memberOf(a: McpAccount, c: ChatSummary | undefined, mri: string): Known {
  const p = a.person?.(mri)
  return { mri, name: c?.memberNames?.[mri] || (p && p.displayName !== mri ? p.displayName : undefined) || a.name(mri), email: addressOf(p) }
}

// Personen aus den Chats der Konten, ohne Abruf
function knownPeople(accounts: McpAccount[]): Known[] {
  const out = new Map<string, Known>()
  for (const a of accounts)
    for (const c of a.chats()) {
      if (c.kind === 'channel' || c.kind === 'system') continue
      for (const m of c.members) if (!out.has(m)) out.set(m, memberOf(a, c, m))
    }
  return [...out.values()]
}

// Person aus Name, Mailadresse oder id: erst unter den Chatpartnern, dann im Verzeichnis. Passt ein Name auf
// mehrere Personen, gewinnt der genau gleiche, sonst nennt der Fehler die Auswahl.
async function resolveWho(accounts: McpAccount[], query: string): Promise<{ who: Who; known: boolean }> {
  const q = query.trim()
  const isId = /^\d+:/.test(q)
  const email = !isId && q.includes('@') ? q.toLowerCase().replace(/^mailto:/, '') : undefined
  const words = isId || email ? [] : nameWords(q)
  if (!isId && !email && !words.length) throw new ToolError(`person: „${q}“ ist weder Name noch E-Mail-Adresse noch id`)
  const fits = (k: Known) => (isId ? k.mri === q : email ? k.email === email : hasWords(k.name, words))
  let hits = knownPeople(accounts).filter(fits)
  if (!hits.length && isId) {
    const p = accounts.map((a) => a.person?.(q)).find(Boolean)
    if (p) hits = [{ mri: q, name: p.displayName !== q ? p.displayName : undefined, email: addressOf(p) }]
  }
  // Ohne Adresse fehlen Mails und Termine: Profil nachladen (ids aus dem Verzeichnis stehen noch nicht im Speicher)
  if (isId && !hits.some((k) => k.email)) {
    for (const a of accounts) {
      const p = await a.profile?.(q).catch(() => undefined)
      const address = addressOf(p)
      if (!p || !address) continue
      hits = [...hits, { mri: q, name: p.displayName !== q ? p.displayName : undefined, email: address }]
      break
    }
  }
  if (!hits.length && !isId) {
    for (const a of accounts) {
      const found = await a.searchPeople(email ?? q).catch(() => [] as Person[])
      hits = found.map((p) => ({ mri: p.mri, name: p.displayName, email: addressOf(p) })).filter(fits)
      if (hits.length) break
    }
  }
  // Eine Person je Adresse: Dieselbe Person hat in jedem Mandanten eine eigene MRI. Gleicher Name ohne gemeinsame
  // Adresse reicht nicht, das können zwei Personen sein.
  const key = (k: Known) => nameWords(k.name).sort().join(' ') || k.mri
  const persons: Known[][] = []
  for (const k of hits) {
    const same = k.email ? persons.find((g) => g.some((x) => x.email === k.email)) : undefined
    if (same) same.push(k)
    else persons.push([k])
  }
  if (persons.length > 1 && words.length) {
    const exact = persons.filter((g) => key(g[0]) === [...words].sort().join(' '))
    if (exact.length !== 1) {
      const list = (exact.length ? exact : persons).slice(0, 8).map((g) => {
        const address = g.find((x) => x.email)?.email
        return `${g[0].name ?? g[0].mri}${address ? ` <${address}>` : ''} (id ${g[0].mri})`
      })
      throw new ToolError(`„${q}“ passt auf mehrere Personen: ${list.join(', ')}. Nimm den vollen Namen, die E-Mail-Adresse oder die id.`)
    }
    hits = exact[0]
  }
  const name = hits.find((k) => k.name)?.name
  return {
    who: {
      name: name ?? q,
      mris: new Set([...hits.map((k) => k.mri), ...(isId ? [q] : [])].filter((m) => !m.startsWith('mailto:'))),
      emails: new Set([...hits.map((k) => k.email), email].filter((x): x is string => !!x)),
      words: name ? nameWords(name) : words
    },
    known: hits.length > 0
  }
}

interface Entry {
  t: number
  out: Record<string, unknown>
}

// Chats mit der Person: 1:1 ganz, in Gruppen- und Besprechungschats ihre und meine Nachrichten, ab since.
async function whoChats(
  accounts: McpAccount[],
  who: Who,
  since: number,
  until: number | undefined,
  errors: string[],
  warnings: string[]
): Promise<{ entries: Entry[]; read: string[] }> {
  // lastActivity zählt keine Anrufereignisse und fällt dann auf die Anlage des Chats zurück, lastMessage zählt sie
  const active = (c: ChatSummary) => Math.max(c.lastActivity, c.lastMessage?.time ?? 0)
  const direct: { a: McpAccount; c: ChatSummary }[] = []
  const groups: { a: McpAccount; c: ChatSummary }[] = []
  for (const a of accounts)
    for (const c of a.chats()) {
      if (c.kind === 'channel' || c.kind === 'system' || c.hidden || !c.members.some((m) => isWho(who, memberOf(a, c, m)))) continue
      if (c.kind === 'oneOnOne') direct.push({ a, c })
      else if (!active(c) || active(c) >= since) groups.push({ a, c })
    }
  groups.sort((x, y) => active(y.c) - active(x.c))
  if (groups.length > TIMELINE_CHATS) warnings.push(`Gelesen sind die ${TIMELINE_CHATS} zuletzt aktiven von ${groups.length} Gruppenchats mit der Person. Weitere über search_messages mit from.`)
  const chosen = [...direct, ...groups.slice(0, TIMELINE_CHATS)]
  const lists = await pool(chosen, 4, async ({ a, c }): Promise<Entry[]> => {
    const title = titleOf(a, c.id).title || c.title
    const keep = (m: Message) =>
      (m.kind === 'text' || m.kind === 'card') &&
      (until === undefined || m.time < until) &&
      (c.kind === 'oneOnOne' || m.isMine || isWho(who, { ...memberOf(a, c, m.from), name: m.fromName || memberOf(a, c, m.from).name }))
    const out: Entry[] = []
    try {
      // Seitenweise bis since, gefiltert beim Lesen: In vollen Gruppenchats liegen ihre Nachrichten oft weit hinten
      let older: string | undefined
      for (let page = 0; ; page++) {
        if (page === TIMELINE_PAGES) {
          warnings.push(`Chat ${title}: nur die neuesten ${TIMELINE_PAGES * 200} Nachrichten gelesen, ältere über get_messages.`)
          break
        }
        const res = await a.messages(c.id, 200, older)
        let reached = false
        for (const m of res.items) {
          if (m.time && m.time < since) reached = true
          else if (keep(m)) out.push({ t: m.time, out: { time: localIso(m.time), source: 'chat', conversation_id: c.id, conversation: title, account: label(a), ...formatMessage(m, a, TIMELINE_TEXT) } })
        }
        older = res.older
        if (reached || !older || !res.items.length) break
      }
    } catch (e) {
      errors.push(`Chat ${title}: ${(e as Error).message}`)
    }
    return out
  })
  return { entries: lists.flat(), read: chosen.map(({ a, c }) => titleOf(a, c.id).title || c.title) }
}

// Termine mit der Person: als Organisator, unter den Eingeladenen oder im Chat der Besprechung
function meetingWith(a: McpAccount, e: CalendarEvent, who: Who): boolean {
  if (isWho(who, { name: e.organizer, email: e.organizerEmail })) return true
  if ((e.attendees ?? []).some((x) => isWho(who, { name: x.name, email: x.email }))) return true
  const c = e.threadId ? a.chats().find((x) => x.id === baseId(e.threadId!)) : undefined
  return !!c && c.members.some((m) => isWho(who, memberOf(a, c, m)))
}

// ---------- Schemas ----------

const ACCOUNT_PROP = {
  type: 'string',
  description: 'Konto als E-Mail-Adresse, Name oder id aus list_accounts. Ohne Angabe: alle Konten.'
}

function schema(props: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties: props, required, additionalProperties: false }
}

// ---------- Werkzeuge ----------

export function createTools(deps: ToolDeps): ToolDef[] {
  const now = () => deps.now?.() ?? Date.now()
  const cursors = new DriveCursors()

  const tools: ToolDef[] = [
    {
      name: 'list_accounts',
      title: 'Konten',
      description: 'Listet alle in Plenum angemeldeten Teams-Konten mit Name, E-Mail, Organisation, Verbindungsstatus und Zahl ungelesener Chats.',
      inputSchema: schema({}),
      run: async () => ({
        accounts: deps.accounts().map((a) => {
          const i = a.info()
          return {
            id: a.id,
            name: i.displayName || i.label,
            email: i.upn,
            organization: i.tenantName,
            status: i.status,
            unread_chats: i.unread,
            teams_with_unread: i.teamsUnread,
            unread_activity: i.activityUnread
          }
        })
      })
    },
    {
      name: 'list_conversations',
      title: 'Chats und Kanäle',
      description:
        'Listet Chats (1:1, Gruppe, Besprechung) und Teams-Kanäle, die zuletzt aktiven zuerst, mit letzter Nachricht und Ungelesen-Status. Die conversation_id brauchst du für get_messages, search_messages und list_files.',
      inputSchema: schema({
        account: ACCOUNT_PROP,
        query: { type: 'string', description: 'Filter auf Titel, Kanal- oder Teamname und Namen der Mitglieder' },
        kind: { type: 'string', enum: KINDS, description: 'chat = alle Chats ohne Kanäle. Standard: all' },
        unread_only: { type: 'boolean', description: 'Nur ungelesene' },
        since: { type: 'string', description: 'Nur mit Aktivität ab diesem Datum (ISO 8601)' },
        limit: { type: 'integer', minimum: 1, maximum: 300, description: 'Standard 30' }
      }),
      run: async (args) => {
        const { ready, warnings } = readyAccounts(deps, args.account)
        const kind = KINDS.includes(String(args.kind)) ? String(args.kind) : 'all'
        const ws = words(str(args.query))
        const since = parseTime(args.since, 'since')
        const limit = int(args.limit, 30, 1, 300)
        const all = ready
          .flatMap(conversations)
          .filter((c) => kindMatches(c.kind, kind))
          .filter((c) => !args.unread_only || c.unread)
          .filter((c) => !since || c.lastActivity >= since)
          .filter((c) => ws.length === 0 || matchesAll([c.title, c.team ?? '', ...(c.members ?? [])].join(' '), ws))
          .sort((x, y) => y.lastActivity - x.lastActivity)
        return {
          total: all.length,
          conversations: all.slice(0, limit).map((c) => ({
            conversation_id: c.id,
            account: label(c.account),
            kind: c.kind,
            title: c.title,
            members: c.members && c.members.length > 20 ? [...c.members.slice(0, 20), `… ${c.members.length - 20} weitere`] : c.members,
            unread: c.unread,
            last_activity: localIso(c.lastActivity),
            last_message: c.lastMessage ? { from: c.lastMessage.fromName, text: clip(c.lastMessage.text, 300), time: localIso(c.lastMessage.time) } : undefined
          })),
          warnings: warnings.length ? warnings : undefined
        }
      }
    },
    {
      name: 'list_teams',
      title: 'Teams und Kanäle',
      description: 'Listet die Teams mit ihren Kanälen. Die conversation_id eines Kanals geht an get_messages.',
      inputSchema: schema({ account: ACCOUNT_PROP }),
      run: async (args) => {
        const { ready, warnings } = readyAccounts(deps, args.account)
        return {
          teams: ready.flatMap((a) =>
            a.teams().map((t) => ({
              account: label(a),
              team: t.displayName,
              team_id: t.id,
              description: t.description || undefined,
              archived: t.isArchived || undefined,
              channels: t.channels.map((c) => ({ conversation_id: c.id, name: c.displayName, unread: c.unread, last_activity: localIso(c.lastActivity) }))
            }))
          ),
          warnings: warnings.length ? warnings : undefined
        }
      }
    },
    {
      name: 'get_messages',
      title: 'Nachrichten lesen',
      description:
        'Liest die Nachrichten eines Chats oder Kanals, die neuesten zuerst abgerufen und alt nach neu sortiert. In Kanälen stehen Antworten mit reply_to (id des Beitrags). Für ältere Nachrichten next_cursor als cursor übergeben. Dateien und Bilder stehen unter files und images, ihr Inhalt kommt über read_file.',
      inputSchema: schema(
        {
          conversation_id: { type: 'string', description: 'Aus list_conversations oder list_teams' },
          thread_id: { type: 'string', description: 'Nur die Antworten auf diesen Kanalbeitrag (id des Beitrags)' },
          account: { type: 'string', description: 'Nur nötig, wenn die Unterhaltung in keinem Konto bekannt ist' },
          limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Standard 50' },
          since: { type: 'string', description: 'Nur Nachrichten ab diesem Zeitpunkt (ISO 8601)' },
          cursor: { type: 'string', description: 'next_cursor aus der vorigen Antwort' }
        },
        ['conversation_id']
      ),
      run: async (args) => {
        const conv = str(args.conversation_id)
        if (!conv) throw new ToolError('conversation_id fehlt')
        const thread = str(args.thread_id)
        const target = thread ? `${baseId(conv)};messageid=${thread}` : conv
        const a = accountFor(deps, conv, args.account)
        const older = str(args.cursor) ? decodeCursor(String(args.cursor), target) : undefined
        const { messages, older: next } = await readMessages(a, target, { limit: int(args.limit, 50, 1, 500), since: parseTime(args.since, 'since'), older })
        const t = titleOf(a, conv)
        return {
          conversation: { conversation_id: conv, title: t.title, kind: t.kind, account: label(a) },
          messages: messages.reverse().map((m) => formatMessage(m, a)),
          next_cursor: next ? encodeCursor(target, next) : undefined
        }
      }
    },
    {
      name: 'search_messages',
      title: 'Nachrichten durchsuchen',
      description:
        'Durchsucht die Nachrichten der zuletzt aktiven Chats und Kanäle nach Wörtern (alle müssen vorkommen, auch in Absender und Dateinamen). Die Suche liest die Nachrichten ab since, Standard die letzten 30 Tage, in höchstens max_conversations Unterhaltungen. Für ältere Treffer since früher setzen oder conversation_id angeben.',
      inputSchema: schema({
        query: { type: 'string', description: 'Suchwörter. Leer lassen, um nur nach from zu filtern.' },
        from: { type: 'string', description: 'Nur Nachrichten dieses Absenders (Teil des Namens)' },
        account: ACCOUNT_PROP,
        conversation_id: { type: 'string', description: 'Nur in dieser Unterhaltung suchen' },
        kind: { type: 'string', enum: KINDS, description: 'Art der Unterhaltungen. Standard: all' },
        since: { type: 'string', description: 'Ab diesem Datum (ISO 8601). Standard: vor 30 Tagen' },
        until: { type: 'string', description: 'Bis zu diesem Zeitpunkt (ISO 8601)' },
        max_conversations: { type: 'integer', minimum: 1, maximum: 150, description: 'Standard 40' },
        limit: { type: 'integer', minimum: 1, maximum: 300, description: 'Höchstzahl Treffer, Standard 50' }
      }),
      run: async (args) => {
        const ws = words(str(args.query))
        const from = str(args.from)?.toLowerCase()
        if (ws.length === 0 && !from) throw new ToolError('query oder from angeben')
        const since = parseTime(args.since, 'since') ?? now() - 30 * DAY
        const res = await scan(deps, {
          accountArg: args.account,
          conversationId: str(args.conversation_id),
          since,
          until: parseTime(args.until, 'until'),
          maxConversations: int(args.max_conversations, 40, 1, 150),
          kind: KINDS.includes(String(args.kind)) ? String(args.kind) : 'all'
        })
        const hits: { time: number; out: Record<string, unknown> }[] = []
        for (const f of res.found) {
          for (const m of f.messages) {
            if (m.kind !== 'text' && m.kind !== 'card') continue
            const sender = m.fromName || f.account.name(m.from) || ''
            if (from && !sender.toLowerCase().includes(from) && m.from.toLowerCase() !== from) continue
            if (ws.length && !matchesAll([m.subject ?? '', m.text, sender, ...m.attachments.map((x) => x.name)].join(' '), ws)) continue
            hits.push({
              time: m.time,
              out: { conversation_id: f.conv.id, conversation: f.conv.title, kind: f.conv.kind, account: label(f.account), ...formatMessage(m, f.account) }
            })
          }
        }
        hits.sort((x, y) => y.time - x.time)
        const limit = int(args.limit, 50, 1, 300)
        return {
          total_hits: hits.length,
          hits: hits.slice(0, limit).map((h) => h.out),
          searched: { since: localIso(since), conversations: res.scanned, not_searched: res.skipped || undefined },
          errors: res.errors.length ? res.errors : undefined,
          warnings: res.warnings.length ? res.warnings : undefined
        }
      }
    },
    {
      name: 'list_files',
      title: 'Geteilte Dateien',
      description:
        'Listet Dateien und Bilder, die in Chats und Kanälen geteilt wurden, die neuesten zuerst. Liest wie search_messages die Nachrichten ab since (Standard 30 Tage) in den zuletzt aktiven Unterhaltungen. Den Inhalt einer Datei liefert read_file mit der url.',
      inputSchema: schema({
        query: { type: 'string', description: 'Filter auf den Dateinamen' },
        account: ACCOUNT_PROP,
        conversation_id: { type: 'string', description: 'Nur aus dieser Unterhaltung' },
        include_images: { type: 'boolean', description: 'Auch eingefügte Bilder. Standard: true' },
        since: { type: 'string', description: 'Ab diesem Datum (ISO 8601). Standard: vor 30 Tagen' },
        max_conversations: { type: 'integer', minimum: 1, maximum: 150, description: 'Standard 40' },
        limit: { type: 'integer', minimum: 1, maximum: 300, description: 'Standard 50' }
      }),
      run: async (args) => {
        const ws = words(str(args.query))
        const images = args.include_images !== false && ws.length === 0
        const since = parseTime(args.since, 'since') ?? now() - 30 * DAY
        const res = await scan(deps, {
          accountArg: args.account,
          conversationId: str(args.conversation_id),
          since,
          maxConversations: int(args.max_conversations, 40, 1, 150),
          kind: 'all'
        })
        const files: { time: number; out: Record<string, unknown> }[] = []
        for (const f of res.found) {
          for (const m of f.messages) {
            const ctx = {
              from: m.fromName || f.account.name(m.from) || m.from,
              time: localIso(m.time),
              conversation_id: f.conv.id,
              conversation: f.conv.title,
              message_id: m.id,
              account: label(f.account)
            }
            for (const x of m.attachments) {
              if (ws.length && !matchesAll(x.name, ws)) continue
              files.push({ time: m.time, out: { name: x.name, kind: 'file', type: x.fileType, size: x.size, url: x.url, ...ctx } })
            }
            if (images) for (const url of imageUrls(m.html)) files.push({ time: m.time, out: { name: 'Bild', kind: 'image', url, ...ctx } })
          }
        }
        files.sort((x, y) => y.time - x.time)
        return {
          total: files.length,
          files: files.slice(0, int(args.limit, 50, 1, 300)).map((x) => x.out),
          searched: { since: localIso(since), conversations: res.scanned, not_searched: res.skipped || undefined },
          errors: res.errors.length ? res.errors : undefined,
          warnings: res.warnings.length ? res.warnings : undefined
        }
      }
    },
    {
      name: 'list_drive_locations',
      title: 'Dateiorte',
      description:
        'Listet, wo Dateien liegen: das eigene OneDrive (place onedrive), zuletzt verwendete (recent) und für mich freigegebene Dateien (shared), die Teams mit ihren Dokumentbibliotheken (darin je Kanal ein Ordner) und die SharePoint-Websites, die das Konto öffnen darf. Den Inhalt liest list_drive_folder. Dateien in Gastmandanten fehlen noch.',
      inputSchema: schema({ account: ACCOUNT_PROP }),
      run: async (args) => {
        const { ready, warnings } = driveAccounts(deps, args.account)
        const errors: string[] = []
        const list = await pool(ready, 2, async (a) => {
          try {
            const src = await a.driveSources()
            if (src.error) errors.push(`${label(a)}: ${src.error}`)
            return {
              account: label(a),
              places: [...DRIVE_PLACES],
              teams: src.teams.map((x) => ({ team_id: x.id, name: x.name, web_url: x.webUrl })),
              sites: src.sites.map((x) => ({ site_id: x.id, name: x.name, web_url: x.webUrl }))
            }
          } catch (e) {
            errors.push(`${label(a)}: ${(e as Error).message}`)
            return undefined
          }
        })
        return { locations: list.filter(Boolean), errors: errors.length ? errors : undefined, warnings: warnings.length ? warnings : undefined }
      }
    },
    {
      name: 'list_drive_folder',
      title: 'Ordner in OneDrive und SharePoint',
      description:
        'Listet den Inhalt eines Orts in OneDrive oder SharePoint: place (onedrive, recent, shared), team_id aus list_drive_locations oder list_teams, site_id aus list_drive_locations, channel_id (Dateien eines Kanals, conversation_id aus list_teams) oder einen Ordner mit drive_id und folder_id aus einer früheren Antwort. Ohne Angabe: das eigene OneDrive. Ordner haben type folder, ihren Inhalt liefert ein weiterer Aufruf mit drive_id und item_id als folder_id. Dateien liest read_file mit drive_id und item_id. Eine Seite von Graph je Aufruf (meist bis 200 Einträge), weitere mit next_cursor.',
      inputSchema: schema({
        account: { type: 'string', description: 'Konto als E-Mail-Adresse, Name oder id aus list_accounts. Nötig bei place und mehreren Hauptkonten.' },
        place: { type: 'string', enum: [...DRIVE_PLACES] },
        team_id: { type: 'string' },
        site_id: { type: 'string' },
        channel_id: { type: 'string' },
        drive_id: { type: 'string' },
        folder_id: { type: 'string', description: 'item_id eines Ordners in drive_id. Standard: die Wurzel der Bibliothek' },
        cursor: { type: 'string', description: 'next_cursor aus der vorigen Antwort. Alle anderen Angaben entfallen dann.' }
      }),
      run: async (args) => {
        const cursor = str(args.cursor)
        let a: McpAccount | undefined
        let loc: DriveLocation
        let page: DrivePage | undefined
        if (cursor) {
          const c = cursors.take(cursor)
          a = driveAccounts(deps, undefined).ready.find((x) => x.id === c.accountId)
          if (!a) throw new ToolError('Das Konto dieses cursor ist nicht mehr verbunden.')
          loc = c.loc
          page = await a.listDrive(loc, c.next)
        } else {
          const place = str(args.place)
          const teamId = str(args.team_id)
          const siteId = str(args.site_id)
          const channelId = str(args.channel_id)
          const driveId = str(args.drive_id)
          const folderId = str(args.folder_id)
          if ([place, teamId, siteId, channelId, driveId].filter(Boolean).length > 1) throw new ToolError('Gib nur eins an: place, team_id, site_id, channel_id oder drive_id.')
          if (folderId && !driveId) throw new ToolError('folder_id gilt nur zusammen mit drive_id')
          if (place && !(DRIVE_PLACES as readonly string[]).includes(place)) throw new ToolError(`place: erlaubt sind ${DRIVE_PLACES.join(', ')}`)
          loc = channelId
            ? { kind: 'channel', channelId }
            : teamId
              ? { kind: 'group', groupId: teamId }
              : siteId
                ? { kind: 'site', siteId }
                : driveId
                  ? { kind: 'folder', driveId, itemId: folderId ?? 'root' }
                  : place === 'recent'
                    ? { kind: 'recent' }
                    : place === 'shared'
                      ? { kind: 'shared' }
                      : { kind: 'my' }
          let candidates = driveAccounts(deps, args.account).ready
          if (channelId) {
            candidates = candidates.filter((x) => knows(x, channelId))
            if (!candidates.length) throw new ToolError(`Der Kanal ${channelId} ist in keinem Hauptkonto bekannt. Kanäle aus Gastmandanten sind noch nicht abrufbar.`)
          } else {
            if (candidates.length > 1 && (loc.kind === 'my' || loc.kind === 'recent' || loc.kind === 'shared')) {
              throw new ToolError(`Mehrere Konten: ${candidates.map(label).join(', ')}. Gib account an.`)
            }
          }
          const found = await firstAccount(candidates, (c) => c.listDrive(loc))
          a = found.a
          page = found.value
        }
        return {
          account: label(a),
          folder: page.folder ? { drive_id: page.folder.driveId, folder_id: page.folder.itemId, name: page.folder.name, web_url: page.folder.webUrl } : undefined,
          items: page.items.map((e) => formatEntry(e)),
          next_cursor: cursors.put(a.id, loc, page.next)
        }
      }
    },
    {
      name: 'search_drive',
      title: 'Dateien suchen',
      description:
        'Sucht Dateien in OneDrive, SharePoint und den Dateien der Teams-Kanäle mit Microsoft Search, auch im Inhalt der Dateien (Word, PDF, Excel, PowerPoint …). snippet zeigt die Fundstelle. Versteht KQL, z. B. filetype:docx, author:"Erika Muster", LastModifiedTime>=2026-01-01. Inhalt einer Datei: read_file mit drive_id und item_id. Ist Microsoft Search im Mandanten aus, sucht es nur nach Namen im eigenen OneDrive.',
      inputSchema: schema(
        {
          query: { type: 'string', description: 'Suchwörter oder KQL' },
          account: ACCOUNT_PROP,
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Treffer je Konto, Standard 25' }
        },
        ['query']
      ),
      run: async (args) => {
        const query = str(args.query)
        if (!query) throw new ToolError('query fehlt')
        const limit = int(args.limit, 25, 1, 50)
        const { ready, warnings } = driveAccounts(deps, args.account)
        const errors: string[] = []
        const found = await pool(ready, 2, async (a) => {
          try {
            const p = await a.listDrive({ kind: 'search', query })
            if (p.onlyMine) warnings.push(`${label(a)}: Microsoft Search ist nicht verfügbar, gesucht wurde nur in den Dateinamen im eigenen OneDrive.`)
            return { a, items: p.items, more: !!p.next }
          } catch (e) {
            errors.push(`${label(a)}: ${(e as Error).message}`)
            return { a, items: [] as DriveEntry[], more: false }
          }
        })
        if (found.every((f) => !f.items.length) && errors.length === ready.length) throw new ToolError(`Suche fehlgeschlagen. ${errors.join('; ')}`)
        const more = found.some((f) => f.more || f.items.length > limit)
        if (more) warnings.push('Es gibt weitere Treffer. Suche enger fassen, z. B. mit weiteren Wörtern, filetype: oder path:.')
        return {
          hits: found.flatMap((f) => f.items.slice(0, limit).map((e) => formatEntry(e, f.a))),
          more: more || undefined,
          errors: errors.length ? errors : undefined,
          warnings: warnings.length ? warnings : undefined
        }
      }
    },
    {
      name: 'read_file',
      title: 'Datei lesen',
      description:
        'Lädt eine Datei aus OneDrive oder SharePoint (drive_id und item_id aus list_drive_folder oder search_drive) oder eine in Teams geteilte Datei oder ein Bild (url aus get_messages oder list_files). Text kommt direkt zurück, Bilder als Bild. Jede Datei landet zusätzlich in einem lokalen Ordner, der Pfad steht in saved_to, z. B. für PDFs und Office-Dateien. Word- und PowerPoint-Dateien aus OneDrive und SharePoint kommen standardmäßig als PDF (format auto).',
      inputSchema: schema({
        drive_id: { type: 'string', description: 'Bibliothek der Datei, zusammen mit item_id' },
        item_id: { type: 'string' },
        format: {
          type: 'string',
          enum: ['auto', 'original', 'pdf'],
          description: 'Nur mit drive_id: auto (Standard) wandelt Word, PowerPoint, RTF und OpenDocument-Text in PDF um, pdf auch Excel, original lädt die Datei unverändert. Was Graph nicht umwandeln kann (PDF, Bilder, Text), kommt immer im Original.'
        },
        url: { type: 'string', description: 'url der Datei oder des Bildes aus einer Nachricht' },
        name: { type: 'string', description: 'Dateiname zum Speichern, z. B. aus list_files' },
        account: { type: 'string', description: 'Konto der Datei. Standard: das Konto der conversation_id, bei drive_id der Reihe nach alle' },
        conversation_id: { type: 'string', description: 'Unterhaltung, in der die Datei geteilt wurde, um das Konto zu finden' }
      }),
      run: async (args): Promise<ToolResult> => {
        const driveId = str(args.drive_id)
        const itemId = str(args.item_id)
        if (driveId || itemId) {
          if (!driveId || !itemId) throw new ToolError('drive_id und item_id zusammen angeben')
          const format = str(args.format) ?? 'auto'
          if (format !== 'auto' && format !== 'original' && format !== 'pdf') throw new ToolError('format: erlaubt sind auto, original, pdf')
          const { value: f } = await firstAccount(driveAccounts(deps, args.account).ready, (a) => a.driveFile(driveId, itemId, format))
          return fileResult(deps, f.name, f.contentType ?? 'application/octet-stream', f.data, f.convertedFrom ? { converted_from: f.convertedFrom } : {})
        }
        const url = str(args.url)
        if (!url || !/^https:\/\//i.test(url)) throw new ToolError('Gib drive_id und item_id oder eine https-url an')
        const conv = str(args.conversation_id)
        const a = conv ? accountFor(deps, conv, args.account) : readyAccounts(deps, args.account).ready[0]
        const file = await a.download(url)
        return fileResult(deps, str(args.name) ?? fileNameFrom(url), file.contentType, file.data)
      }
    },
    {
      name: 'get_call_history',
      title: 'Anrufverlauf',
      description:
        'Liest den Anrufverlauf (eingehend, ausgehend, verpasst) mit Gesprächspartner, die neuesten zuerst. time ist der Beginn mit Klingeln, from und to das Gespräch von der Annahme bis zum Auflegen, duration_sec dessen Dauer. Für einen bestimmten Tag since und until setzen. later_chat: Chat mit der Gegenseite, in dem nach dem Anruf noch geschrieben wurde. Ob ein Rückruf noch nötig ist, zeigt get_person_timeline mit peer_id.',
      inputSchema: schema({
        account: ACCOUNT_PROP,
        missed_only: { type: 'boolean', description: 'Nur verpasste Anrufe' },
        since: { type: 'string', description: 'Ab diesem Datum (ISO 8601)' },
        until: { type: 'string', description: 'Vor diesem Zeitpunkt (ISO 8601)' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Standard 50' }
      }),
      run: async (args) => {
        const { calls, errors, warnings } = await readCalls(deps, args.account, {
          since: parseTime(args.since, 'since'),
          until: parseTime(args.until, 'until'),
          limit: int(args.limit, 50, 1, 500),
          keep: args.missed_only ? (e) => e.state === 'missed' : undefined
        })
        const entries = calls.map(({ e, a }) => ({ ...formatCall(e, a), later_chat: laterChat(a, e.endedAt ?? e.time, { peerMri: e.peerMri, conversationId: e.threadId }) }))
        return { calls: entries, errors: errors.length ? errors : undefined, warnings: warnings.length ? warnings : undefined }
      }
    },
    {
      name: 'get_call_notes',
      title: 'Mitschriften von Anrufen',
      description:
        'Liest Mitschriften von Anrufen und Besprechungen, die Plenum auf diesem Mac aufgenommen hat: Teilnehmer, Zeitraum und Zusammenfassung (Überblick, Punkte, Entscheidungen, Aufgaben), die neuesten zuerst. Mit note_id das ganze Transkript mit Sprecher und Uhrzeit. Nur mit dem Experiment „Anrufe mitschreiben“ (macOS). Aufgaben daraus können überholt sein: later_chat ist ein Chat, in dem danach noch geschrieben wurde, get_person_timeline mit since = end zeigt alles, was danach kam.',
      inputSchema: schema({
        note_id: { type: 'string', description: 'Mitschrift aus einer vorigen Antwort: liefert dazu das Transkript' },
        account: ACCOUNT_PROP,
        since: { type: 'string', description: 'Ab diesem Datum (ISO 8601)' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Standard 20' }
      }),
      run: async (args) => {
        const store = deps.callNotes?.()
        if (!store) throw new ToolError('Mitschriften sind aus. Es gibt sie nur auf dem Mac mit dem Experiment „Anrufe mitschreiben“ unter Einstellungen › Experimente.')
        const all = deps.accounts()
        const head = (n: CallNoteInfo) => {
          const a = all.find((x) => x.id === n.accountId)
          const later = a?.info().status === 'ready' ? laterChat(a, n.end ?? n.start, { peerMri: n.peerMri, conversationId: n.conversationId }) : undefined
          return { ...formatNote(n, a), later_chat: later }
        }
        const id = str(args.note_id)
        if (id) {
          const n = store.get(id)
          if (!n) throw new ToolError(`Keine Mitschrift mit note_id „${id}“. Die Liste liefert get_call_notes ohne note_id.`)
          const text = n.transcript
            .filter((e) => !e.event)
            .map((e) => `${e.at ? localIso(e.at)!.slice(11, 16) : ''} ${e.speaker ?? '?'}: ${e.text}`.trim())
            .join('\n')
          return { ...head(n), locale: n.locale, transcript: text.length > MAX_INLINE_TEXT ? `${text.slice(0, MAX_INLINE_TEXT)}\n…` : text }
        }
        const since = parseTime(args.since, 'since')
        const limit = int(args.limit, 20, 1, 100)
        const accountIds = args.account ? new Set(resolveAccounts(deps, args.account).map((a) => a.id)) : undefined
        const notes = store
          .list()
          .filter((n) => (!since || n.start >= since) && (!accountIds || accountIds.has(n.accountId)))
          .slice(0, limit)
          .map(head)
        return { notes }
      }
    },
    {
      name: 'get_activity',
      title: 'Aktivität',
      description: 'Liest den Aktivitäts-Feed: Erwähnungen, Antworten, Reaktionen, verpasste Anrufe und Besprechungshinweise, die neuesten zuerst.',
      inputSchema: schema({
        account: ACCOUNT_PROP,
        unread_only: { type: 'boolean', description: 'Nur ungelesene Einträge' },
        type: { type: 'string', enum: ['mention', 'reply', 'reaction', 'call', 'meeting', 'membership', 'like', 'other'] },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Standard 50' }
      }),
      run: async (args) => {
        const { ready, warnings } = readyAccounts(deps, args.account)
        const errors: string[] = []
        const lists = await pool(ready, 2, async (a) => {
          try {
            return (await a.activity()).map((it) => ({ it, a }))
          } catch (e) {
            errors.push(`${label(a)}: ${(e as Error).message}`)
            return []
          }
        })
        const items = lists
          .flat()
          .filter(({ it }) => (!args.unread_only || !it.read) && (!args.type || it.type === args.type))
          .sort((x, y) => y.it.time - x.it.time)
          .slice(0, int(args.limit, 50, 1, 200))
          .map(({ it, a }) => ({
            time: localIso(it.time),
            type: it.type,
            who: it.actorName || undefined,
            what: it.title,
            preview: it.preview ? clip(it.preview, 500) : undefined,
            where: it.location || (it.conversationId ? titleOf(a, it.conversationId).title : undefined),
            conversation_id: it.conversationId,
            message_id: it.messageId,
            read: it.read,
            account: label(a)
          }))
        return { activity: items, errors: errors.length ? errors : undefined, warnings: warnings.length ? warnings : undefined }
      }
    },
    {
      name: 'get_calendar',
      title: 'Kalender',
      description: 'Liest die Termine und Besprechungen im Zeitraum, Standard heute plus 7 Tage, höchstens 62 Tage.',
      inputSchema: schema({
        account: ACCOUNT_PROP,
        start: { type: 'string', description: 'Beginn (ISO 8601). Standard: heute 0 Uhr' },
        end: { type: 'string', description: 'Ende (ISO 8601). Standard: start plus 7 Tage' }
      }),
      run: async (args) => {
        const { ready, warnings } = readyAccounts(deps, args.account)
        const today = new Date(now())
        today.setHours(0, 0, 0, 0)
        const start = parseTime(args.start, 'start') ?? today.getTime()
        const end = parseTime(args.end, 'end') ?? start + 7 * DAY
        if (end <= start) throw new ToolError('end muss nach start liegen')
        if (end - start > 62 * DAY) throw new ToolError('Der Zeitraum darf höchstens 62 Tage lang sein')
        const errors: string[] = []
        const lists = await pool(ready, 2, async (a) => {
          try {
            return (await a.calendar(start, end)).map((e) => ({ e, a }))
          } catch (e) {
            errors.push(`${label(a)}: ${(e as Error).message}`)
            return []
          }
        })
        const events = lists
          .flat()
          .sort((x, y) => x.e.start - y.e.start)
          .map(({ e, a }) => ({
            subject: e.subject,
            start: localIso(e.start),
            end: localIso(e.end),
            all_day: e.isAllDay || undefined,
            location: e.location || undefined,
            organizer: e.organizer || undefined,
            online_meeting: e.isOnlineMeeting || undefined,
            join_url: e.joinUrl,
            cancelled: e.isCancelled || undefined,
            show_as: e.showAs,
            my_response: e.myResponse,
            conversation_id: e.threadId,
            account: label(a)
          }))
        return { range: { start: localIso(start), end: localIso(end) }, events, errors: errors.length ? errors : undefined, warnings: warnings.length ? warnings : undefined }
      }
    },
    {
      name: 'search_people',
      title: 'Personen suchen',
      description: 'Sucht Personen im Verzeichnis der Organisation nach Name oder E-Mail und liefert Funktion, Abteilung und E-Mail.',
      inputSchema: schema({ query: { type: 'string' }, account: ACCOUNT_PROP }, ['query']),
      run: async (args) => {
        const q = str(args.query)
        if (!q) throw new ToolError('query fehlt')
        const { ready, warnings } = readyAccounts(deps, args.account)
        const errors: string[] = []
        const lists = await pool(ready, 2, async (a) => {
          try {
            return (await a.searchPeople(q)).map((p) => ({
              name: p.displayName,
              email: p.email || p.upn,
              job_title: p.jobTitle,
              department: p.department,
              id: p.mri,
              account: label(a)
            }))
          } catch (e) {
            errors.push(`${label(a)}: ${(e as Error).message}`)
            return []
          }
        })
        return { people: lists.flat(), errors: errors.length ? errors : undefined, warnings: warnings.length ? warnings : undefined }
      }
    },
    {
      name: 'get_person_timeline',
      title: 'Verlauf mit einer Person',
      description:
        'Alles mit einer Person aus allen Quellen in zeitlicher Reihenfolge, das Neueste unten: Chats (1:1 ganz, aus Gruppenchats ihre und meine Nachrichten), E-Mails von und an sie, Anrufe, Mitschriften und Termine mit ihr, auch kommende. Damit prüfst du, ob eine Aufgabe, Zusage oder Bitte noch gilt: since auf den Zeitpunkt der Quelle setzen (Ende des Anrufs, Eingang der Mail), was danach kam, gilt. source sagt, woher ein Eintrag stammt. Termine findet es über Organisator, Teilnehmerliste oder den Chat der Besprechung. Ganze Mails über get_mail, ältere Chatnachrichten über get_messages, Transkripte über get_call_notes.',
      inputSchema: schema(
        {
          person: { type: 'string', description: 'Name, E-Mail-Adresse oder id (id aus search_people, peer_id aus get_call_history)' },
          since: { type: 'string', description: 'Ab diesem Zeitpunkt (ISO 8601). Standard: vor 30 Tagen' },
          until: { type: 'string', description: 'Bis zu diesem Zeitpunkt (ISO 8601). Standard: jetzt, Termine bis 14 Tage voraus' },
          account: ACCOUNT_PROP,
          limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Höchstzahl Einträge, die neuesten bleiben. Standard 60' }
        },
        ['person']
      ),
      run: async (args) => {
        const query = str(args.person)
        if (!query) throw new ToolError('person fehlt')
        const { ready, warnings } = readyAccounts(deps, args.account)
        const t0 = now()
        const since = parseTime(args.since, 'since') ?? t0 - 30 * DAY
        const until = parseTime(args.until, 'until')
        if (until !== undefined && until <= since) throw new ToolError('until muss nach since liegen')
        const limit = int(args.limit, 60, 1, 200)
        const { who, known } = await resolveWho(ready, query)
        if (!known) warnings.push(`„${query}“ ist weder unter den Chatpartnern noch im Verzeichnis. Gesucht wurde nur nach ${who.words.length ? 'dem Namen' : 'der Adresse'}.`)
        const errors: string[] = []
        // Termine auch voraus, höchstens 62 Tage wie get_calendar
        const calEnd = until ?? t0 + 14 * DAY
        const calStart = Math.max(since, calEnd - 62 * DAY)
        const searched = { chats: [] as string[], mail: false, calls: false, call_notes: false, calendar: { start: localIso(calStart), end: localIso(calEnd) } }

        const chats = whoChats(ready, who, since, until, errors, warnings).then((r) => {
          searched.chats = r.read
          return r.entries
        })

        const mailQuery = who.emails.size ? [...who.emails].map((e) => `participants:${e}`).join(' OR ') : who.words.map((w) => `participants:${w}`).join(' ')
        const mails = (async (): Promise<Entry[]> => {
          if (!mailQuery) {
            warnings.push('E-Mail: ohne Adresse oder Namen nicht durchsucht')
            return []
          }
          try {
            const r = await runMailQuery(deps, args.account, { query: mailQuery, since, until, unreadOnly: false, limit: 40 })
            searched.mail = true
            for (const x of (r.errors as string[] | undefined) ?? []) errors.push(`E-Mail ${x}`)
            // Hinweise der Mailsuche (Konto ohne Mailzugriff), ohne den für search_mail gedachten zu weiteren Treffern
            for (const x of (r.warnings as string[] | undefined) ?? []) if (!warnings.includes(x) && !x.startsWith('Es gibt weitere')) warnings.push(`E-Mail: ${x}`)
            if (r.more) warnings.push(`Es gibt mehr Mails mit der Person als hier stehen. Alle zeigt search_mail mit query ${mailQuery}.`)
            return (r.mails as Record<string, unknown>[]).map(({ received, ...m }) => ({ t: Date.parse(String(received)), out: { time: received, source: 'mail', ...m } }))
          } catch (e) {
            warnings.push(`E-Mail nicht durchsucht: ${(e as Error).message}`)
            return []
          }
        })()

        const calls = readCalls(deps, args.account, {
          since,
          until,
          limit: 50,
          keep: (e, a) =>
            (!!e.peerMri ? isWho(who, { ...memberOf(a, undefined, e.peerMri), name: e.peerName || a.name(e.peerMri) }) : hasWords(e.peerName, who.words)) ||
            (e.participants ?? []).some((m) => isWho(who, memberOf(a, undefined, m)))
        }).then((r): Entry[] => {
          searched.calls = r.errors.length < ready.length
          for (const x of r.errors) errors.push(`Anrufe ${x}`)
          return r.calls.map(({ e, a }) => {
            const f = formatCall(e, a)
            return { t: e.time, out: { time: f.time, source: 'call', ...f } }
          })
        })

        // Mitschriften liegen auf dem Mac, auch die von Konten, die gerade nicht verbunden sind
        const notes = ((): Entry[] => {
          const store = deps.callNotes?.()
          searched.call_notes = !!store
          if (!store) return []
          const accounts = deps.accounts()
          const ids = args.account ? new Set(resolveAccounts(deps, args.account).map((a) => a.id)) : undefined
          return store
            .list()
            .filter((n) => n.start >= since && (until === undefined || n.start < until) && (!ids || ids.has(n.accountId)))
            // 1:1-Anruf: Die Gegenseite entscheidet. Teilnehmernamen zählen in Gruppen und Besprechungen und wenn
            // zum Anruf weitere Personen dazukamen.
            .filter((n) => {
              const a = accounts.find((x) => x.id === n.accountId)
              const names = n.participants.some((p) => hasWords(p, who.words))
              if (n.kind === 'call' && n.peerMri)
                return isWho(who, { ...(a ? memberOf(a, undefined, n.peerMri) : { mri: n.peerMri }), name: n.participants[0] }) || (n.participants.length > 1 && names)
              return (!!n.peerMri && who.mris.has(n.peerMri)) || names
            })
            .map((n) => ({ t: n.start, out: { time: localIso(n.start), source: 'call_note', ...formatNote(n, accounts.find((a) => a.id === n.accountId)) } }))
        })()

        const meetings = pool(ready, 2, async (a): Promise<Entry[]> => {
          try {
            return (await a.calendar(calStart, calEnd))
              .filter((e) => meetingWith(a, e, who))
              .map((e) => ({
                t: e.start,
                out: {
                  time: localIso(e.start),
                  source: 'meeting',
                  subject: e.subject,
                  end: localIso(e.end),
                  all_day: e.isAllDay || undefined,
                  location: e.location || undefined,
                  organizer: e.organizer || undefined,
                  cancelled: e.isCancelled || undefined,
                  my_response: e.myResponse,
                  upcoming: e.start > t0 || undefined,
                  conversation_id: e.threadId,
                  account: label(a)
                }
              }))
          } catch (e) {
            errors.push(`Kalender ${label(a)}: ${(e as Error).message}`)
            return []
          }
        }).then((lists) => uniqueBy(lists.flat(), (x) => `${x.out.subject}\n${x.t}`))

        const all = (await Promise.all([chats, mails, calls, notes, meetings])).flat().sort((x, y) => x.t - y.t)
        const kept = all.slice(-limit)
        return {
          person: { name: who.name, emails: who.emails.size ? [...who.emails] : undefined, ids: who.mris.size ? [...who.mris] : undefined },
          range: { since: localIso(since), until: localIso(until ?? t0) },
          timeline: kept.map((x) => x.out),
          older_omitted: all.length - kept.length || undefined,
          searched,
          errors: errors.length ? errors : undefined,
          warnings: warnings.length ? warnings : undefined
        }
      }
    },
    {
      name: 'list_mail_folders',
      title: 'E-Mail-Ordner',
      description: 'Listet die E-Mail-Ordner der Postfächer (oberste Ebene) mit Zahl ungelesener und aller Mails. folder_id oder Name gehen an list_mail und search_mail.',
      inputSchema: schema({ account: ACCOUNT_PROP }),
      run: async (args) => {
        const { ready, warnings } = mailAccounts(deps, args.account)
        const errors = new MailErrors()
        const lists = await pool(ready, 2, async (a) => {
          try {
            const folders = await a.mailFolders()
            errors.done(a)
            return folders.map((f) => ({ box: mailbox(a), account: label(a), folder_id: f.id, name: f.name, kind: f.kind, unread: f.unread, total: f.total }))
          } catch (e) {
            errors.add(a, (e as Error).message)
            return []
          }
        })
        const folders = uniqueBy(lists.flat(), (f) => `${f.box}\n${f.folder_id}`).map(({ box: _, ...f }) => f)
        return { folders, errors: errors.result(), warnings: warnings.length ? warnings : undefined }
      }
    },
    {
      name: 'list_mail',
      title: 'E-Mails',
      description:
        'Listet die E-Mails eines Ordners, die neuesten zuerst, mit Absender, Betreff und Vorschau. Standard: Posteingang aller Konten. Den vollen Text liefert get_mail mit message_id. Für ältere Mails next_until als until übergeben.',
      inputSchema: schema({
        account: ACCOUNT_PROP,
        folder: { type: 'string', description: 'inbox, sentitems, drafts, archive, deleteditems, junkemail, all (alle Ordner), ein Ordnername oder folder_id. Standard: inbox' },
        unread_only: { type: 'boolean', description: 'Nur ungelesene' },
        since: { type: 'string', description: 'Nur Mails ab diesem Zeitpunkt (ISO 8601)' },
        until: { type: 'string', description: 'Nur Mails vor diesem Zeitpunkt (ISO 8601), z. B. next_until der vorigen Antwort' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Standard 25' }
      }),
      run: async (args) =>
        runMailQuery(deps, args.account, {
          folderArg: str(args.folder) ?? 'inbox',
          since: parseTime(args.since, 'since'),
          until: parseTime(args.until, 'until'),
          unreadOnly: args.unread_only === true,
          limit: int(args.limit, 25, 1, 100)
        })
    },
    {
      name: 'search_mail',
      title: 'E-Mails durchsuchen',
      description:
        'Durchsucht die Postfächer serverseitig (Exchange-Suche über Betreff, Text, Absender, Empfänger und Anhangsnamen), Standard alle Ordner, die neuesten Treffer zuerst. query versteht Wörter und KQL, z. B. Angebot Nord, from:anna@firma.de, to:kunde.de, subject:Rechnung, hasattachments:true. Anführungszeichen fallen weg, Phrasen sucht Exchange als einzelne Wörter. Exchange liefert die zuletzt gesendeten Treffer zuerst. Bei more: true die Suche enger fassen. Den vollen Text liefert get_mail.',
      inputSchema: schema(
        {
          query: { type: 'string', description: 'Suchwörter oder KQL' },
          account: ACCOUNT_PROP,
          folder: { type: 'string', description: 'Nur in diesem Ordner (Name, folder_id oder inbox, sentitems …). Standard: alle Ordner' },
          unread_only: { type: 'boolean', description: 'Nur ungelesene' },
          since: { type: 'string', description: 'Ab diesem Zeitpunkt (ISO 8601)' },
          until: { type: 'string', description: 'Vor diesem Zeitpunkt (ISO 8601)' },
          limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Standard 25' }
        },
        ['query']
      ),
      run: async (args) => {
        const query = str(args.query)
        if (!query?.replace(/["\\]/g, '').trim()) throw new ToolError('query fehlt')
        if (/:\s*"/.test(query)) throw new ToolError('Feldwerte in Anführungszeichen (subject:"…") gehen nicht. Wörter ohne Anführungszeichen angeben, z. B. subject:Angebot Nord.')
        return runMailQuery(deps, args.account, {
          query,
          folderArg: str(args.folder),
          since: parseTime(args.since, 'since'),
          until: parseTime(args.until, 'until'),
          unreadOnly: args.unread_only === true,
          limit: int(args.limit, 25, 1, 100)
        })
      }
    },
    {
      name: 'get_mail',
      title: 'E-Mail lesen',
      description:
        'Liest eine E-Mail vollständig: Absender, alle Empfänger, Datum und den Text (HTML als lesbarer Text, Links mit Ziel in Klammern, zitierte Vorgänger bleiben drin). Anhänge stehen unter attachments, ihren Inhalt liefert read_mail_attachment. Markiert nichts als gelesen. Ob sich eine Bitte darin später per Chat, Anruf oder Termin erledigt hat, zeigt get_person_timeline mit since = received.',
      inputSchema: schema(
        {
          message_id: { type: 'string', description: 'Aus list_mail oder search_mail' },
          account: { type: 'string', description: 'Konto aus list_mail. Ohne Angabe werden alle Konten probiert.' },
          max_chars: { type: 'integer', minimum: 1000, maximum: 200000, description: 'Höchstlänge des Texts, Standard 20000' }
        },
        ['message_id']
      ),
      run: async (args) => {
        const id = str(args.message_id)
        if (!id) throw new ToolError('message_id fehlt')
        const { a, value: m } = await findMail(deps, args.account, (x) => x.mail(id))
        return {
          message_id: m.id,
          account: label(a),
          thread_id: m.conversationId,
          received: localIso(m.received),
          from: addr(m.from),
          to: addrs(m.to, 100),
          cc: addrs(m.cc, 100),
          reply_to: addrs(m.replyTo),
          subject: m.subject,
          unread: !m.isRead || undefined,
          importance: m.importance !== 'normal' ? m.importance : undefined,
          flagged: m.flagged || undefined,
          draft: m.isDraft || undefined,
          text: clip(m.text, int(args.max_chars, MAX_MAIL_TEXT, 1000, 200_000)),
          attachments: m.attachments.length
            ? m.attachments.map((x) => ({ attachment_id: x.id, name: x.name, type: x.contentType, size: x.size, inline: x.isInline || undefined }))
            : undefined
        }
      }
    },
    {
      name: 'read_mail_attachment',
      title: 'E-Mail-Anhang lesen',
      description:
        'Lädt einen Anhang einer E-Mail (attachment_id aus get_mail). Text kommt direkt zurück, Bilder als Bild. Jeder Anhang landet zusätzlich in einem lokalen Ordner, der Pfad steht in saved_to, z. B. für PDFs und Office-Dateien.',
      inputSchema: schema(
        {
          message_id: { type: 'string' },
          attachment_id: { type: 'string' },
          account: { type: 'string', description: 'Konto aus get_mail. Ohne Angabe werden alle Konten probiert.' }
        },
        ['message_id', 'attachment_id']
      ),
      run: async (args): Promise<ToolResult> => {
        const id = str(args.message_id)
        const att = str(args.attachment_id)
        if (!id || !att) throw new ToolError('message_id und attachment_id angeben')
        const { value: f } = await findMail(deps, args.account, (x) => x.mailAttachment(id, att))
        return fileResult(deps, f.name, f.contentType ?? 'application/octet-stream', f.data)
      }
    },
    {
      name: 'get_out_of_office',
      title: 'Abwesenheit lesen',
      description:
        'Liest die Abwesenheit (automatische Antworten) je Konto: an oder aus, Zeitraum und Antworttexte. state: off, on (gilt jetzt), planned (beginnt später) oder expired (Zeitraum vorbei).',
      inputSchema: schema({ account: ACCOUNT_PROP }),
      run: async (args) => {
        const { ready, warnings } = mailboxAccounts(deps, args.account)
        const errors: string[] = []
        const list = await pool(ready, 2, async (a) => {
          try {
            return { account: label(a), ...formatOutOfOffice(await a.outOfOffice(), now()) }
          } catch (e) {
            errors.push(`${label(a)}: ${(e as Error).message}`)
            return undefined
          }
        })
        return { out_of_office: list.filter(Boolean), errors: errors.length ? errors : undefined, warnings: warnings.length ? warnings : undefined }
      }
    },
    {
      name: 'set_out_of_office',
      title: 'Abwesenheit setzen',
      writes: true,
      description:
        'Schaltet die Abwesenheit (automatische Antworten im Postfach) ein oder aus, auf Wunsch nur von start bis end. Teams zeigt in dieser Zeit den lila Status „Nicht im Büro“ und die Nachricht als Notiz. Exchange schaltet selbst ein und aus, Plenum muss dafür nicht laufen. Teams übernimmt den Status nach einigen Minuten. Beispiel halber Tag: enabled true, start heute 15:00, end morgen 08:00. Ohne account gilt es für alle Hauptkonten. Weggelassene Texte und external_audience bleiben, wie sie sind.',
      inputSchema: schema(
        {
          account: { type: 'string', description: 'Konto als E-Mail-Adresse, Name oder id aus list_accounts. Ohne Angabe: alle Hauptkonten.' },
          enabled: { type: 'boolean', description: 'true: Abwesenheit an, false: aus' },
          start: { type: 'string', description: 'Beginn (ISO 8601 oder HH:MM für heute). Ohne start, aber mit end: ab sofort.' },
          end: { type: 'string', description: 'Ende (ISO 8601 oder HH:MM für heute). Ohne start und end: an, bis man sie ausschaltet.' },
          message: { type: 'string', description: 'Antwort an Personen in der eigenen Organisation (Text, Zeilenumbrüche erlaubt)' },
          external_audience: { type: 'string', enum: AUDIENCES, description: 'Antwort nach außen: none, contactsOnly oder all' },
          external_message: { type: 'string', description: 'Antwort nach außen. Fehlt sie, schaltet der Aufruf die Antwort nach außen ein und ist noch keine gespeichert, gilt message.' }
        },
        ['enabled']
      ),
      run: async (args) => {
        if (typeof args.enabled !== 'boolean') throw new ToolError('enabled fehlt (true oder false)')
        // Alle Hauptkonten nur ohne account, nie wegen eines leeren oder falschen Werts
        if (args.account !== undefined && !str(args.account)) throw new ToolError('account muss eine E-Mail-Adresse, ein Name oder eine id sein. Für alle Hauptkonten account weglassen.')
        const t0 = now()
        const start = parseWhen(args.start, 'start', t0)
        const end = parseWhen(args.end, 'end', t0)
        if (args.enabled && start != null && end == null) throw new ToolError('Mit start braucht es auch end. Für „bis auf Weiteres“ start und end weglassen.')
        if (!args.enabled && (start != null || end != null)) throw new ToolError('start und end gelten nur mit enabled: true')
        if (end != null && end <= (start ?? t0)) throw new ToolError('end muss nach start und in der Zukunft liegen')
        const audience = str(args.external_audience)
        if (audience && !AUDIENCES.includes(audience as OutOfOfficeAudience)) throw new ToolError(`external_audience: erlaubt sind ${AUDIENCES.join(', ')}`)
        const message = typeof args.message === 'string' ? args.message : undefined
        const externalMessage = typeof args.external_message === 'string' ? args.external_message : undefined
        const { ready, warnings } = mailboxAccounts(deps, args.account)
        const errors: string[] = []
        const list = await pool(ready, 2, async (a) => {
          try {
            const current = await a.outOfOffice()
            const nextAudience = (audience as OutOfOfficeAudience | undefined) ?? current.externalAudience
            // Die interne Antwort nur, wenn dieser Aufruf die Antwort nach außen einschaltet und noch keine gespeichert ist
            const switchedOn = !!audience && audience !== 'none' && current.externalAudience === 'none'
            const savedExternal = !!replyText(current.externalMessage) || /<img\b/i.test(current.externalMessage)
            const externalText = externalMessage ?? (switchedOn && !savedExternal && message != null ? message : undefined)
            const next: OutOfOffice = {
              status: !args.enabled ? 'disabled' : end != null ? 'scheduled' : 'alwaysEnabled',
              start: args.enabled && end != null ? (start ?? t0) : undefined,
              end: args.enabled ? end : undefined,
              internalMessage: message != null ? replyHtml(message) : current.internalMessage,
              externalMessage: externalText != null ? replyHtml(externalText) : current.externalMessage,
              externalAudience: nextAudience
            }
            return { account: label(a), ...formatOutOfOffice(await a.setOutOfOffice(next), now()) }
          } catch (e) {
            errors.push(`${label(a)}: ${(e as Error).message}`)
            return undefined
          }
        })
        if (!list.some(Boolean)) throw new ToolError(`Abwesenheit nicht gesetzt. ${errors.join('; ')}`)
        return { out_of_office: list.filter(Boolean), errors: errors.length ? errors : undefined, warnings: warnings.length ? warnings : undefined }
      }
    }
  ]
  return tools
}

export const SERVER_INSTRUCTIONS = [
  'Lesender Zugriff auf Microsoft Teams und die zugehörigen Postfächer über die App Plenum, für alle dort angemeldeten Konten.',
  'Nichts davon sendet oder markiert etwas als gelesen. Ändern lässt sich nur die eigene Abwesenheit (set_out_of_office), dazu kommen Mail-Entwürfe.',
  'Mail-Entwürfe: draft_mail öffnet einen Entwurf (neue Mail, Antwort oder Weiterleitung) im Editor von Plenum und legt ihn unter „Entwürfe“ ab. Senden muss der Nutzer selbst.',
  'Ablauf: list_conversations (oder list_teams für Kanäle) liefert conversation_id, get_messages liest einen Chat, search_messages sucht über viele Chats.',
  'Dateien in OneDrive, SharePoint und Kanälen: search_drive (Microsoft Search, auch im Dateiinhalt) oder list_drive_locations und list_drive_folder, Inhalt über read_file mit drive_id und item_id.',
  'In Chats geteilte Dateien: list_files oder die files/images einer Nachricht, Inhalt über read_file mit url.',
  'Anrufe: get_call_history, Mitschriften mit Zusammenfassung und Transkript (nur Mac): get_call_notes. Erwähnungen und Antworten: get_activity. Termine: get_calendar.',
  'Alles mit einer Person über alle Quellen (Chats, Mails, Anrufe, Mitschriften, Termine) in zeitlicher Reihenfolge: get_person_timeline.',
  'Aktueller Stand: Eine Aufgabe, Zusage oder Bitte aus einer Quelle (Mitschrift, Mail, Chat, verpasster Anruf) kann sich danach über einen anderen Kanal erledigt oder geändert haben. Bevor du sie als offen oder gültig nennst, prüfe für jede beteiligte Person mit get_person_timeline (since = Zeitpunkt der Quelle), was danach kam. Das Neueste gilt. Beispiel: Laut Mitschrift soll ich Anna zurückrufen, danach schrieb sie im Chat, dass sich das erledigt hat: Die Aufgabe ist erledigt.',
  'Offene Aufgaben (was ist heute zu tun, was ist noch offen) kommen aus mehreren Quellen: Aufgaben in Mitschriften (get_call_notes), Mails im Posteingang (ungelesene und markierte, flagged), ungelesene Chats, verpasste Anrufe und Termine. Sieh in alle und prüfe jede Aufgabe wie oben.',
  'Abwesenheit (lila Status „Nicht im Büro“ mit automatischen Antworten, z. B. Urlaub oder halber Tag): get_out_of_office, set_out_of_office.',
  'E-Mail: list_mail (Ordner, Standard Posteingang) oder search_mail (Exchange-Suche im ganzen Postfach) liefern message_id, get_mail den vollen Text, read_mail_attachment einen Anhang.',
  'Ohne account gelten die Werkzeuge für alle Konten. Zeiten sind Ortszeit mit Versatz (ISO 8601).'
].join(' ')
