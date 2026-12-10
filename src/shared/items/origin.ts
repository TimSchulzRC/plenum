// Herkunft einer Änderung als kurzer Text, der lesbar in den Daten steht:
//   user              der Mensch in der App
//   agent:plenum      der Agent in Plenum (Claude Code über das Agent SDK)
//   agent:claude-code ein Agent über den MCP-Server, Name aus seiner Anmeldung (clientInfo.name)
//   system            Plenum selbst (Migration)
import { t } from '../i18n'

export const USER = 'user'
export const PLENUM_AGENT = 'agent:plenum'
export const SYSTEM = 'system'

// Agent über MCP. Der Name kommt vom Client und wird auf harmlose Zeichen gekürzt.
export function agentOrigin(client: string | undefined): string {
  const name = (client ?? '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
  return `agent:${name || 'mcp'}`
}

export const isAgentOrigin = (by: string | undefined) => !!by && by.startsWith('agent:')

const KNOWN: Record<string, string> = {
  'claude-code': 'Claude Code',
  claude: 'Claude',
  'claude-ai': 'Claude',
  codex: 'Codex',
  'codex-mcp-client': 'Codex',
  cursor: 'Cursor',
  'cursor-vscode': 'Cursor',
  mcp: 'MCP'
}

// Wer etwas geändert hat, zum Anzeigen: „Du“, „Agent in Plenum“, „Claude Code“
export function originLabel(by: string | undefined): string {
  if (!by || by === USER) return t('Du')
  if (by === PLENUM_AGENT) return t('Agent in Plenum')
  if (by === SYSTEM) return 'Plenum'
  if (by.startsWith('agent:')) {
    const name = by.slice(6)
    return KNOWN[name] ?? name
  }
  return by
}
