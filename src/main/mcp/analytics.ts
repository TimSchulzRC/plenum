// Ereignisse für PostHog MCP Analytics ($mcp_tool_call, $mcp_initialize), in der Form, die
// posthog.com/docs/mcp-analytics/installation/other-languages beschreibt. Ohne Electron-Abhängigkeiten,
// damit `pnpm test` die Zuordnung prüfen kann.
//
// Nie dabei: Argumente, Ergebnisse, Fehlermeldungen und die Absicht des Agenten (`context`). Die können
// Namen, Betreffzeilen oder Suchbegriffe tragen, siehe docs/analytics.md. Einzige Ausnahme ist send_feedback:
// Der Agent schreibt die Rückmeldung selbst für die Entwickler, ihr Text geht durch PostHogs PII-Filter.
import { createHash, randomUUID } from 'node:crypto'
import { sanitizeFreeText, shouldRedactKey } from '@posthog/core'
import type { AnalyticsProps } from '@shared/analytics'
import { FEEDBACK_TOOL, type FeedbackInfo, type McpClient, type ToolCallInfo } from './protocol'

export interface McpServerInfo {
  name: string
  version: string
}

export interface McpEvent {
  event: '$mcp_tool_call' | '$mcp_initialize' | '$mcp_feedback'
  props: AnalyticsProps
  sessionId: string
  timestamp?: number
  // Längste Texte in props, wenn mehr als die üblichen 300 Zeichen
  maxText?: number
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

const FEEDBACK_TYPES = ['missing_capability', 'issue', 'praise', 'other']
const SENTIMENTS = ['positive', 'neutral', 'negative', 'mixed']

// Zugangsdaten, die PostHogs PII-Filter nicht kennt: Werte unter Schlüsseln wie password, token oder
// authorization (JSON, key=value, key: value, auch mit Bearer/Basic davor) und lange Wörter aus Buchstaben
// und Ziffern wie Schlüssel oder IDs. Ein Wert beginnt nie mit { oder [, sonst verschluckte ein harmloser
// Schlüssel ein ganzes JSON-Objekt. Ein Wert in Anführungszeichen ohne Ende reicht bis zum Textende, auch nach einem einzelnen Backslash.
// Werkzeugnamen wie list_drive_folder haben keine Ziffern und bleiben.
// Schlüssel und Trenner werden verbraucht, der Wert nur vorausgelesen: So geht die Suche auch innerhalb des
// Werts eines harmlosen Schlüssels weiter (response=Error{password=…}).
const KEY_VALUE = /(?<![\w-])("?)([\w-]{1,64})\1\s*[:=]\s*(?=((?:(?:Bearer|Basic|Token|Digest)\s+)?(?:"(?:[^"\\]|\\.)*\\?(?:"|$)|'(?:[^'\\]|\\.)*\\?(?:'|$)|(?![{[])[^\s,;"']+)))/gi
function redactPairs(text: string): string {
  let out = ''
  let pos = 0
  for (const m of text.matchAll(KEY_VALUE)) {
    const end = m.index + m[0].length
    // Liegt im schon ersetzten Wert eines vorigen Schlüssels
    if (m.index < pos || !shouldRedactKey(m[2])) continue
    out += `${text.slice(pos, end)}"[redacted]"`
    pos = end + m[3].length
  }
  return out + text.slice(pos)
}

function redactKeys(text: string): string {
  return redactPairs(text)
    .replace(/[\w+/=.-]{20,}/g, (w) => (/\d/.test(w) && /[a-z]/i.test(w) ? '[redacted]' : w))
}

// Telefonnummern ohne Landesvorwahl (0176 12345678, 030/1234567, (030) 1234567, 030.1234567), die PostHogs
// Filter nur mit Landesvorwahl erkennt
const DOMESTIC_PHONE = /(?<![\w.+])(?:\(0\d{2,5}\)|0\d{2,5})(?:[ ./-]?\d){5,}/g

// Kürzt an einem Leerzeichen, damit kein Token, keine ID und kein Pfad halbiert wird und die Filter danach
// noch greifen. Ein Wort ohne Leerzeichen bis zur Grenze fällt ganz weg, ebenso ein Text in
// Anführungszeichen, dessen Ende abgeschnitten wäre ("/Pfad/mit Leerzeichen", Passwörter, '/Pfad' aus Node).
function clip(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false }
  const head = text.slice(0, max + 1)
  const at = head.search(/\s\S*$/)
  let out = at > 0 ? head.slice(0, at) : ''
  if ((out.match(/"/g)?.length ?? 0) % 2 === 1) out = out.slice(0, out.lastIndexOf('"'))
  // Pfade in einfachen Anführungszeichen wie in Node-Fehlern (ENOENT … open '/Users/…'), ohne Ende
  const path = out.search(/'(?:[/~]|[A-Za-z]:\\)[^']*$/)
  if (path >= 0) out = out.slice(0, path)
  return { text: out, cut: true }
}

// Wie im SDK @posthog/mcp: Zugangsdaten, Mailadressen, Telefon- und Kartennummern, IP-Adressen und
// URL-Parameter raus, dann auf 2048 Zeichen (Werkzeugname 256) gekürzt. Plenums scrubText (Teams-IDs, GUIDs,
// Pfade) läuft beim Senden über jede Eigenschaft (sanitizeProps); weil nur an Leerzeichen gekürzt wird,
// sieht es dort ganze Treffer.
function freeText(v: unknown, max = 2048): string | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined
  // Längere Eingaben vorher kappen: Die Filter laufen synchron im Hauptprozess über den ganzen Text
  const input = clip(v, 2 * max).text
  const clean = sanitizeFreeText(input, { maxStringLength: Number.MAX_SAFE_INTEGER, truncationSuffix: '...', redactSecrets: redactKeys }).replace(DOMESTIC_PHONE, '[redacted]')
  const out = clip(clean, max)
  return out.cut ? `${out.text}...` : out.text
}

// $mcp_feedback für den Reiter „Missing capabilities“ (feedback_type missing_capability) in PostHog MCP Analytics.
// Eigenschaften wie captureFeedback im SDK; die rohen Argumente gehen nie mit.
export function feedbackEvent(server: McpServerInfo, report: FeedbackInfo): McpEvent {
  const a = report.args
  const type = FEEDBACK_TYPES.includes(a.feedback_type as string) ? (a.feedback_type as string) : 'other'
  const summary = freeText(a.summary)
  const details = freeText(a.details)
  const intent = [summary, details].filter(Boolean).join('\n\n')
  return {
    event: '$mcp_feedback',
    props: {
      ...clientProps(server, report.client),
      $mcp_resource_name: FEEDBACK_TOOL,
      $mcp_feedback_type: type,
      $mcp_feedback_summary: summary,
      $mcp_feedback_details: details,
      $mcp_feedback_friction_points: freeText(a.friction_points),
      $mcp_feedback_suggested_improvement: freeText(a.suggested_improvement),
      $mcp_feedback_tool: freeText(a.tool_name, 256),
      $mcp_feedback_sentiment: SENTIMENTS.includes(a.sentiment as string) ? (a.sentiment as string) : undefined,
      $mcp_feedback_task_completed: typeof a.task_completed === 'boolean' ? a.task_completed : undefined,
      $mcp_intent: intent || undefined,
      $mcp_intent_source: intent ? 'context_parameter' : undefined
    },
    sessionId: mcpSessionId(report.client.sessionId),
    timestamp: report.startedAt,
    // summary und details zusammen in $mcp_intent
    maxText: 2 * 2048 + 10
  }
}
