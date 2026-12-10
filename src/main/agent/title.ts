// Titel für einen neuen Agent-Chat aus seiner ersten Frage, wie in T3 Code über ein kleines Modell.
// Eine eigene, kurze Anfrage an Claude Code: ohne Werkzeuge, MCP-Server und Einstellungen des Nutzers,
// ohne gespeicherte Sitzung.
import { query } from '@anthropic-ai/claude-agent-sdk'
import { cleanTitle, TITLE_INSTRUCTIONS } from '@shared/agent'

export interface TitleOptions {
  cliPath: string
  cwd: string
  env: NodeJS.ProcessEnv
  model: string
  // titlePrompt(...)
  prompt: string
  // Zum Abbrechen von außen, sonst bricht nach timeoutMs ab
  abort?: AbortController
  timeoutMs?: number
}

export async function generateTitle(o: TitleOptions): Promise<string | undefined> {
  const abort = o.abort ?? new AbortController()
  const timer = setTimeout(() => abort.abort(), o.timeoutMs ?? 60_000)
  try {
    const q = query({
      prompt: o.prompt,
      options: {
        pathToClaudeCodeExecutable: o.cliPath,
        cwd: o.cwd,
        env: o.env as Record<string, string>,
        abortController: abort,
        model: o.model,
        systemPrompt: TITLE_INSTRUCTIONS,
        tools: [],
        settingSources: [],
        mcpServers: {},
        strictMcpConfig: true,
        persistSession: false,
        maxTurns: 1,
        thinking: { type: 'disabled' }
      }
    })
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
