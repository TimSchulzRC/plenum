// Eine laufende Unterhaltung mit Claude Code über das Agent SDK. Der Prozess bleibt zwischen den Fragen
// offen (Eingaben über eine Warteschlange), nach einer Weile Ruhe geht er zu und setzt beim nächsten Mal
// mit resume fort. Übersetzt die Nachrichten des SDK in Einträge für den Verlauf (AgentItem).
import { type CanUseTool, type PermissionResult, type Query, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { AGENT_SERVER, sdkPermissionMode, toolLabel, toolNeedsPermission, type AgentItem, type AgentPermissionAnswer, type AgentPermissionMode } from '@shared/agent'
import { t } from '@shared/i18n'
import type { InProcessServer } from './inprocess'
import { plainQuery, type AgentQuery } from './observability'

export interface SessionOptions {
  cliPath: string
  cwd: string
  env: NodeJS.ProcessEnv
  systemPrompt: string
  server: InProcessServer
  resume?: string
  // ID für eine neue Sitzung (ohne resume), damit sie schon vor der ersten Antwort feststeht
  sessionId?: string
  model?: string
  // Modus beim Start, später per setMode
  permissionMode: AgentPermissionMode
  // Werkzeuge, die ohne Rückfrage laufen (Plenums lesende Werkzeuge)
  allowedTools: string[]
  // Neuer oder geänderter Eintrag im Verlauf
  onItem(item: AgentItem): void
  onSessionId(id: string): void
  // Eine Antwort ist fertig (oder abgebrochen)
  onIdle(): void
  // Der Prozess ist zu. error: warum, wenn unerwartet
  onClose(error?: string): void
  log(level: 'info' | 'warn', msg: string): void
  // query() des SDK, mit Messung für PostHog (observability.ts). Standard: ohne
  query?: AgentQuery
}

export interface SessionImage {
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'
  // Base64
  data: string
}

// Schließt den Prozess nach so viel Ruhe. Der nächste Satz setzt die Sitzung fort.
const IDLE_CLOSE_MS = 10 * 60_000

type Block = { type: string; id?: string; name?: string; input?: unknown; text?: string; tool_use_id?: string; is_error?: boolean; content?: unknown }

// Wie viel ein Modus ohne Rückfrage erlaubt
const FREEDOM: Record<string, number> = { default: 0, plan: 0, dontAsk: 0, auto: 1, acceptEdits: 1, bypassPermissions: 2 }
const looser = (got: string, want: string) => (FREEDOM[got] ?? 2) > (FREEDOM[want] ?? 0)

export class AgentSession {
  private q?: Query
  private abort = new AbortController()
  private waiting: ((m: SDKUserMessage | null) => void) | null = null
  private queue: (SDKUserMessage | null)[] = []
  private closed = false
  private busy = false
  private idleTimer?: NodeJS.Timeout
  // Text, der gerade gestreamt wird
  private streaming?: Extract<AgentItem, { kind: 'assistant' }>
  private tools = new Map<string, Extract<AgentItem, { kind: 'tool' }>>()
  private permissions = new Map<string, { item: Extract<AgentItem, { kind: 'permission' }>; resolve: (r: PermissionResult) => void }>()
  private reportedServers = false
  private mode: AgentPermissionMode
  private child?: ChildProcess
  private exited!: () => void
  // Erfüllt, sobald der Prozess von Claude Code beendet ist und nichts mehr schreibt. Das SDK meldet das Ende
  // der Nachrichten schon vorher, nach einem Abbruch läuft der Prozess noch kurz weiter.
  readonly finished = new Promise<void>((resolve) => (this.exited = resolve))

  private readonly o: SessionOptions

  constructor(o: SessionOptions) {
    this.o = o
    this.mode = o.permissionMode
  }

  get running(): boolean {
    return this.busy
  }

  // Eine Freigabe wartet auf den Nutzer
  get awaitingUser(): boolean {
    return this.permissions.size > 0
  }

  get alive(): boolean {
    return !this.closed
  }

  start(): void {
    try {
      this.begin()
    } catch (e) {
      // Scheitert schon der Start, gibt es keinen Prozess und keine Schleife, die das Ende meldet
      this.closed = true
      if (!this.child) this.exited()
      throw e
    }
  }

  private begin(): void {
    const input = this.input()
    this.q = (this.o.query ?? plainQuery)({
      prompt: input,
      options: {
        pathToClaudeCodeExecutable: this.o.cliPath,
        cwd: this.o.cwd,
        env: this.o.env as Record<string, string>,
        abortController: this.abort,
        ...(this.o.resume ? { resume: this.o.resume } : { sessionId: this.o.sessionId }),
        model: this.o.model || undefined,
        includePartialMessages: true,
        // Einstellungen, MCP-Server, Skills und CLAUDE.md des Nutzers wie in Claude Code
        settingSources: ['user', 'project', 'local'],
        systemPrompt: { type: 'preset', preset: 'claude_code', append: this.o.systemPrompt },
        mcpServers: { [AGENT_SERVER]: { type: 'sdk', name: AGENT_SERVER, instance: this.o.server as never } },
        permissionMode: sdkPermissionMode(this.mode),
        // Erlaubt den Wechsel nach bypass während der Sitzung. Welcher Modus gilt, bestimmt permissionMode.
        allowDangerouslySkipPermissions: true,
        allowedTools: this.o.allowedTools,
        canUseTool: this.canUseTool,
        // Rückfragen stellt der Agent als Text, Planungsmodus gibt es hier nicht
        disallowedTools: ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'],
        // Selbst gestartet, um das echte Ende des Prozesses zu sehen (finished)
        spawnClaudeCodeProcess: (o) => {
          const child = spawn(o.command, o.args, { cwd: o.cwd, env: o.env, signal: o.signal, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
          child.stderr.on('data', (d: Buffer) => {
            const line = d.toString().trim()
            if (line) this.o.log('warn', `[agent] ${line.slice(0, 500)}`)
          })
          this.child = child
          child.on('exit', () => this.exited())
          // Startet er gar nicht, kommt kein exit
          child.on('error', () => {
            if (child.exitCode === null && child.pid === undefined) this.exited()
          })
          return child
        }
      }
    }, 'chat')
    void this.loop()
  }

  // Frage an den Agenten. prompt: Text mit Kontext, wie er an das Modell geht. images: Bilder, die das Modell
  // direkt sieht, vor dem Text.
  send(prompt: string, images: SessionImage[] = []): void {
    if (this.closed) throw new Error('Sitzung ist beendet')
    clearTimeout(this.idleTimer)
    this.busy = true
    const content = images.length
      ? [...images.map((i) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: i.mediaType, data: i.data } })), { type: 'text' as const, text: prompt }]
      : prompt
    this.push({ type: 'user', message: { role: 'user', content } as SDKUserMessage['message'], parent_tool_use_id: null })
  }

  // Laufende Antwort abbrechen, die Sitzung bleibt
  async interrupt(): Promise<void> {
    for (const [id, p] of this.permissions) {
      // Erst entfernen, dann zeigen: Die Chatliste fragt beim Zeigen, ob noch etwas wartet
      this.permissions.delete(id)
      p.item.state = 'denied'
      this.o.onItem({ ...p.item })
      p.resolve({ behavior: 'deny', message: 'Vom Nutzer abgebrochen', interrupt: true })
    }
    try {
      await this.q?.interrupt()
    } catch (e) {
      this.o.log('warn', `[agent] Abbrechen fehlgeschlagen: ${(e as Error).message}`)
    }
  }

  // Modus wechseln, auch mitten in einer Antwort. Klappt das nicht, endet die Sitzung, damit nichts im
  // alten Modus weiterläuft. false: Die nächste Frage braucht eine neue Sitzung.
  private modeChange: Promise<boolean> = Promise.resolve(true)
  setMode(mode: AgentPermissionMode): Promise<boolean> {
    if (this.closed) return Promise.resolve(false)
    // Läuft der Wechsel noch, wartet auch eine zweite Frage auf ihn
    if (mode === this.mode) return this.settled()
    this.mode = mode
    this.modeChange = (async () => {
      try {
        const want = sdkPermissionMode(mode)
        const r = await this.q?.setPermissionMode(want)
        // Claude Code nennt den Modus, der wirklich gilt. Fehlt er oder ist er lockerer als verlangt,
        // zählt der Wechsel als gescheitert.
        if (!r?.mode || looser(r.mode, want)) throw new Error(`Claude Code blieb bei ${r?.mode ?? 'unbekannt'}`)
        return true
      } catch (e) {
        this.o.log('warn', `[agent] Modus nicht gewechselt: ${(e as Error).message}`)
        // Sofort beenden, nicht erst nach der Frist von close(): Nichts soll im alten Modus weiterlaufen
        this.close()
        this.stop()
        return false
      }
    })()
    return this.settled()
  }

  // Erst fertig, wenn kein neuerer Wechsel mehr aussteht
  private async settled(): Promise<boolean> {
    for (;;) {
      const p = this.modeChange
      if (!(await p)) return false
      if (p === this.modeChange) return true
    }
  }

  answer(itemId: string, answer: AgentPermissionAnswer): void {
    const p = this.permissions.get(itemId)
    if (!p) return
    this.permissions.delete(itemId)
    p.item.state = answer === 'deny' ? 'denied' : 'allowed'
    this.o.onItem({ ...p.item })
    p.resolve(answer === 'deny' ? { behavior: 'deny', message: 'Der Nutzer hat das nicht erlaubt.' } : { behavior: 'allow' })
  }

  // now: nicht erst die laufende Antwort zu Ende bringen (der Chat wird gelöscht)
  close(now = false): void {
    if (this.closed) return
    this.push(null)
    if (now) this.stop()
    else setTimeout(() => this.stop(), 5000).unref?.()
  }

  // Abbrechen. Ist der Prozess danach nicht beendet, hart, damit finished sicher eintritt.
  private stop(): void {
    this.abort.abort()
    setTimeout(() => {
      if (this.child && this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGKILL')
    }, 5000).unref?.()
  }

  private push(m: SDKUserMessage | null): void {
    if (this.waiting) {
      const w = this.waiting
      this.waiting = null
      w(m)
    } else this.queue.push(m)
  }

  private async *input(): AsyncGenerator<SDKUserMessage> {
    for (;;) {
      const next = this.queue.length ? this.queue.shift()! : await new Promise<SDKUserMessage | null>((r) => (this.waiting = r))
      if (!next) return
      yield next
    }
  }

  // Im Modus auto kommt Claude Code nur hierher, wenn der Klassifikator unsicher ist, in bypass nie.
  // In ask laufen lesende Werkzeuge ohne Rückfrage, alles andere fragt.
  private canUseTool: CanUseTool = (tool, input, { signal }) => {
    if (this.mode === 'ask' && !toolNeedsPermission(tool)) return Promise.resolve({ behavior: 'allow', updatedInput: input })
    const { label, detail } = toolLabel(tool, input)
    const item: Extract<AgentItem, { kind: 'permission' }> = { kind: 'permission', id: `p-${randomUUID()}`, tool, label, detail: permissionDetail(input) ?? detail, state: 'pending' }
    return new Promise<PermissionResult>((resolve) => {
      // Erst merken, dann zeigen: Eine Antwort kann sofort kommen
      this.permissions.set(item.id, { item, resolve: (r) => resolve(r.behavior === 'allow' ? { ...r, updatedInput: input } : r) })
      this.o.onItem({ ...item })
      signal.addEventListener('abort', () => {
        if (!this.permissions.has(item.id)) return
        this.permissions.delete(item.id)
        item.state = 'denied'
        this.o.onItem({ ...item })
        resolve({ behavior: 'deny', message: 'Abgebrochen' })
      })
    })
  }

  private async loop(): Promise<void> {
    let error: string | undefined
    try {
      for await (const m of this.q!) this.handle(m)
    } catch (e) {
      if (!this.abort.signal.aborted) error = (e as Error).message
    }
    this.closed = true
    clearTimeout(this.idleTimer)
    this.finishTurn()
    for (const p of this.permissions.values()) p.resolve({ behavior: 'deny', message: 'Sitzung beendet' })
    this.permissions.clear()
    // Nie gestartet: Es gibt keinen Prozess, auf dessen Ende jemand warten müsste
    if (!this.child) this.exited()
    this.o.onClose(error)
  }

  private finishTurn(): void {
    if (this.streaming) {
      this.streaming.streaming = false
      this.o.onItem({ ...this.streaming })
      this.streaming = undefined
    }
    for (const tool of this.tools.values()) {
      if (tool.state !== 'running') continue
      tool.state = 'error'
      this.o.onItem({ ...tool })
    }
    this.tools.clear()
    const was = this.busy
    this.busy = false
    if (was) this.o.onIdle()
    clearTimeout(this.idleTimer)
    if (!this.closed) this.idleTimer = setTimeout(() => this.close(), IDLE_CLOSE_MS)
  }

  private notice(text: string, tone: 'info' | 'error' = 'error'): void {
    this.o.onItem({ kind: 'notice', id: `n-${randomUUID()}`, text, tone })
  }

  private handle(m: SDKMessage): void {
    switch (m.type) {
      case 'system':
        if (m.subtype === 'init') {
          this.o.onSessionId(m.session_id)
          // Ohne Auto-Modus (etwa bei manchen Abos) startet Claude Code mit Rückfragen
          if (this.mode === 'auto' && m.permissionMode !== 'auto' && !this.reportedServers)
            this.notice(t('Claude Code bietet den automatischen Modus hier nicht an. Der Agent fragt deshalb vor Änderungen.'), 'info')
          if (!this.reportedServers) {
            this.reportedServers = true
            const failed = m.mcp_servers.filter((s) => s.status === 'failed' && s.name !== AGENT_SERVER).map((s) => s.name)
            if (failed.length) this.notice(t('Nicht verbunden: {list}. Die Werkzeuge dieser MCP-Server fehlen.', { list: failed.join(', ') }), 'info')
          }
        }
        return
      case 'stream_event': {
        if (m.parent_tool_use_id) return
        const ev = m.event as { type: string; content_block?: { type: string }; delta?: { type: string; text?: string } }
        if (ev.type === 'content_block_start' && ev.content_block?.type === 'text') {
          this.streaming = { kind: 'assistant', id: `a-${randomUUID()}`, text: '', streaming: true }
        } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && this.streaming) {
          this.streaming.text += ev.delta.text ?? ''
          this.o.onItem({ ...this.streaming })
        }
        return
      }
      case 'assistant': {
        if (m.parent_tool_use_id) return
        if (m.error) this.notice(assistantError(m.error))
        for (const b of m.message.content as Block[]) {
          if (b.type === 'text' && b.text) {
            const item = this.streaming ?? { kind: 'assistant' as const, id: `a-${randomUUID()}`, text: '' }
            item.text = b.text
            item.streaming = false
            this.streaming = undefined
            this.o.onItem({ ...item })
          } else if (b.type === 'tool_use' && b.id && b.name) {
            const { label, detail } = toolLabel(b.name, (b.input ?? {}) as Record<string, unknown>)
            const item: Extract<AgentItem, { kind: 'tool' }> = { kind: 'tool', id: `t-${b.id}`, tool: b.name, label, detail, state: 'running' }
            this.tools.set(b.id, item)
            this.o.onItem({ ...item })
          }
        }
        return
      }
      case 'user': {
        if (m.parent_tool_use_id) return
        const content = m.message.content
        if (!Array.isArray(content)) return
        for (const b of content as Block[]) {
          if (b.type !== 'tool_result' || !b.tool_use_id) continue
          const item = this.tools.get(b.tool_use_id)
          if (!item) continue
          item.state = b.is_error ? 'error' : 'done'
          this.tools.delete(b.tool_use_id)
          this.o.onItem({ ...item })
        }
        return
      }
      case 'result': {
        if (m.subtype !== 'success') {
          const errors = (m as { errors?: string[] }).errors ?? []
          if (errors.length) this.notice(errors.join('\n').slice(0, 1000))
        } else if (m.is_error && m.result) this.notice(m.result.slice(0, 1000))
        this.finishTurn()
        return
      }
      default:
        return
    }
  }
}

function assistantError(code: string): string {
  switch (code) {
    case 'authentication_failed':
      return t('Claude Code ist nicht angemeldet. Melde dich in den Einstellungen unter „Agent“ an.')
    case 'billing_error':
      return t('Claude meldet ein Problem mit dem Abo oder der Abrechnung.')
    case 'rate_limit':
      return t('Das Nutzungslimit von Claude ist gerade erreicht. Versuche es später noch einmal.')
    default:
      return t('Claude hat mit einem Fehler geantwortet ({code}).', { code })
  }
}

// Was bei der Rückfrage zu sehen ist: der Befehl, die Datei oder die Felder, um die es geht
function permissionDetail(input: Record<string, unknown>): string | undefined {
  if (typeof input.command === 'string') return input.command.slice(0, 600)
  if (typeof input.file_path === 'string') return input.file_path
  const entries = Object.entries(input).filter(([, v]) => v != null && v !== '')
  if (!entries.length) return undefined
  const text = entries
    .slice(0, 8)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join('\n')
  return text.slice(0, 600)
}
