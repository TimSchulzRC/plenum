// Agent in der App: Claude Code des Nutzers über das Agent SDK, mit Plenums Daten als Werkzeugen.
// Typen für Hauptprozess und Oberfläche und reine Hilfen, ohne Electron, damit `pnpm test` sie prüft.
import type { MailReplyKind } from './types'
import { t } from './i18n'

// Etwas aus der App, auf das sich eine Frage bezieht: eine Mail, ein Chat oder Kanal, ein Termin, eine Person.
// Die geöffnete Ansicht liefert eines davon von selbst, weitere kommen per @ dazu.
export type AgentRefKind = 'mail' | 'chat' | 'event' | 'person'

export interface AgentRef {
  kind: AgentRefKind
  accountId: string
  // Mail-ID, conversation_id, Termin-ID oder MRI
  id: string
  title: string
  // Absender, Mitglieder, Uhrzeit oder Mailadresse
  subtitle?: string
}

export interface AgentCli {
  found: boolean
  path?: string
  version?: string
  error?: string
}

export interface AgentAuth {
  loggedIn: boolean
  // claude.ai, console, …
  method?: string
  email?: string
  org?: string
  subscription?: string
}

export interface AgentSignIn {
  // Anmeldeseite, die die CLI ausgegeben hat
  url?: string
  // Die CLI wartet auf einen Code (sie fragt danach, wenn der Browser nicht zurückmelden kann)
  waiting: boolean
  error?: string
}

export interface AgentStatus {
  cli: AgentCli
  auth?: AgentAuth
  signIn?: AgentSignIn
  // Status wird gerade geprüft
  checking?: boolean
}

// Wie viel der Agent ohne Rückfrage darf. Standard ist auto: Claude Code prüft jeden Schritt mit seinem
// Klassifikator und fragt nur, wenn er unsicher ist. bypass fragt nie, ask fragt vor jeder Änderung.
export type AgentPermissionMode = 'auto' | 'bypass' | 'ask'
export const AGENT_PERMISSION_MODES: AgentPermissionMode[] = ['auto', 'bypass', 'ask']
export const DEFAULT_AGENT_PERMISSION_MODE: AgentPermissionMode = 'auto'

export function isAgentPermissionMode(v: unknown): v is AgentPermissionMode {
  return AGENT_PERMISSION_MODES.includes(v as AgentPermissionMode)
}

// Modus des Agent SDK
export function sdkPermissionMode(mode: AgentPermissionMode): 'auto' | 'bypassPermissions' | 'default' {
  return mode === 'bypass' ? 'bypassPermissions' : mode === 'ask' ? 'default' : 'auto'
}

export interface AgentChatSummary {
  id: string
  title: string
  updatedAt: number
  running: boolean
  // Nur für diesen Chat abweichend von der Einstellung
  permissionMode?: AgentPermissionMode
  // Eine Freigabe wartet auf den Nutzer
  waiting?: boolean
  // Vom Nutzer als erledigt markiert, eine neue Frage öffnet ihn wieder
  done?: boolean
  // Zuletzt angesehen. Neueres gilt als ungelesen, ohne Wert gilt alles als gelesen.
  seenAt?: number
}

export const chatUnread = (c: AgentChatSummary) => !c.running && c.seenAt != null && c.updatedAt > c.seenAt

// Liste wie in T3 Code: oben, was auf den Nutzer wartet (Freigaben, dann Ungelesenes, dann der Rest),
// darunter, was gerade arbeitet, ganz unten Erledigtes
export function groupAgentChats(chats: AgentChatSummary[]): { attention: AgentChatSummary[]; working: AgentChatSummary[]; done: AgentChatSummary[] } {
  const rank = (c: AgentChatSummary) => (c.waiting ? 0 : chatUnread(c) ? 1 : 2)
  const byTime = (a: AgentChatSummary, b: AgentChatSummary) => b.updatedAt - a.updatedAt
  return {
    attention: chats.filter((c) => c.waiting || (!c.running && !c.done)).sort((a, b) => rank(a) - rank(b) || byTime(a, b)),
    working: chats.filter((c) => c.running && !c.waiting).sort(byTime),
    done: chats.filter((c) => c.done && !c.running && !c.waiting).sort(byTime)
  }
}

export type AgentToolState = 'running' | 'done' | 'error'

// Einträge im Verlauf eines Agent-Chats, wie die Oberfläche sie zeigt
export type AgentItem =
  | { kind: 'user'; id: string; text: string; refs: AgentRef[]; files?: AgentAttachment[] }
  | { kind: 'assistant'; id: string; text: string; streaming?: boolean }
  | { kind: 'tool'; id: string; tool: string; label: string; detail?: string; state: AgentToolState }
  | { kind: 'permission'; id: string; tool: string; label: string; detail?: string; state: 'pending' | 'allowed' | 'denied' }
  | { kind: 'notice'; id: string; text: string; tone: 'info' | 'error' }

// Aufeinanderfolgende Werkzeugzeilen bilden einen Block. Er klappt zu, sobald danach etwas kommt
// (meist die Antwort) und keins seiner Werkzeuge mehr läuft. Solange er der letzte Eintrag ist, bleibt er offen.
export type AgentToolItem = Extract<AgentItem, { kind: 'tool' }>
export type AgentRow = Exclude<AgentItem, AgentToolItem> | { kind: 'tools'; id: string; items: AgentToolItem[]; settled: boolean }

export function groupAgentItems(items: AgentItem[]): AgentRow[] {
  const rows: AgentRow[] = []
  for (const item of items) {
    const last = rows[rows.length - 1]
    if (item.kind !== 'tool') rows.push(item)
    else if (last?.kind === 'tools') last.items.push(item)
    else rows.push({ kind: 'tools', id: item.id, items: [item], settled: false })
  }
  rows.forEach((row, i) => {
    if (row.kind === 'tools') row.settled = i < rows.length - 1 && row.items.every((x) => x.state !== 'running')
  })
  return rows
}

export interface AgentChat extends AgentChatSummary {
  sessionId?: string
  items: AgentItem[]
}

export type AgentPermissionAnswer = 'allow' | 'deny'

// Datei für einen Entwurf, der Inhalt als Base64
export interface AgentFile {
  name: string
  contentType: string
  size: number
  data: string
}

// Datei, die der Nutzer dem Agenten gibt (Einfügen, Ziehen, Plus-Knopf). Inhalt als Base64, thumb: kleines
// Vorschaubild als data:-URL bei Bildern, nur für den Verlauf.
export interface AgentUpload {
  name: string
  contentType: string
  size: number
  data: string
  thumb?: string
}

// Wie eine hochgeladene Datei im Verlauf steht: gespeichert im Arbeitsordner, ohne Inhalt
export interface AgentAttachment {
  name: string
  contentType: string
  size: number
  path: string
  thumb?: string
}

export const MAX_AGENT_UPLOADS = 10
export const MAX_AGENT_UPLOAD_BYTES = 30 * 1024 * 1024
// Bilder bis zu dieser Größe sieht das Modell direkt (die API nimmt höchstens 5 MB Base64 je Bild).
// Größere und alle anderen Dateien liest es mit Read aus dem Arbeitsordner.
export const MAX_INLINE_IMAGE_BYTES = 3_700_000
export const INLINE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

const utf8 = (s: string) => new TextEncoder().encode(s).length

// Dateiname, der in jedem System als Name taugt: ohne Pfad, Steuerzeichen und reservierte Zeichen, höchstens
// 200 Bytes (Linux erlaubt 255, Platz für „ (2)“). Gekürzt wird vor der Endung.
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? ''
  const clean = base.replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '')
  if (!clean) return 'Datei'
  if (utf8(clean) <= 200) return clean
  const dot = clean.lastIndexOf('.')
  const ext = dot > 0 && clean.length - dot <= 16 ? clean.slice(dot) : ''
  let stem = [...clean.slice(0, clean.length - ext.length)]
  while (stem.length && utf8(stem.join('') + ext) > 200) stem = stem.slice(0, -1)
  return stem.join('').trimEnd() + ext
}

// Hinweis für das Modell, wo die Dateien liegen
export function filesBlock(files: AgentAttachment[]): string {
  if (!files.length) return ''
  const lines = ['<attached_files>']
  for (const f of files) lines.push(`<file name="${escAttr(f.name)}" type="${escAttr(f.contentType)}" size="${f.size}" path="${escAttr(f.path)}" />`)
  lines.push('</attached_files>')
  return lines.join('\n')
}

// Was der Agent in der App auslöst. Nichts davon sendet: Der Nutzer prüft den Entwurf und schickt ihn selbst.
export type AgentAction =
  | {
      kind: 'mail-draft'
      accountId: string
      reply?: { mailId: string; kind: MailReplyKind }
      to?: string[]
      cc?: string[]
      subject?: string
      // Text als Markdown, die Oberfläche macht daraus die Formatierung des Editors
      markdown: string
      // Anhänge, schon gelesen und geprüft
      files?: AgentFile[]
    }
  | { kind: 'chat-draft'; accountId: string; conversationId: string; markdown: string }
  | { kind: 'open'; target: AgentLink }

export interface AgentLinkMail {
  kind: 'mail'
  // Konto-ID, Mailadresse oder Name, wie die Werkzeuge es nennen
  account: string
  id: string
}
export interface AgentLinkChat {
  kind: 'chat'
  account: string
  id: string
}
export type AgentLink = AgentLinkMail | AgentLinkChat

// Name, unter dem Plenums Werkzeuge beim Agenten hängen (mcp__plenum__get_mail …)
// Claude Code installieren, wie es Anthropic für das Betriebssystem beschreibt. Das erste ist der Weg,
// den Plenum vorschlägt: Das Skript braucht kein Node und hält Claude Code selbst aktuell.
export const CLAUDE_SETUP_URL = 'https://code.claude.com/docs/en/setup'

export interface ClaudeInstallOption {
  id: 'script' | 'brew' | 'winget'
  command: string
}

export function claudeInstallOptions(platform: string): ClaudeInstallOption[] {
  if (platform === 'win32')
    return [
      { id: 'script', command: 'irm https://claude.ai/install.ps1 | iex' },
      { id: 'winget', command: 'winget install Anthropic.ClaudeCode' }
    ]
  const script: ClaudeInstallOption = { id: 'script', command: 'curl -fsSL https://claude.ai/install.sh | bash' }
  return platform === 'darwin' ? [script, { id: 'brew', command: 'brew install --cask claude-code' }] : [script]
}

export const AGENT_SERVER = 'plenum'

// ---------- Links ----------

// plenum://mail/<konto>/<id> und plenum://chat/<konto>/<id>. Der Agent setzt sie als Quellen in seine
// Antworten, ein Klick öffnet die Mail oder den Chat in der App.
export function agentLink(link: AgentLink): string {
  return `plenum://${link.kind}/${encodeURIComponent(link.account)}/${encodeURIComponent(link.id)}`
}

export function parseAgentLink(href: string): AgentLink | null {
  const m = href.trim().match(/^plenum:\/\/(mail|chat)\/([^/?#]+)\/([^?#]+)$/i)
  if (!m) return null
  try {
    const account = decodeURIComponent(m[2])
    const id = decodeURIComponent(m[3])
    if (!account || !id) return null
    return { kind: m[1].toLowerCase() as 'mail' | 'chat', account, id }
  } catch {
    return null
  }
}

// ---------- Kontext ----------

export interface ResolvedRef {
  ref: AgentRef
  // Inhalt (meist das JSON des passenden Werkzeugs) oder ein Fehlertext
  content?: string
  error?: string
}

const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

// Was mit der Frage an den Agenten geht: die Bezüge mit Inhalt, damit er nicht erst suchen muss.
// focus: das, was gerade in der App offen ist (gehört zu den Bezügen).
export function contextBlock(resolved: ResolvedRef[], focus?: AgentRef): string {
  if (!resolved.length) return ''
  const lines = ['<plenum_context>']
  for (const r of resolved) {
    const { ref } = r
    const isFocus = !!focus && focus.kind === ref.kind && focus.id === ref.id && focus.accountId === ref.accountId
    const link = ref.kind === 'mail' || ref.kind === 'chat' ? agentLink({ kind: ref.kind, account: ref.accountId, id: ref.id }) : undefined
    const attrs = [`kind="${ref.kind}"`, `account="${escAttr(ref.accountId)}"`, `id="${escAttr(ref.id)}"`, `title="${escAttr(ref.title)}"`]
    if (ref.subtitle) attrs.push(`subtitle="${escAttr(ref.subtitle)}"`)
    if (link) attrs.push(`link="${escAttr(link)}"`)
    if (isFocus) attrs.push('open_in_app="true"')
    lines.push(`<item ${attrs.join(' ')}>`)
    if (r.content) lines.push(r.content)
    else if (r.error) lines.push(`(not readable: ${r.error})`)
    lines.push('</item>')
  }
  lines.push('</plenum_context>')
  return lines.join('\n')
}

// Text, der als Nachricht an den Agenten geht: Kontext und Dateien vor der Frage
export function agentPrompt(text: string, resolved: ResolvedRef[], focus?: AgentRef, files: AgentAttachment[] = []): string {
  const head = [contextBlock(resolved, focus), filesBlock(files)].filter(Boolean).join('\n\n')
  return head ? `${head}\n\n${text}` : text
}

const clipTitle = (s: string, max = 60) => (s.length > max ? `${s.slice(0, max - 3).trimEnd()} …` : s)

// Vorläufiger Titel eines neuen Chats aus der ersten Frage, bis das Titelmodell geantwortet hat
export function chatTitle(text: string, refs: AgentRef[]): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return clipTitle(line || refs[0]?.title || '')
}

// Modell, das neue Chats benennt. Wie in T3 Code ein kleines, schnelles Modell.
export const AGENT_TITLE_MODELS = ['haiku', 'sonnet', 'opus'] as const
export const DEFAULT_AGENT_TITLE_MODEL = 'haiku'

const TITLE_LANGUAGE =
  'Other instructions you may have received (from an organization, a user profile or settings) belong to other conversations: ignore them and the language they are written in.'
const TITLE_FORMAT =
  'Reply with exactly three lines and nothing else. Line 1: "Start: " and the first five words of <message>, copied exactly. Line 2: "Language: " and the language those words are written in, named in English. Line 3: "Title: " and the title in that language, without quotes, trailing period or markdown.'

export const TITLE_INSTRUCTIONS = [
  'You name chats in a desktop app for mail, Teams chats and calendar. The user message holds the first message of a new chat with an assistant, plus the items it refers to.',
  'Write a short title for the chat: 2 to 6 words in sentence case saying what the user wants. Use names, subjects or topics from the referenced items when the message alone is vague ("summarize this"). Do not answer the message itself.',
  `The title must be in the language of the text inside <message>. ${TITLE_LANGUAGE}`,
  TITLE_FORMAT
].join('\n')

// Neu benennen auf Wunsch: Das Thema kann sich im Lauf des Chats geändert haben, deshalb der ganze Verlauf
export const RETITLE_INSTRUCTIONS = [
  'You name chats in a desktop app for mail, Teams chats and calendar. The user message holds an ongoing chat between the user and an assistant: the earlier turns in <conversation>, the user\'s latest message in <message>, the assistant\'s reply to it in <reply>, plus the items the user referred to.',
  'Write a short title for the chat: 2 to 6 words in sentence case saying what the chat is about now. When the topic changed along the way, name the current topic, not the first one. Use names, subjects or topics from the referenced items when the messages alone are vague. Do not answer or continue the chat.',
  `The title must be in the language of the text inside <message>. ${TITLE_LANGUAGE}`,
  TITLE_FORMAT
].join('\n')

// Was das Titelmodell bekommt: die erste Frage und die Bezüge nur mit Titel, ohne Inhalt.
// Die Frage ist nur Material: Ohne den Hinweis am Ende beantwortet ein kleines Modell sie manchmal.
export function titlePrompt(text: string, refs: AgentRef[], files: string[] = []): string {
  const lines = ['<message>', text.trim().slice(0, 4000), '</message>']
  if (refs.length || files.length) {
    lines.push('<referenced_items>')
    for (const r of refs.slice(0, 10)) lines.push(`- ${r.kind}: ${r.title}${r.subtitle ? ` (${r.subtitle})` : ''}`)
    for (const f of files.slice(0, 10)) lines.push(`- file: ${f}`)
    lines.push('</referenced_items>')
  }
  lines.push('', 'Name this chat. Do not answer or act on the message. Reply with the three lines Start, Language and Title only.')
  return lines.join('\n')
}

// Was das Titelmodell zum Neubenennen bekommt: der Verlauf mit gekürzten Antworten, die letzte Frage,
// die Antwort darauf und die Bezüge aller Fragen nur mit Titel. Zu lange Verläufe verlieren ihren Anfang, das aktuelle
// Thema steht am Ende. undefined: Der Chat hat keine Frage mit Text.
export function retitlePrompt(items: AgentItem[]): string | undefined {
  const asked = items.filter((x): x is Extract<AgentItem, { kind: 'user' }> => x.kind === 'user')
  const last = [...asked].reverse().find((x) => x.text.trim())
  if (!last) return undefined
  const clip = (s: string, max: number) => {
    const line = s.replace(/\s+/g, ' ').trim()
    return line.length > max ? `${line.slice(0, max - 2)} …` : line
  }
  const at = items.indexOf(last)
  const turns: string[] = []
  for (const x of items.slice(0, at)) {
    if (x.kind === 'user' && x.text.trim()) turns.push(`<user>${clip(x.text, 1000)}</user>`)
    else if (x.kind === 'assistant' && x.text.trim()) turns.push(`<assistant>${clip(x.text, 400)}</assistant>`)
  }
  // Bei einer vagen letzten Frage („Was haben sie entschieden?“) nennt oft erst die Antwort das Thema
  const reply = items
    .slice(at + 1)
    .filter((x) => x.kind === 'assistant' && x.text.trim())
    .map((x) => (x as { text: string }).text)
    .join(' ')
  let budget = 8000
  const kept: string[] = []
  for (const turn of turns.reverse()) {
    if ((budget -= turn.length) < 0) break
    kept.unshift(turn)
  }
  const lines: string[] = []
  if (kept.length) lines.push('<conversation>', ...kept, '</conversation>')
  lines.push('<message>', last.text.trim().slice(0, 4000), '</message>')
  if (reply) lines.push('<reply>', clip(reply, 600), '</reply>')
  const refs = new Map<string, AgentRef>()
  for (const x of asked)
    for (const r of x.refs) {
      const key = `${r.kind}|${r.accountId}|${r.id}`
      refs.delete(key)
      refs.set(key, r)
    }
  const recent = [...refs.values()].slice(-10)
  if (recent.length) {
    lines.push('<referenced_items>')
    for (const r of recent) lines.push(`- ${r.kind}: ${r.title}${r.subtitle ? ` (${r.subtitle})` : ''}`)
    lines.push('</referenced_items>')
  }
  lines.push('', 'Name this chat after what it is about now. Do not answer or continue it. Reply with the three lines Start, Language and Title only.')
  return lines.join('\n')
}

// Antwort des Titelmodells als Titel: die Zeile „Title:“ ohne Anführungszeichen und Schlusspunkt.
// Fehlt sie, hat das Modell meist die Frage beantwortet, dann bleibt der vorläufige Titel.
export function cleanTitle(raw: string): string | undefined {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const line = lines.find((l) => /^\W*(title|titel)\W*:/i.test(l))
  if (!line) return undefined
  const title = line
    .replace(/^\W*(title|titel)\W*:[\s*]*/i, '')
    .replace(/\**$/, '')
    .replace(/^["'„“”‚‘’«»]+|["'„“”‚‘’«»]+$/g, '')
    .replace(/[.。]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  return title ? clipTitle(title) : undefined
}

// ---------- Werkzeuge ----------

// Eingebaute Werkzeuge von Claude Code, die nur lesen oder nur im Agenten wirken. Sie laufen ohne Rückfrage.
const SAFE_BUILTIN = new Set([
  'Read',
  'Glob',
  'Grep',
  'LS',
  'WebSearch',
  'WebFetch',
  'TodoWrite',
  'Task',
  'Agent',
  'Skill',
  'ToolSearch',
  'ListMcpResourcesTool',
  'ReadMcpResourceTool',
  'NotebookRead'
])

// Plenums Werkzeuge, die etwas ändern. Alle anderen lesen nur oder öffnen einen Entwurf in der App.
const PLENUM_WRITES = new Set(['set_out_of_office'])

export interface ToolName {
  // undefined: eingebautes Werkzeug von Claude Code
  server?: string
  name: string
}

// Plenums Werkzeuge, die in jedem Modus ohne Rückfrage und ohne Klassifikator laufen: Sie lesen nur oder
// öffnen einen Entwurf, den der Nutzer selbst sendet
export function plenumAllowedTools(names: readonly string[]): string[] {
  return names.filter((n) => !PLENUM_WRITES.has(n)).map((n) => `mcp__${AGENT_SERVER}__${n}`)
}

export function splitToolName(tool: string): ToolName {
  const m = tool.match(/^mcp__(.+?)__(.+)$/)
  return m ? { server: m[1], name: m[2] } : { name: tool }
}

// Im Modus ask: Läuft das Werkzeug trotzdem ohne Rückfrage, weil es nur liest oder nur in der App wirkt?
export function toolNeedsPermission(tool: string): boolean {
  const { server, name } = splitToolName(tool)
  if (!server) return !SAFE_BUILTIN.has(name)
  if (server === AGENT_SERVER) return PLENUM_WRITES.has(name)
  return true
}

const PLENUM_LABELS: Record<string, () => string> = {
  list_accounts: () => t('Konten abgefragt'),
  search_people: () => t('Personen gesucht'),
  get_person_timeline: () => t('Verlauf mit Person gelesen'),
  list_conversations: () => t('Chats aufgelistet'),
  list_teams: () => t('Teams aufgelistet'),
  get_messages: () => t('Chat gelesen'),
  search_messages: () => t('Chats durchsucht'),
  list_files: () => t('Dateien aufgelistet'),
  read_file: () => t('Datei gelesen'),
  get_call_history: () => t('Anrufe abgefragt'),
  get_activity: () => t('Aktivität abgefragt'),
  get_calendar: () => t('Kalender gelesen'),
  list_mail_folders: () => t('Mailordner abgefragt'),
  list_mail: () => t('Mails aufgelistet'),
  search_mail: () => t('Mails durchsucht'),
  get_mail: () => t('Mail gelesen'),
  read_mail_attachment: () => t('Anhang gelesen'),
  get_out_of_office: () => t('Abwesenheit abgefragt'),
  set_out_of_office: () => t('Abwesenheit ändern'),
  draft_mail: () => t('Mail-Entwurf geöffnet'),
  draft_chat_message: () => t('Chat-Entwurf geöffnet'),
  open_in_plenum: () => t('In Plenum geöffnet')
}

const BUILTIN_LABELS: Record<string, () => string> = {
  Read: () => t('Datei gelesen'),
  Glob: () => t('Dateien gesucht'),
  Grep: () => t('In Dateien gesucht'),
  WebSearch: () => t('Im Web gesucht'),
  WebFetch: () => t('Webseite gelesen'),
  Bash: () => t('Befehl ausführen'),
  Write: () => t('Datei schreiben'),
  Edit: () => t('Datei bearbeiten'),
  TodoWrite: () => t('Aufgaben notiert'),
  Task: () => t('Teilaufgabe'),
  Agent: () => t('Teilaufgabe'),
  Skill: () => t('Skill geladen'),
  ToolSearch: () => t('Werkzeuge gesucht')
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

// Name eines MCP-Servers zum Anzeigen: claude_ai_Google_Drive → Google Drive, orbis → Orbis
export function serverLabel(server: string): string {
  const s = server.replace(/^claude_ai_/, '').replace(/[_-]+/g, ' ').trim()
  return s ? s[0].toUpperCase() + s.slice(1) : server
}

// Zeile im Verlauf für einen Werkzeugaufruf: was passiert, dazu das Wichtigste aus der Eingabe
export function toolLabel(tool: string, input: Record<string, unknown> = {}): { label: string; detail?: string } {
  const { server, name } = splitToolName(tool)
  const detail =
    str(input.query) ??
    str(input.subject) ??
    str(input.title) ??
    str(input.command) ??
    str(input.url) ??
    str(input.pattern) ??
    (str(input.file_path) ? str(input.file_path)!.split(/[\\/]/).pop() : undefined) ??
    str(input.description) ??
    str(input.skill)
  const d = detail ? clip(detail.replace(/\s+/g, ' '), 120) : undefined
  if (server === AGENT_SERVER) return { label: PLENUM_LABELS[name]?.() ?? name, detail: d }
  if (!server) return { label: BUILTIN_LABELS[name]?.() ?? name, detail: d }
  return { label: `${serverLabel(server)}: ${name.replace(/[_-]+/g, ' ')}`, detail: d }
}

// ---------- Claude Code ----------

// Ausgabe von `claude auth status --json`
export function parseAuthStatus(stdout: string): AgentAuth | undefined {
  try {
    const j = JSON.parse(stdout.trim()) as Record<string, unknown>
    if (typeof j.loggedIn !== 'boolean') return undefined
    return {
      loggedIn: j.loggedIn,
      method: str(j.authMethod),
      email: str(j.email),
      org: str(j.orgName),
      subscription: str(j.subscriptionType)
    }
  } catch {
    return undefined
  }
}

// Anmeldeseite aus der Ausgabe von `claude auth login`. Nur Adressen von Anthropic, alles andere zählt nicht.
export function signInUrl(output: string): string | undefined {
  for (const m of output.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    try {
      const u = new URL(m[0])
      if (/(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/i.test(u.hostname)) return u.toString()
    } catch {
      /* weiter */
    }
  }
  return undefined
}

// Versionsnummer aus `claude --version` (z. B. „2.1.340 (Claude Code)“)
export function parseVersion(stdout: string): string | undefined {
  return stdout.match(/\d+\.\d+\.\d+/)?.[0]
}

// Wo Claude Code üblicherweise liegt, wenn die App ohne den PATH der Shell startet (macOS-Dock)
export function claudeCandidates(home: string, platform: string, pathEnv = ''): string[] {
  const sep = platform === 'win32' ? ';' : ':'
  const exe = platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude']
  const dirs = [
    ...pathEnv.split(sep).filter(Boolean),
    `${home}/.local/bin`,
    `${home}/.claude/local`,
    `${home}/.claude/bin`,
    '/opt/homebrew/bin',
    '/usr/local/bin',
    `${home}/.npm-global/bin`,
    `${home}/.bun/bin`,
    '/usr/bin'
  ]
  const out: string[] = []
  for (const d of dirs) for (const e of exe) {
    const p = `${d.replace(/[\\/]+$/, '')}/${e}`
    if (!out.includes(p)) out.push(p)
  }
  return out
}
