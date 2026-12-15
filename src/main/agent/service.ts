// Agent in der App: Chats mit Verlauf (im Datenordner), Status und Anmeldung von Claude Code, Kontext aus
// der App. Electron-frei bis auf das, was index.ts hereingibt.
import { deleteSession } from '@anthropic-ai/claude-agent-sdk'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import {
  agentPrompt,
  chatTitle,
  DEFAULT_AGENT_PERMISSION_MODE,
  DEFAULT_AGENT_TITLE_MODEL,
  INLINE_IMAGE_TYPES,
  isAgentPermissionMode,
  MAX_AGENT_UPLOAD_BYTES,
  MAX_AGENT_UPLOADS,
  MAX_INLINE_IMAGE_BYTES,
  safeFileName,
  plenumAllowedTools,
  retitlePrompt,
  RETITLE_INSTRUCTIONS,
  titlePrompt,
  type AgentPermissionMode,
  type AgentChat,
  type AgentChatSummary,
  type AgentItem,
  type AgentPermissionAnswer,
  type AgentAttachment,
  type AgentRef,
  type AgentStatus,
  type AgentUpload,
  type ResolvedRef
} from '@shared/agent'
import type { ToolDef } from '../mcp/protocol'
import { authStatus, agentEnv, cliInfo, SignInProcess, type SignInMethod } from './cli'
import { AgentSession, type SessionImage } from './session'
import { generateTitle } from './title'
import type { AgentQuery } from './observability'
import type { InProcessServer } from './inprocess'

export interface AgentServiceDeps {
  dir: string
  // Plenums Werkzeuge, für den Kontext der Bezüge
  tools: ToolDef[]
  server: () => InProcessServer
  settings(): { claudePath?: string; model?: string; titleModel?: string; permissionMode?: AgentPermissionMode }
  emitStatus(s: AgentStatus): void
  emitChats(list: AgentChatSummary[]): void
  emitItem(chatId: string, item: AgentItem): void
  openExternal(url: string): void
  log(level: 'info' | 'warn', msg: string): void
  // query() des SDK mit Messung für PostHog. Ohne: unverändert
  query?: AgentQuery
}

// Arbeitsordner des Agenten (cwd von Claude Code), für alle Chats derselbe: So bleibt es ein Projekt in
// Claude Code, und resume findet jede Sitzung.
export const agentWorkspace = (dir: string): string => join(dir, 'workspace')

// Ordner eines Chats im Arbeitsordner: was der Nutzer gibt (uploads/) und was der Agent anlegt. Chats
// überschreiben sich so keine Dateien, und mit dem Chat verschwindet sein Ordner.
export const agentChatFolder = (dir: string, chatId: string): string => join(agentWorkspace(dir), 'chats', safeId(chatId))

const safeId = (id: string): string => id.replace(/[^\w-]/g, '')


const MAX_CHATS = 100
const MAX_CONTEXT = 16_000

export const AGENT_INSTRUCTIONS = [
  'In this session you are not working on code. You are the assistant built into Plenum, the desktop app in which the user reads and writes Microsoft Teams chats, Outlook mail and calendar for all of their accounts.',
  'Plenum gives you its data through the mcp__plenum__* tools (accounts, chats, channels, mail, attachments, calendar, calls, activity). The user may also have other MCP servers and skills configured (for example a task or knowledge system); use them when the request calls for it.',
  'A user message can start with a <plenum_context> block that Plenum adds. It holds the items the user referenced with @ or has open in the app (open_in_app="true"), usually with their content. "This mail" or "this chat" means the open item. Do not repeat the block back.',
  'Drafts: never paste a mail or chat message as text for the user to copy. Call mcp__plenum__draft_mail (use reply_to_message_id for replies, so the right account, recipients and quoted thread are set) or mcp__plenum__draft_chat_message. Plenum opens the draft in its editor and the user sends it. Do not add a signature. After drafting, say in one sentence what you drafted; do not repeat the draft.',
  'Attachments: pass local file paths in the attachments field of draft_mail. Use saved_to from read_mail_attachment or read_file for files from mails, Teams, OneDrive or SharePoint. A file you create goes in this chat\'s folder (see below). Copy any other local file into this chat\'s folder first. Each file can be at most 3 MB.',
  'Files the user gives you (pasted, dropped or picked in Plenum) are saved in this chat\'s folder under uploads/. An <attached_files> block before the message lists their paths. Small images are also in the message itself. Read the others with the Read tool, which handles PDFs, images and text. They can go into draft_mail attachments as they are.',
  'Write drafts in the language of the thread and in the user\'s style from earlier messages: short, direct, no filler.',
  'Current state: a task, promise or request from one source (a call note, mail, chat or missed call) may have been settled or changed later in another channel. Before you report it as open or still valid, call mcp__plenum__get_person_timeline for each person involved, with since set to the time of the source, and let the newest information win. Example: a call note says the user will call Anna back, and Anna wrote in chat afterwards that this is no longer needed, so the task is done. If a source could not be checked, say so.',
  'Open tasks (what is left today, what is still open) come from several places: tasks in call notes (get_call_notes), the inbox (unread and flagged mails), unread chats, missed calls and the calendar. Look at all of them, then check each task as described above.',
  'Sources: when an answer relies on a mail or chat, link it as markdown, [subject or chat title](plenum://mail/<account>/<message_id>) or [title](plenum://chat/<account>/<conversation_id>), with the account as the tools return it. The user clicks the link to open it in Plenum.',
  'Answer in the user\'s language. Keep answers short and concrete: lead with what matters, use a list only for several separate items, and quote the exact wording or date from the source when the user may check it.',
  'You may act on the user\'s behalf: use the tools you need without asking first in text. Depending on the user\'s settings, Plenum may still ask them before a step; if they deny it, continue without it. Drafts are never sent by you, the user sends them.'
].join('\n')

// Zeile im Systemprompt einer Sitzung: wohin ihre Dateien gehören
export function chatFolderInstruction(folder: string): string {
  return `This chat's folder is ${folder}. Save every file you create there (documents, exports, converted files), never loose in the working directory. Other chats have their own folders next to it; do not write into them. The user can open this folder from the chat's menu in Plenum. Follow this without mentioning it.`
}

interface Index {
  chats: AgentChatSummary[]
}

export class AgentService {
  private status: AgentStatus = { cli: { found: false }, checking: true }
  private signIn?: SignInProcess
  private chats = new Map<string, AgentChat>()
  private sessions = new Map<string, AgentSession>()
  // Laufende Anfragen an das Titelmodell, shutdown() bricht sie ab
  private titleRequests = new Set<AbortController>()
  // Laufendes Neubenennen je Chat, ein zweiter Klick wartet auf dasselbe Ergebnis
  private retitling = new Map<string, Promise<string>>()
  private saveTimers = new Map<string, NodeJS.Timeout>()
  // Ende des letzten Prozesses je Chat. Ein neuer startet erst danach, Löschen wartet darauf.
  private exits = new Map<string, Promise<void>>()
  // Vorab vergebene ID einer neuen Sitzung, bis Claude Code sie bestätigt (chat.sessionId)
  private plannedSessions = new Map<string, string>()
  private checking?: Promise<AgentStatus>

  private readonly d: AgentServiceDeps

  constructor(deps: AgentServiceDeps) {
    this.d = deps
    mkdirSync(this.chatDir(), { recursive: true })
    mkdirSync(this.cwd(), { recursive: true })
    for (const c of this.readIndex().chats)
      this.chats.set(c.id, {
        ...c,
        permissionMode: isAgentPermissionMode(c.permissionMode) ? c.permissionMode : undefined,
        done: c.done === true || undefined,
        seenAt: typeof c.seenAt === 'number' ? c.seenAt : undefined,
        running: false,
        waiting: undefined,
        items: []
      })
    // Löschen, das beim letzten Beenden noch auf Claude Code wartete
    for (const p of this.readPendingDeletes()) void this.forgetFiles(p.id, p.sessionId)
  }

  // Modus eines Chats: eigener, sonst der aus den Einstellungen
  private mode(chat: AgentChat): AgentPermissionMode {
    return chat.permissionMode ?? this.d.settings().permissionMode ?? DEFAULT_AGENT_PERMISSION_MODE
  }

  // Einstellung geändert: laufende Sitzungen ohne eigenen Modus übernehmen sie
  applyPermissionMode(): void {
    for (const [id, session] of this.sessions) {
      const chat = this.chats.get(id)
      if (chat) void session.setMode(this.mode(chat))
    }
  }

  // Abweichender Modus nur für diesen Chat, null: wieder wie in den Einstellungen
  setChatPermissionMode(chatId: string, mode: AgentPermissionMode | null): void {
    const chat = this.chats.get(chatId)
    if (!chat) return
    chat.permissionMode = mode ?? undefined
    void this.sessions.get(chatId)?.setMode(this.mode(chat))
    this.writeIndex()
    this.d.emitChats(this.list())
  }

  // ---------- Status und Anmeldung ----------

  getStatus(refresh = false): Promise<AgentStatus> {
    return !refresh && this.checked ? Promise.resolve(this.status) : this.check()
  }

  private checked = false
  private check(): Promise<AgentStatus> {
    this.checking ??= (async () => {
      this.setStatus({ ...this.status, checking: true })
      try {
        const cli = await cliInfo(this.d.settings().claudePath)
        const auth = cli.found && cli.path ? await authStatus(cli.path).catch(() => undefined) : undefined
        this.checked = true
        return this.setStatus({ cli, auth, signIn: this.signIn?.state, checking: false })
      } finally {
        this.checking = undefined
      }
    })()
    return this.checking
  }

  private setStatus(s: AgentStatus): AgentStatus {
    this.status = s
    this.d.emitStatus(s)
    return s
  }

  async startSignIn(method: SignInMethod): Promise<AgentStatus> {
    const st = await this.getStatus()
    if (!st.cli.found || !st.cli.path) throw new Error('Claude Code ist nicht installiert')
    this.signIn?.cancel()
    let opened = false
    const proc = new SignInProcess(
      (s) => {
        // Die CLI öffnet den Browser selbst. Unter macOS aus dem Dock klappt das nicht immer, deshalb hier auch.
        if (s.url && !opened) {
          opened = true
          this.d.openExternal(s.url)
        }
        this.setStatus({ ...this.status, signIn: s })
      },
      () => {
        if (this.signIn === proc) this.signIn = undefined
        void this.check()
      }
    )
    this.signIn = proc
    await proc.start(st.cli.path, method)
    return this.setStatus({ ...this.status, signIn: proc.state })
  }

  signInCode(code: string): void {
    this.signIn?.sendCode(code)
  }

  cancelSignIn(): void {
    this.signIn?.cancel()
    this.signIn = undefined
    this.setStatus({ ...this.status, signIn: undefined })
  }

  // ---------- Chats ----------

  list(): AgentChatSummary[] {
    return [...this.chats.values()]
      .map(({ id, title, updatedAt, permissionMode, done, seenAt }) => {
        const session = this.sessions.get(id)
        return { id, title, updatedAt, running: !!session?.running, waiting: !!session?.awaitingUser, permissionMode, done, seenAt }
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  get(id: string): AgentChat | null {
    const c = this.load(id)
    return c ? { ...c, running: !!this.sessions.get(id)?.running } : null
  }

  // Als erledigt markieren oder wieder öffnen
  setDone(id: string, done: boolean): void {
    const chat = this.chats.get(id)
    if (!chat || !!chat.done === done) return
    chat.done = done || undefined
    this.writeIndex()
    this.d.emitChats(this.list())
  }

  // Der Nutzer sieht den Chat: Bis hierher gilt er als gelesen
  markSeen(id: string): void {
    const chat = this.chats.get(id)
    if (!chat || (chat.seenAt ?? 0) >= chat.updatedAt) return
    chat.seenAt = chat.updatedAt
    this.writeIndex()
    this.d.emitChats(this.list())
  }

  // Löscht den Chat. Ordner und die Sitzung, die Claude Code dazu gespeichert hat, folgen, sobald der Prozess
  // beendet ist (forgetFiles).
  delete(id: string): void {
    const chat = this.load(id)
    const session = this.sessions.get(id)
    session?.close(true)
    this.sessions.delete(id)
    this.chats.delete(id)
    clearTimeout(this.saveTimers.get(id))
    this.saveTimers.delete(id)
    rmSync(this.chatFile(id), { force: true })
    this.writeIndex()
    this.d.emitChats(this.list())
    // Bis die Dateien weg sind, steht der Chat in deleted.json. Beendet sich Plenum vorher, geht es beim
    // nächsten Start weiter.
    const sessionId = () => chat?.sessionId ?? this.plannedSessions.get(id)
    this.writePendingDeletes([...this.readPendingDeletes().filter((p) => p.id !== id), { id, sessionId: sessionId() }])
    void this.forgetFiles(id, sessionId)
  }

  // Ordner des Chats, angelegt, falls er noch fehlt. null: Den Chat gibt es nicht.
  folder(id: string): string | null {
    if (!this.chats.has(id) || !safeId(id)) return null
    const dir = this.folderPath(id)
    mkdirSync(dir, { recursive: true })
    return dir
  }

  // Ordner des Chats und seine Sitzung bei Claude Code (~/.claude/projects/<arbeitsordner>/<sessionId>.jsonl)
  // entfernen. Erst wenn der Prozess beendet ist, sonst legt er beides beim Beenden wieder an. Die sessionId
  // kann bis dahin noch nachkommen.
  private async forgetFiles(id: string, sessionId: (() => string | undefined) | string | undefined): Promise<void> {
    // Ohne Prozess gleich, damit der Ordner sofort weg ist
    const exit = this.exits.get(id)
    if (exit) await exit
    this.exits.delete(id)
    try {
      if (safeId(id)) {
        rmSync(this.folderPath(id), { recursive: true, force: true })
        // Chats von vor den Chat-Ordnern hatten ihre Dateien in workspace/uploads/<id>
        rmSync(join(this.cwd(), 'uploads', safeId(id)), { recursive: true, force: true })
      }
      const sid = typeof sessionId === 'function' ? sessionId() : sessionId
      this.plannedSessions.delete(id)
      if (sid) await deleteSession(sid, { dir: this.cwd() }).catch((e: Error) => this.d.log('info', `[agent] Sitzung ${sid} nicht gelöscht: ${e.message}`))
      this.writePendingDeletes(this.readPendingDeletes().filter((p) => p.id !== id))
    } catch (e) {
      this.d.log('warn', `[agent] Dateien des Chats ${id} nicht gelöscht: ${(e as Error).message}`)
    }
  }

  private readPendingDeletes(): { id: string; sessionId?: string }[] {
    try {
      const raw = JSON.parse(readFileSync(join(this.d.dir, 'deleted.json'), 'utf8')) as unknown
      return Array.isArray(raw) ? raw.filter((p) => typeof p?.id === 'string' && (p.sessionId === undefined || typeof p.sessionId === 'string')) : []
    } catch {
      return []
    }
  }

  private writePendingDeletes(list: { id: string; sessionId?: string }[]): void {
    const file = join(this.d.dir, 'deleted.json')
    if (list.length) writeFileSync(file, JSON.stringify(list))
    else rmSync(file, { force: true })
  }

  // Frage stellen. Ohne chatId beginnt ein neuer Chat. Gibt die ID des Chats zurück.
  async send(chatId: string | undefined, text: string, refs: AgentRef[], focus?: AgentRef, uploads: AgentUpload[] = []): Promise<string> {
    // Wird der Agent währenddessen ausgeschaltet, startet diese Frage nichts mehr
    const epoch = this.epoch
    checkUploads(uploads)
    const st = await this.getStatus()
    if (!st.cli.found || !st.cli.path) throw new Error('Claude Code ist nicht installiert')
    const existing = chatId ? this.load(chatId) : null
    const chat = existing || this.create(text || uploads[0]?.name || '', refs)
    const files = await this.store(chat.id, uploads)
    const user: AgentItem = { kind: 'user', id: `u-${randomUUID()}`, text, refs, ...(files.length ? { files } : {}) }
    this.upsert(chat, user)
    // Eine neue Frage öffnet einen erledigten Chat wieder, die eigene Frage ist gelesen
    chat.done = undefined
    chat.seenAt = chat.updatedAt
    const resolved = await this.resolve(refs)
    this.checkExists(chat)
    const prompt = agentPrompt(text, resolved, focus, files)
    const images: SessionImage[] = uploads
      .filter((u) => INLINE_IMAGE_TYPES.includes(u.contentType) && u.size <= MAX_INLINE_IMAGE_BYTES)
      .map((u) => ({ mediaType: u.contentType as SessionImage['mediaType'], data: u.data }))
    let session = this.sessions.get(chat.id)
    // Scheitert der Moduswechsel, endet die alte Sitzung und eine neue setzt den Chat fort
    if (session?.alive && !(await session.setMode(this.mode(chat)))) session = undefined
    if (!session?.alive) {
      // Der vorige Prozess schreibt beim Beenden noch in die Sitzung, zwei auf einmal dürfen es nicht
      await this.exits.get(chat.id)
      const env = await agentEnv()
      if (epoch !== this.epoch) throw new Error('Der Agent wurde beendet')
      this.checkExists(chat)
      session = this.session(chat, st.cli.path, env)
      this.sessions.set(chat.id, session)
      this.exits.set(chat.id, session.finished)
      session.start()
    } else if (epoch !== this.epoch) throw new Error('Der Agent wurde beendet')
    else this.checkExists(chat)
    session.send(prompt, images)
    // Neuer Chat: Das Titelmodell benennt ihn, während der Agent schon arbeitet. Ohne Text bleibt der
    // Titel des angehängten Elements.
    if (!existing && text.trim()) void this.nameChat(chat, text, refs, st.cli.path, files)
    this.d.emitChats(this.list())
    return chat.id
  }

  // Neue Sitzung: ID schon jetzt, damit Löschen sie kennt, bevor Claude Code die erste Antwort meldet. Erst
  // dann gilt sie für resume, vorher gibt es dazu vielleicht noch nichts auf der Platte.
  private planSession(chatId: string): string {
    const id = randomUUID()
    this.plannedSessions.set(chatId, id)
    return id
  }

  // Gelöscht, während send noch lud: keine Sitzung mehr starten
  private checkExists(chat: AgentChat): void {
    if (this.chats.get(chat.id) !== chat) throw new Error('Den Chat gibt es nicht mehr')
  }

  async stop(chatId: string): Promise<void> {
    await this.sessions.get(chatId)?.interrupt()
  }

  answer(chatId: string, itemId: string, answer: AgentPermissionAnswer): void {
    this.sessions.get(chatId)?.answer(itemId, answer)
  }

  // Zählt jedes shutdown(), damit eine Frage, die gerade noch lädt, danach nichts mehr startet
  private epoch = 0

  shutdown(): void {
    this.epoch++
    this.signIn?.cancel()
    for (const s of this.sessions.values()) s.close()
    for (const a of this.titleRequests) a.abort()
    this.titleRequests.clear()
    for (const [id, timer] of this.saveTimers) {
      clearTimeout(timer)
      this.save(id)
    }
  }

  private session(chat: AgentChat, cliPath: string, env: NodeJS.ProcessEnv): AgentSession {
    const s = this.d.settings()
    return new AgentSession({
      cliPath,
      cwd: this.cwd(),
      env,
      systemPrompt: `${AGENT_INSTRUCTIONS}\n${chatFolderInstruction(this.folder(chat.id) ?? this.folderPath(chat.id))}`,
      server: this.d.server(),
      resume: chat.sessionId,
      sessionId: chat.sessionId ? undefined : this.planSession(chat.id),
      model: s.model,
      permissionMode: this.mode(chat),
      allowedTools: plenumAllowedTools(this.d.tools.map((x) => x.name)),
      onItem: (item) => this.upsert(chat, item),
      onSessionId: (id) => {
        this.plannedSessions.delete(chat.id)
        if (chat.sessionId === id) return
        chat.sessionId = id
        this.scheduleSave(chat.id)
      },
      onIdle: () => this.d.emitChats(this.list()),
      onClose: (error) => {
        if (this.sessions.get(chat.id)?.alive === false) this.sessions.delete(chat.id)
        if (error) {
          this.d.log('warn', `[agent] Sitzung beendet: ${error}`)
          this.upsert(chat, { kind: 'notice', id: `n-${randomUUID()}`, text: error.slice(0, 1000), tone: 'error' })
        }
        this.d.emitChats(this.list())
      },
      log: this.d.log,
      query: this.d.query
    })
  }

  private create(text: string, refs: AgentRef[]): AgentChat {
    const chat: AgentChat = { id: randomUUID(), title: chatTitle(text, refs), updatedAt: Date.now(), running: false, items: [] }
    this.chats.set(chat.id, chat)
    // Älteste Chats fallen weg
    const old = [...this.chats.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(MAX_CHATS)
    for (const c of old) this.delete(c.id)
    this.writeIndex()
    return chat
  }

  // Titel nach dem Inhalt der ersten Frage. Scheitert das, bleibt der vorläufige aus chatTitle.
  private async nameChat(chat: AgentChat, text: string, refs: AgentRef[], cliPath: string, files: AgentAttachment[] = []): Promise<void> {
    const provisional = chat.title
    const model = this.d.settings().titleModel || DEFAULT_AGENT_TITLE_MODEL
    const abort = new AbortController()
    this.titleRequests.add(abort)
    try {
      const title = await generateTitle({ cliPath, cwd: this.cwd(), env: await agentEnv(), model, prompt: titlePrompt(text, refs, files.map((f) => f.name)), abort, query: this.d.query })
      // Abgebrochen, gelöscht oder anders benannt, während das Modell lief
      if (!title || abort.signal.aborted || this.chats.get(chat.id) !== chat || chat.title !== provisional) return
      chat.title = title
      this.scheduleSave(chat.id)
      this.d.emitChats(this.list())
    } catch (e) {
      if (!abort.signal.aborted) this.d.log('warn', `[agent] Kein Titel (${model}): ${(e as Error).message}`)
    } finally {
      this.titleRequests.delete(abort)
    }
  }

  // Titel neu aus dem ganzen Verlauf, wie „Titel neu erzeugen“ in T3 Code. Gibt den neuen Titel zurück.
  retitle(id: string): Promise<string> {
    const running = this.retitling.get(id)
    if (running) return running
    const p = this.doRetitle(id).finally(() => this.retitling.delete(id))
    this.retitling.set(id, p)
    return p
  }

  private async doRetitle(id: string): Promise<string> {
    const model = this.d.settings().titleModel || DEFAULT_AGENT_TITLE_MODEL
    const abort = new AbortController()
    this.titleRequests.add(abort)
    try {
      const chat = this.load(id)
      if (!chat) throw new Error('Den Chat gibt es nicht mehr')
      const prompt = retitlePrompt(chat.items)
      if (!prompt) throw new Error('Der Chat hat noch keine Frage')
      const st = await this.getStatus()
      if (!st.cli.found || !st.cli.path) throw new Error('Claude Code ist nicht installiert')
      const title = await generateTitle({ cliPath: st.cli.path, cwd: this.cwd(), env: await agentEnv(), model, prompt, instructions: RETITLE_INSTRUCTIONS, abort, query: this.d.query })
      // shutdown() leert titleRequests
      if (!this.titleRequests.has(abort)) throw new Error('Der Agent wurde beendet')
      if (!title) throw new Error('Das Titelmodell hat keinen Titel geliefert')
      // Gelöscht, während das Modell lief
      if (this.chats.get(id) !== chat) return title
      chat.title = title
      this.scheduleSave(id)
      this.d.emitChats(this.list())
      return title
    } catch (e) {
      // Die Oberfläche zeigt nur einen allgemeinen Hinweis, der Grund steht hier. Beim Beenden still.
      if (this.titleRequests.has(abort)) this.d.log('warn', `[agent] Kein neuer Titel (${model}): ${(e as Error).message}`)
      throw e
    } finally {
      this.titleRequests.delete(abort)
    }
  }

  private upsert(chat: AgentChat, item: AgentItem): void {
    const i = chat.items.findIndex((x) => x.id === item.id)
    if (i >= 0) chat.items[i] = item
    else chat.items.push(item)
    chat.updatedAt = Date.now()
    this.d.emitItem(chat.id, item)
    this.scheduleSave(chat.id)
    // Freigaben ändern, ob der Chat auf den Nutzer wartet
    if (item.kind === 'permission') this.d.emitChats(this.list())
  }

  // Inhalt der Bezüge über dieselben Werkzeuge, die der Agent hat
  private async resolve(refs: AgentRef[]): Promise<ResolvedRef[]> {
    // fromEnd: bei Chats zählen die neuesten Nachrichten, sie stehen am Ende
    const run = async (name: string, args: Record<string, unknown>, fromEnd = false): Promise<string> => {
      const tool = this.d.tools.find((x) => x.name === name)
      if (!tool) throw new Error(`${name} fehlt`)
      const out = await tool.run(args)
      const text =
        out && typeof out === 'object' && Array.isArray((out as { content?: unknown }).content)
          ? ((out as { content: { type: string; text?: string }[] }).content.find((c) => c.type === 'text')?.text ?? '')
          : JSON.stringify(out)
      if (text.length <= MAX_CONTEXT) return text
      return fromEnd ? `(gekürzt, ältere über das Werkzeug) …\n${text.slice(-MAX_CONTEXT)}` : `${text.slice(0, MAX_CONTEXT)}\n… (gekürzt, mehr über das Werkzeug)`
    }
    return Promise.all(
      refs.map(async (ref): Promise<ResolvedRef> => {
        try {
          if (ref.kind === 'mail') return { ref, content: await run('get_mail', { message_id: ref.id, account: ref.accountId, max_chars: 12_000 }) }
          if (ref.kind === 'chat') return { ref, content: await run('get_messages', { conversation_id: ref.id, account: ref.accountId, limit: 40 }, true) }
          // Alles mit der Person aus Chats, Mails, Anrufen, Mitschriften und Terminen, über alle Konten
          if (ref.kind === 'person') return { ref, content: await run('get_person_timeline', { person: ref.id, limit: 40 }, true) }
          return { ref }
        } catch (e) {
          return { ref, error: (e as Error).message }
        }
      })
    )
  }

  // ---------- Dateien ----------

  private folderPath(chatId: string): string {
    return agentChatFolder(this.d.dir, chatId)
  }

  // Ordner für Dateien, die der Nutzer in diesem Chat gegeben hat. Im Arbeitsordner, damit Read sie ohne
  // Rückfrage liest und draft_mail sie anhängen darf.
  private uploadDir(chatId: string): string {
    return join(this.folderPath(chatId), 'uploads')
  }

  private async store(chatId: string, uploads: AgentUpload[]): Promise<AgentAttachment[]> {
    if (!uploads.length) return []
    const dir = this.uploadDir(chatId)
    mkdirSync(dir, { recursive: true })
    const taken = new Set(readdirSync(dir).map((f) => f.toLowerCase()))
    const out: AgentAttachment[] = []
    for (const u of uploads) {
      const name = freeName(safeFileName(u.name), taken)
      taken.add(name.toLowerCase())
      const path = join(dir, name)
      await writeFile(path, Buffer.from(u.data, 'base64'), { flag: 'wx' })
      out.push({ name, contentType: u.contentType || 'application/octet-stream', size: u.size, path, ...(u.thumb ? { thumb: u.thumb } : {}) })
    }
    return out
  }

  private cwd(): string {
    return agentWorkspace(this.d.dir)
  }

  private chatDir(): string {
    return join(this.d.dir, 'chats')
  }

  private chatFile(id: string): string {
    return join(this.chatDir(), `${id.replace(/[^\w-]/g, '')}.json`)
  }

  private load(id: string): AgentChat | null {
    const c = this.chats.get(id)
    if (!c) return null
    if (c.items.length || c.sessionId) return c
    try {
      const saved = JSON.parse(readFileSync(this.chatFile(id), 'utf8')) as Partial<AgentChat>
      if (Array.isArray(saved.items)) c.items = saved.items.map(settle)
      if (typeof saved.sessionId === 'string') c.sessionId = saved.sessionId
    } catch {
      /* noch nichts gespeichert */
    }
    return c
  }

  private scheduleSave(id: string): void {
    clearTimeout(this.saveTimers.get(id))
    this.saveTimers.set(
      id,
      setTimeout(() => {
        this.saveTimers.delete(id)
        this.save(id)
      }, 800)
    )
  }

  private save(id: string): void {
    const c = this.chats.get(id)
    if (!c) return
    try {
      writeFileSync(this.chatFile(id), JSON.stringify({ id: c.id, title: c.title, updatedAt: c.updatedAt, sessionId: c.sessionId, items: c.items }))
      this.writeIndex()
    } catch (e) {
      this.d.log('warn', `[agent] Chat nicht gespeichert: ${(e as Error).message}`)
    }
  }

  private readIndex(): Index {
    try {
      const raw = JSON.parse(readFileSync(join(this.d.dir, 'chats.json'), 'utf8')) as Partial<Index>
      const known = new Set(readdirSync(this.chatDir()).map((f) => f.replace(/\.json$/, '')))
      return { chats: (raw.chats ?? []).filter((c) => typeof c?.id === 'string' && known.has(c.id)) }
    } catch {
      return { chats: [] }
    }
  }

  private writeIndex(): void {
    const chats = this.list().map(({ id, title, updatedAt, permissionMode, done, seenAt }) => ({ id, title, updatedAt, running: false, permissionMode, done, seenAt }))
    writeFileSync(join(this.d.dir, 'chats.json'), JSON.stringify({ chats }))
  }
}

// Grenzen auch hier, die Oberfläche könnte sie umgehen
function checkUploads(uploads: AgentUpload[]): void {
  if (!Array.isArray(uploads)) throw new Error('Dateien fehlen')
  if (uploads.length > MAX_AGENT_UPLOADS) throw new Error(`Höchstens ${MAX_AGENT_UPLOADS} Dateien je Nachricht`)
  for (const u of uploads) {
    if (typeof u?.name !== 'string' || typeof u.data !== 'string' || typeof u.contentType !== 'string') throw new Error('Datei ungültig')
    // Größe aus den Daten, nicht aus der Angabe
    u.size = Buffer.byteLength(u.data, 'base64')
    if (u.size > MAX_AGENT_UPLOAD_BYTES) throw new Error(`${u.name}: größer als ${MAX_AGENT_UPLOAD_BYTES / 1024 / 1024} MB`)
    if (u.thumb != null && (typeof u.thumb !== 'string' || !/^data:image\/(png|jpeg|webp);base64,/.test(u.thumb) || u.thumb.length > 200_000)) u.thumb = undefined
  }
}

// Name, den es im Ordner noch nicht gibt: bild.png, bild (2).png, …
function freeName(name: string, taken: Set<string>): string {
  if (!taken.has(name.toLowerCase())) return name
  const ext = extname(name)
  const stem = name.slice(0, name.length - ext.length)
  for (let i = 2; ; i++) {
    const next = `${stem} (${i})${ext}`
    if (!taken.has(next.toLowerCase())) return next
  }
}

// Gespeicherte Einträge nach einem Neustart: Was lief, ist vorbei
function settle(item: AgentItem): AgentItem {
  if (item.kind === 'tool' && item.state === 'running') return { ...item, state: 'error' }
  if (item.kind === 'permission' && item.state === 'pending') return { ...item, state: 'denied' }
  if (item.kind === 'assistant' && item.streaming) return { ...item, streaming: false }
  return item
}
