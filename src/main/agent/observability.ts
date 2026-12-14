// AI Observability des Agenten über PostHog (@posthog/ai): je Modellaufruf ein $ai_generation, je Werkzeug
// ein $ai_span, je Antwort ein $ai_trace. Immer im Privacy-Modus: Modell, Tokens, Kosten, Dauer, Werkzeugname
// und Fehlerart, nie Fragen, Antworten, Werkzeugeingaben oder Ergebnisse. Was gesendet wird, steht in
// docs/analytics.md. Electron-frei, das Ziel (AiSink) gibt index.ts herein.
import { query, type Options, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { instrument } from '@posthog/ai/claude-agent-sdk'
import type { EventMessage, PostHog } from 'posthog-node'
import { AGENT_SERVER } from '@shared/agent'

export type AgentFeature = 'chat' | 'title'

export interface AgentQueryParams {
  prompt: string | AsyncIterable<SDKUserMessage>
  options: Options
}

// query() des Agent SDK, ob mit oder ohne Messung
export type AgentQuery = (p: AgentQueryParams, feature: AgentFeature) => Query

export const plainQuery: AgentQuery = (p) => query(p)

export interface AiSink {
  distinctId: string
  // Eigenschaften der Installation (Version, System …), wie bei den übrigen Nutzungsdaten
  properties(): Record<string, unknown>
  // Sendet nur, solange die Nutzungsdaten an sind
  capture(m: EventMessage): void
}

// Inhalte, die nie rausgehen. Der Privacy-Modus setzt sie schon auf null, das hier gilt auch, falls eine
// spätere Version des Wrappers sie anders füllt.
const CONTENT_KEYS = ['$ai_input', '$ai_output_choices', '$ai_input_state', '$ai_output_state', '$ai_tools']

// Werkzeuge von Claude Code (Read, Bash …) und von Plenum behalten ihren Namen. Andere MCP-Server richtet der
// Nutzer selbst ein, ihr Name kann eine Firma oder Person nennen: nur „mcp“.
export function aiToolName(name: string): string {
  if (name.startsWith(`mcp__${AGENT_SERVER}__`)) return name
  if (name.startsWith('mcp__')) return 'mcp'
  return /^[A-Za-z][\w-]{0,60}$/.test(name) ? name : 'other'
}

export function aiEventProperties(props: Record<string, unknown>): Record<string, unknown> {
  const out = { ...props }
  for (const k of CONTENT_KEYS) delete out[k]
  if (out.$ai_span_type === 'tool' && typeof out.$ai_span_name === 'string') out.$ai_span_name = aiToolName(out.$ai_span_name)
  return out
}

// Steht für den PostHog-Client, den der Wrapper erwartet. Er ruft nur capture/captureAi (bzw. *Immediate) auf
// und erkennt posthog-node 6 an registerOptions.
function sinkClient(sink: AiSink): PostHog {
  const send = (m: EventMessage): undefined => {
    sink.capture({ ...m, distinctId: sink.distinctId, properties: { ...sink.properties(), ...aiEventProperties(m.properties ?? {}) } })
    return undefined
  }
  const client = {
    options: {},
    registerOptions: () => undefined,
    capture: send,
    captureAi: send,
    captureImmediate: async (m: EventMessage) => send(m),
    captureAiImmediate: async (m: EventMessage) => send(m)
  }
  return client as unknown as PostHog
}

// sink: null, wenn gerade nichts gesendet werden darf. Dann läuft query() des SDK unverändert.
export function observedQuery(sink: () => AiSink | null, onError: (e: unknown) => void): AgentQuery {
  return (p, feature) => {
    const s = sink()
    if (!s) return query(p)
    return instrument({
      client: sinkClient(s),
      distinctId: s.distinctId,
      privacyMode: true,
      properties: { $ai_trace_name: `agent_${feature}`, agent_feature: feature },
      onError
    }).query(p)
  }
}
