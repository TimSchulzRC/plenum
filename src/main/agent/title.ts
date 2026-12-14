// Titel für einen Agent-Chat aus seiner ersten Frage oder auf Wunsch aus dem ganzen Verlauf, wie in T3 Code
// über ein kleines Modell.
// Eine eigene, kurze Anfrage an Claude Code: ohne Werkzeuge, MCP-Server und Einstellungen des Nutzers,
// ohne gespeicherte Sitzung.
import { cleanTitle, TITLE_INSTRUCTIONS } from '@shared/agent'
import { plainQuery, type AgentQuery } from './observability'

export interface TitleOptions {
  cliPath: string
  cwd: string
  env: NodeJS.ProcessEnv
  model: string
  // titlePrompt(...) oder retitlePrompt(...)
  prompt: string
  // Standard TITLE_INSTRUCTIONS, zum Neubenennen RETITLE_INSTRUCTIONS
  instructions?: string
  // Zum Abbrechen von außen, sonst bricht nach timeoutMs ab
  abort?: AbortController
  timeoutMs?: number
  // query() des SDK, mit Messung für PostHog (observability.ts). Standard: ohne
  query?: AgentQuery
}

export async function generateTitle(o: TitleOptions): Promise<string | undefined> {
  const abort = o.abort ?? new AbortController()
  const timer = setTimeout(() => abort.abort(), o.timeoutMs ?? 60_000)
  try {
    const q = (o.query ?? plainQuery)({
      prompt: o.prompt,
      options: {
        pathToClaudeCodeExecutable: o.cliPath,
        cwd: o.cwd,
        env: o.env as Record<string, string>,
        abortController: abort,
        model: o.model,
        systemPrompt: o.instructions ?? TITLE_INSTRUCTIONS,
        tools: [],
        settingSources: [],
        mcpServers: {},
        strictMcpConfig: true,
        persistSession: false,
        maxTurns: 1,
        thinking: { type: 'disabled' }
      }
    }, 'title')
    for await (const m of q) {
      if (m.type !== 'result') continue
      if (m.subtype === 'success' && !m.is_error) return cleanTitle(m.result)
      throw new Error(m.subtype === 'success' ? m.result.slice(0, 300) : ((m as { errors?: string[] }).errors ?? [m.subtype]).join(' ').slice(0, 300))
    }
    return undefined
  } finally {
    clearTimeout(timer)
  }
}
