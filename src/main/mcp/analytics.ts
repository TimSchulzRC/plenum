// Ereignisse für PostHog MCP Analytics ($mcp_tool_call, $mcp_initialize), in der Form, die
// posthog.com/docs/mcp-analytics/installation/other-languages beschreibt. Ohne Electron-Abhängigkeiten,
// damit `pnpm test` die Zuordnung prüfen kann.
//
// Nie dabei: Argumente, Ergebnisse, Fehlermeldungen und die Absicht des Agenten (`context`). Die können
// Namen, Betreffzeilen oder Suchbegriffe tragen, siehe docs/analytics.md.
import { createHash, randomUUID } from 'node:crypto'
import type { AnalyticsProps } from '@shared/analytics'
import type { McpClient, ToolCallInfo } from './protocol'

export interface McpServerInfo {
  name: string
  version: string
}

export interface McpEvent {
  event: '$mcp_tool_call' | '$mcp_initialize'
  props: AnalyticsProps
  sessionId: string
  timestamp?: number
}

// ses_ und die ersten 32 Hex-Zeichen des SHA-256 der Mcp-Session-Id. Ohne Session-ID ist jeder Aufruf
// eine eigene Sitzung.
export function mcpSessionId(sessionId: string | undefined): string {
  if (!sessionId) return `ses_${randomUUID().replace(/-/g, '')}`
  return `ses_${createHash('sha256').update(sessionId).digest('hex').slice(0, 32)}`
}

function clientProps(server: McpServerInfo, c: McpClient): AnalyticsProps {
  return {
    $mcp_source: 'posthog_mcp_analytics',
    $mcp_server_name: server.name,
    $mcp_server_version: server.version,
    $mcp_client_name: c.name,
    $mcp_client_version: c.version,
    $mcp_protocol_version: c.protocolVersion,
    $mcp_client_user_agent: c.userAgent,
    $mcp_vendor_client: c.vendorClient,
    ...(c.remote ? { mcp_remote: true } : {})
  }
}

export function initializeEvent(server: McpServerInfo, client: McpClient): McpEvent {
  return { event: '$mcp_initialize', props: clientProps(server, client), sessionId: mcpSessionId(client.sessionId) }
}

export function toolCallEvent(server: McpServerInfo, call: ToolCallInfo): McpEvent {
  return {
    event: '$mcp_tool_call',
    props: {
      ...clientProps(server, call.client),
      $mcp_tool_name: call.tool,
      $mcp_resource_name: call.tool,
      $mcp_is_error: call.isError,
      $mcp_duration_ms: call.durationMs,
      $mcp_error_type: call.isError ? (call.errorType ?? 'Error') : undefined,
      $mcp_error_status: call.isError ? call.errorStatus : undefined
    },
    sessionId: mcpSessionId(call.client.sessionId),
    timestamp: call.startedAt
  }
}
