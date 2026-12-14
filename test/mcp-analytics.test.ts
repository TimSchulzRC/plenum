import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { McpProtocol, type McpClient, type ToolCallInfo, type ToolDef } from '../src/main/mcp/protocol.ts'
import { McpServer } from '../src/main/mcp/server.ts'
import { initializeEvent, mcpSessionId, toolCallEvent } from '../src/main/mcp/analytics.ts'

class Expected extends Error {
  readonly expected = true
}

class Api extends Error {
  readonly status: number
  constructor(status: number) {
    super(`graph ${status}`)
    this.status = status
  }
}

const META = { name: 'plenum', title: 'Plenum', version: '1.2.3', instructions: '' }

function tools(): ToolDef[] {
  const tool = (name: string, run: ToolDef['run']): ToolDef => ({ name, title: name, description: `${name} tut etwas`, inputSchema: { type: 'object' }, run })
  return [
    tool('ok', async () => ({ found: 'Geheimer Betreff' })),
    tool('soft', async () => ({ content: [{ type: 'text', text: 'nichts' }], isError: true })),
    tool('boom', async () => {
      throw new TypeError('x is undefined in /Users/tim/mail.eml')
    }),
    tool('expected', async () => {
      throw new Expected('Konto nicht gefunden')
    }),
    tool('api', async () => {
      throw new Api(503)
    }),
    tool('nasty', async () => {
      const e = new Error('kaputt')
      Object.defineProperty(e, 'status', {
        get() {
          throw new Error('getter')
        }
      })
      throw e
    })
  ]
}

function observed() {
  const inits: McpClient[] = []
  const calls: ToolCallInfo[] = []
  const protocol = new McpProtocol(META, tools(), () => undefined, {
    initialize: (c) => inits.push(c),
    toolCall: (c) => calls.push(c)
  })
  return { protocol, inits, calls }
}

const call = (name: string, extra: Record<string, unknown> = {}) => ({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: { q: 'Suchbegriff' }, ...extra } })
const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.0' } } }

test('MCP-Analytics: Handshake und Aufrufe einer Sitzung tragen den Client', async () => {
  const { protocol, inits, calls } = observed()
  await protocol.handle(init, { sessionId: 's1', userAgent: 'claude-code/2.1.0' })
  assert.deepEqual(inits, [{ sessionId: 's1', userAgent: 'claude-code/2.1.0', name: 'claude-code', version: '2.1.0', protocolVersion: '2025-06-18' }])

  const res = (await protocol.handle(call('ok'), { sessionId: 's1', userAgent: 'claude-code/2.1.0' })) as { result: { content: { text: string }[] } }
  assert.match(res.result.content[0].text, /Geheimer Betreff/)
  assert.equal(calls.length, 1)
  const c = calls[0]
  assert.equal(c.tool, 'ok')
  assert.equal(c.isError, false)
  assert.equal(c.errorType, undefined)
  assert.equal(c.client.name, 'claude-code')
  assert.equal(c.client.version, '2.1.0')
  assert.equal(c.client.protocolVersion, '2025-06-18')
  assert.ok(c.durationMs >= 0 && Number.isInteger(c.durationMs))
  assert.ok(Math.abs(c.startedAt - Date.now()) < 5000)

  // Andere Sitzung ohne Handshake (App neu gestartet): kein Client bekannt, _meta gilt aber
  await protocol.handle(call('ok', { _meta: { 'io.modelcontextprotocol/clientInfo': { name: 'codex', version: '0.9' } } }), { sessionId: 's2' })
  assert.equal(calls[1].client.name, 'codex')
  assert.equal(calls[1].client.sessionId, 's2')
})

test('MCP-Analytics: Fehlerart ohne Meldung, unbekannte Werkzeuge zählen nicht', async () => {
  const { protocol, calls } = observed()
  for (const name of ['soft', 'boom', 'expected', 'api', 'gibts_nicht']) await protocol.handle(call(name))
  assert.deepEqual(
    calls.map((c) => [c.tool, c.isError, c.errorType, c.errorStatus]),
    [
      ['soft', true, 'Error', undefined],
      ['boom', true, 'TypeError', undefined],
      ['expected', true, 'validation', undefined],
      ['api', true, 'api_5xx', 503]
    ]
  )
})

test('MCP-Analytics: ein Fehler beim Einordnen ändert die Antwort nicht', async () => {
  const { protocol } = observed()
  const r = (await protocol.handle(call('nasty'))) as { result: { isError?: boolean; content: { text: string }[] } }
  assert.equal(r.result.isError, true)
  assert.equal(r.result.content[0].text, 'Fehler: kaputt')
})

test('MCP-Analytics: ein Fehler im Beobachter ändert die Antwort nicht', async () => {
  const protocol = new McpProtocol(META, tools(), () => undefined, {
    initialize: () => {
      throw new Error('kaputt')
    },
    toolCall: () => {
      throw new Error('kaputt')
    }
  })
  const i = (await protocol.handle(init)) as { result: { protocolVersion: string } }
  assert.equal(i.result.protocolVersion, '2025-06-18')
  const r = (await protocol.handle(call('ok'))) as { result: { isError?: boolean; content: { text: string }[] } }
  assert.equal(r.result.isError, undefined)
  assert.match(r.result.content[0].text, /Geheimer Betreff/)
})

test('MCP-Analytics: Ereignisse in der Form von PostHog, ohne Argumente und Inhalte', () => {
  const server = { name: 'plenum', version: '1.2.3' }
  const client: McpClient = { sessionId: 's1', name: 'claude-code', version: '2.1.0', protocolVersion: '2025-06-18', userAgent: 'claude-code/2.1.0', vendorClient: 'cli' }
  const e = toolCallEvent(server, { tool: 'list_mail', client, startedAt: 1000, durationMs: 42, isError: false })
  assert.equal(e.event, '$mcp_tool_call')
  assert.equal(e.timestamp, 1000)
  assert.match(e.sessionId, /^ses_[0-9a-f]{32}$/)
  assert.equal(e.sessionId, mcpSessionId('s1'))
  assert.deepEqual(e.props, {
    $mcp_source: 'posthog_mcp_analytics',
    $mcp_server_name: 'plenum',
    $mcp_server_version: '1.2.3',
    $mcp_client_name: 'claude-code',
    $mcp_client_version: '2.1.0',
    $mcp_protocol_version: '2025-06-18',
    $mcp_client_user_agent: 'claude-code/2.1.0',
    $mcp_vendor_client: 'cli',
    $mcp_tool_name: 'list_mail',
    $mcp_resource_name: 'list_mail',
    $mcp_is_error: false,
    $mcp_duration_ms: 42,
    $mcp_error_type: undefined,
    $mcp_error_status: undefined
  })
  const failed = toolCallEvent(server, { tool: 'read_file', client: {}, startedAt: 1, durationMs: 1, isError: true, errorType: 'api_4xx', errorStatus: 403 })
  assert.equal(failed.props.$mcp_error_type, 'api_4xx')
  assert.equal(failed.props.$mcp_error_status, 403)
  // Ohne Session-ID eine eigene Sitzung je Aufruf
  assert.notEqual(failed.sessionId, mcpSessionId(undefined))

  const i = initializeEvent(server, client)
  assert.equal(i.event, '$mcp_initialize')
  assert.equal(i.sessionId, e.sessionId)
  assert.equal(i.props.$mcp_client_name, 'claude-code')
  assert.equal(i.props.$mcp_tool_name, undefined)
})

test('MCP-Analytics über HTTP: initialize vergibt eine Session-ID, Folgeaufrufe tragen sie', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-analytics-'))
  const { protocol, inits, calls } = observed()
  const srv = new McpServer({ file: join(dir, 'mcp.json'), defaultPort: 0, name: 'plenum', protocol })
  const url = (await srv.setEnabled(true)).url!
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': 'claude-code/2.1.0', ...headers }, body: JSON.stringify(body) })

  const r = await post(init)
  assert.equal(r.status, 200)
  const sid = r.headers.get('mcp-session-id')
  assert.match(sid ?? '', /^[0-9a-f-]{36}$/)
  assert.equal(inits[0].sessionId, sid)
  assert.equal(inits[0].userAgent, 'claude-code/2.1.0')

  // Ohne initialize keine neue Session-ID, auch nicht für ein initialize ohne id (Benachrichtigung)
  const ping = await post({ jsonrpc: '2.0', id: 3, method: 'ping' })
  assert.equal(ping.headers.get('mcp-session-id'), null)
  const note = await post({ jsonrpc: '2.0', method: 'initialize', params: {} })
  assert.equal(note.status, 202)
  assert.equal(note.headers.get('mcp-session-id'), null)

  const c = await post(call('ok'), { 'mcp-session-id': sid!, 'mcp-protocol-version': '2025-06-18', 'x-anthropic-client': 'cli' })
  assert.equal(c.status, 200)
  assert.equal(c.headers.get('mcp-session-id'), null)
  assert.equal(calls[0].client.sessionId, sid)
  assert.equal(calls[0].client.name, 'claude-code')
  assert.equal(calls[0].client.vendorClient, 'cli')
  assert.equal(calls[0].client.protocolVersion, '2025-06-18')

  // Eine alte Session-ID nach einem Neustart der App gilt weiter
  assert.equal((await post(call('ok'), { 'mcp-session-id': 'von-gestern' })).status, 200)
  assert.equal(calls[1].client.sessionId, 'von-gestern')
  await srv.setEnabled(false)
  rmSync(dir, { recursive: true, force: true })
})
