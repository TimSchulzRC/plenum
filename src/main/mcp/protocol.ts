// JSON-RPC-Teil des MCP-Servers (Streamable HTTP ohne SSE). Ohne Electron-Abhängigkeiten,
// damit `pnpm test` ihn direkt prüfen kann.

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

export type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

export interface ToolResult {
  content: ToolContent[]
  isError?: boolean
}

export interface ToolDef {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  // Ändert etwas (die Abwesenheit). Alle anderen Werkzeuge lesen nur, bis auf creates.
  writes?: boolean
  // Legt etwas Neues an, ohne Bestehendes zu ändern (Mail-Entwurf)
  creates?: boolean
  run(args: Record<string, unknown>): Promise<ToolResult | unknown>
}

// Fehler mit einer Meldung, die so an den Agenten geht (z. B. „Konto nicht gefunden“), ohne Log-Eintrag.
// Erkennung über das Feld statt instanceof, damit tools.ts diese Datei nur als Typ importiert.
export function isExpectedError(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { expected?: unknown }).expected === true
}

// Wer anfragt, aus den HTTP-Kopfzeilen. Nur für die Nutzungsdaten.
export interface RequestInfo {
  // Mcp-Session-Id: vergibt der Server beim initialize, der Client schickt sie danach mit
  sessionId?: string
  userAgent?: string
  // X-Anthropic-Client, unterscheidet etwa Claude Code von Claude.ai
  vendorClient?: string
  // MCP-Protocol-Version
  protocolVersion?: string
  // Aufruf über den Plenum-Server (MCP von überall). Setzt nur RemoteMcp, nie eine Kopfzeile des Clients.
  remote?: boolean
}

export interface McpClient extends RequestInfo {
  name?: string
  version?: string
}

export interface ToolCallInfo {
  tool: string
  client: McpClient
  startedAt: number
  durationMs: number
  isError: boolean
  // Kleine feste Menge (api_4xx, validation …) oder der Name der Fehlerklasse, nie die Meldung
  errorType?: string
  errorStatus?: number
}

// Beobachtet Handshakes und Werkzeugaufrufe (PostHog MCP Analytics). Fehler darin ändern nie die Antwort.
export interface McpObserver {
  initialize?(client: McpClient): void
  toolCall?(call: ToolCallInfo): void
}

// Clients, die sich mit einer Session-ID gemeldet haben. Begrenzt, ältere fallen raus.
const MAX_SESSIONS = 200

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined
}

function errorType(e: unknown): { errorType: string; errorStatus?: number } {
  const status = (e as { status?: unknown })?.status
  if (typeof status === 'number' && status >= 400 && status < 600) return { errorType: status < 500 ? 'api_4xx' : 'api_5xx', errorStatus: status }
  if (isExpectedError(e)) return { errorType: 'validation' }
  const name = e instanceof Error ? e.name : typeof e
  return { errorType: /^[\w$.-]{1,60}$/.test(name) ? name : 'Error' }
}

interface RpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

type RpcResponse = { jsonrpc: '2.0'; id: string | number | null } & ({ result: unknown } | { error: { code: number; message: string } })

export interface ServerMeta {
  name: string
  title: string
  version: string
  instructions: string
}

function isToolResult(v: unknown): v is ToolResult {
  return !!v && typeof v === 'object' && Array.isArray((v as ToolResult).content)
}

export class McpProtocol {
  private readonly meta: ServerMeta
  private readonly tools: ToolDef[]
  private readonly onError: (tool: string, err: Error) => void
  private readonly observer?: McpObserver
  private readonly sessions = new Map<string, Pick<McpClient, 'name' | 'version' | 'protocolVersion'>>()

  constructor(meta: ServerMeta, tools: ToolDef[], onError: (tool: string, err: Error) => void = () => undefined, observer?: McpObserver) {
    this.meta = meta
    this.tools = tools
    this.onError = onError
    this.observer = observer
  }

  // Verarbeitet den Inhalt eines POST. null heißt: nur Benachrichtigungen, Antwort 202 ohne Inhalt.
  async handle(body: unknown, req: RequestInfo = {}): Promise<RpcResponse | RpcResponse[] | null> {
    if (Array.isArray(body)) {
      if (body.length === 0) return this.error(null, -32600, 'Leere Anfrage')
      const out = (await Promise.all(body.map((b) => this.one(b, req)))).filter((r): r is RpcResponse => r !== null)
      return out.length ? out : null
    }
    return this.one(body, req)
  }

  private observe(fn: (o: McpObserver) => void): void {
    if (!this.observer) return
    try {
      fn(this.observer)
    } catch {
      /* Nutzungsdaten dürfen die Antwort nie ändern */
    }
  }

  // Client der Anfrage: clientInfo aus _meta (neuere Revisionen), sonst aus dem initialize derselben Sitzung
  private client(req: RequestInfo, params: Record<string, unknown>): McpClient {
    const meta = params._meta && typeof params._meta === 'object' ? (params._meta as Record<string, unknown>) : {}
    const info = meta['io.modelcontextprotocol/clientInfo'] as { name?: unknown; version?: unknown } | undefined
    const known = req.sessionId ? this.sessions.get(req.sessionId) : undefined
    return {
      ...req,
      name: str(info?.name) ?? known?.name,
      version: str(info?.version) ?? known?.version,
      protocolVersion: str(meta['io.modelcontextprotocol/protocolVersion']) ?? req.protocolVersion ?? known?.protocolVersion
    }
  }

  private remember(sessionId: string, client: Pick<McpClient, 'name' | 'version' | 'protocolVersion'>): void {
    this.sessions.delete(sessionId)
    this.sessions.set(sessionId, client)
    if (this.sessions.size > MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value as string)
  }

  private error(id: RpcResponse['id'], code: number, message: string): RpcResponse {
    return { jsonrpc: '2.0', id, error: { code, message } }
  }

  private async one(raw: unknown, req: RequestInfo): Promise<RpcResponse | null> {
    if (!raw || typeof raw !== 'object') return this.error(null, -32600, 'Ungültige Anfrage')
    const msg = raw as RpcRequest
    // Antworten des Clients auf Anfragen des Servers gibt es hier nicht, sie werden ignoriert.
    if (!msg.method) return msg.id !== undefined && ('result' in msg || 'error' in msg) ? null : this.error(msg.id ?? null, -32600, 'Methode fehlt')
    // Benachrichtigungen (ohne id) bekommen keine Antwort
    if (msg.id === undefined) return null
    const id = msg.id
    try {
      return { jsonrpc: '2.0', id, result: await this.dispatch(msg.method, msg.params ?? {}, req) }
    } catch (e) {
      if (e instanceof RpcError) return this.error(id, e.code, e.message)
      return this.error(id, -32603, (e as Error).message || 'Interner Fehler')
    }
  }

  private async dispatch(method: string, params: Record<string, unknown>, req: RequestInfo): Promise<unknown> {
    switch (method) {
      case 'initialize': {
        const asked = String(params.protocolVersion ?? '')
        const protocolVersion = PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0]
        const info = params.clientInfo && typeof params.clientInfo === 'object' ? (params.clientInfo as Record<string, unknown>) : {}
        const client = { name: str(info.name), version: str(info.version), protocolVersion }
        if (req.sessionId) this.remember(req.sessionId, client)
        this.observe((o) => o.initialize?.({ ...req, ...client }))
        return {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: this.meta.name, title: this.meta.title, version: this.meta.version },
          instructions: this.meta.instructions
        }
      }
      case 'ping':
        return {}
      case 'tools/list':
        return {
          tools: this.tools.map((t) => ({
            name: t.name,
            title: t.title,
            description: t.description,
            inputSchema: t.inputSchema,
            // Fast alle Werkzeuge lesen nur. Das schreibende (Abwesenheit) ersetzt gespeicherte Antworttexte,
            // ein Entwurf kommt neu dazu.
            annotations: {
              title: t.title,
              readOnlyHint: !t.writes && !t.creates,
              destructiveHint: !!t.writes,
              idempotentHint: !t.writes && !t.creates,
              openWorldHint: true
            }
          }))
        }
      case 'tools/call': {
        const name = String(params.name ?? '')
        const tool = this.tools.find((t) => t.name === name)
        if (!tool) throw new RpcError(-32602, `Unbekanntes Werkzeug: ${name}`)
        const args = params.arguments && typeof params.arguments === 'object' ? (params.arguments as Record<string, unknown>) : {}
        const startedAt = Date.now()
        const t0 = performance.now()
        const durationMs = () => Math.round(performance.now() - t0)
        const done = (isError: boolean, err?: () => { errorType: string; errorStatus?: number }) => {
          const ms = durationMs()
          this.observe((o) => o.toolCall?.({ tool: name, client: this.client(req, params), startedAt, durationMs: ms, isError, ...(isError ? err?.() : undefined) }))
        }
        try {
          const out = await tool.run(args)
          const result = isToolResult(out) ? out : { content: [{ type: 'text', text: JSON.stringify(out) }] }
          done(!!(result as ToolResult).isError, () => ({ errorType: 'Error' }))
          return result
        } catch (e) {
          if (!isExpectedError(e)) this.onError(name, e as Error)
          done(true, () => errorType(e))
          return { content: [{ type: 'text', text: `Fehler: ${(e as Error).message}` }], isError: true }
        }
      }
      // Ressourcen und Prompts gibt es nicht, leere Listen halten neugierige Clients ruhig.
      case 'resources/list':
        return { resources: [] }
      case 'resources/templates/list':
        return { resourceTemplates: [] }
      case 'prompts/list':
        return { prompts: [] }
      default:
        throw new RpcError(-32601, `Unbekannte Methode: ${method}`)
    }
  }
}

class RpcError extends Error {
  readonly code: number

  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}
