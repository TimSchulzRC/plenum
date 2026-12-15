import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FEEDBACK_TOOL, McpProtocol, type FeedbackInfo, type McpClient, type ToolCallInfo, type ToolDef } from '../src/main/mcp/protocol.ts'
import { McpServer } from '../src/main/mcp/server.ts'
import { feedbackEvent, initializeEvent, mcpSessionId, toolCallEvent } from '../src/main/mcp/analytics.ts'
import { sanitizeProps } from '../src/shared/analytics.ts'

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
  const feedback: FeedbackInfo[] = []
  const protocol = new McpProtocol(META, tools(), () => undefined, {
    initialize: (c) => inits.push(c),
    toolCall: (c) => calls.push(c),
    feedback: (f) => (feedback.push(f), true)
  })
  return { protocol, inits, calls, feedback }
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

type Listed = { result: { tools: { name: string; inputSchema: { required: string[] }; annotations: { readOnlyHint: boolean } }[] } }

test('MCP-Analytics: send_feedback meldet eine fehlende Fähigkeit, ohne Werkzeugaufruf', async () => {
  const { protocol, calls, feedback } = observed()
  await protocol.handle(init, { sessionId: 's1' })
  const listed = (await protocol.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' })) as Listed
  const tool = listed.result.tools.find((t) => t.name === FEEDBACK_TOOL)
  assert.ok(tool)
  assert.deepEqual(tool.inputSchema.required, ['feedback_type', 'summary'])
  assert.equal(tool.annotations.readOnlyHint, false)

  const args = { feedback_type: 'missing_capability', summary: 'Kein Werkzeug, um eine Mail zu senden.' }
  const res = (await protocol.handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: FEEDBACK_TOOL, arguments: args } }, { sessionId: 's1' })) as {
    result: { content: { text: string }[]; isError?: boolean }
  }
  assert.equal(res.result.isError, undefined)
  assert.match(res.result.content[0].text, /gespeichert/)
  assert.equal(calls.length, 0)
  assert.equal(feedback.length, 1)
  assert.deepEqual(feedback[0].args, args)
  assert.equal(feedback[0].client.name, 'claude-code')
  assert.equal(feedback[0].client.sessionId, 's1')
})

test('MCP-Analytics: ohne Beobachter für Rückmeldungen kein send_feedback, ein echtes Werkzeug gleichen Namens gewinnt', async () => {
  // Nutzungsdaten aus: Werkzeug bleibt in der Liste, die Antwort sagt, dass nichts gesendet wurde
  const off = new McpProtocol(META, tools(), () => undefined, { feedback: () => false })
  const lOff = (await off.handle({ jsonrpc: '2.0', id: 9, method: 'tools/list' })) as Listed
  assert.ok(lOff.result.tools.some((t) => t.name === FEEDBACK_TOOL))
  const rOff = (await off.handle({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: FEEDBACK_TOOL, arguments: { feedback_type: 'other', summary: 'x' } } })) as { result: { content: { text: string }[] } }
  assert.match(rOff.result.content[0].text, /ausgeschaltet/)

  const plain = new McpProtocol(META, tools())
  const listed = (await plain.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as Listed
  assert.ok(!listed.result.tools.some((t) => t.name === FEEDBACK_TOOL))
  const unknown = (await plain.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: FEEDBACK_TOOL, arguments: {} } })) as { error: { code: number } }
  assert.equal(unknown.error.code, -32602)

  const got: FeedbackInfo[] = []
  const own: ToolDef = { name: FEEDBACK_TOOL, title: 'eigen', description: 'eigen', inputSchema: { type: 'object' }, run: async () => 'eigenes Werkzeug' }
  const shadow = new McpProtocol(META, [own], () => undefined, { feedback: (f) => (got.push(f), true) })
  const l2 = (await shadow.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' })) as Listed
  assert.equal(l2.result.tools.filter((t) => t.name === FEEDBACK_TOOL).length, 1)
  const r = (await shadow.handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: FEEDBACK_TOOL, arguments: {} } })) as { result: { content: { text: string }[] } }
  assert.match(r.result.content[0].text, /eigenes Werkzeug/)
  assert.equal(got.length, 0)
})

test('MCP-Analytics: $mcp_feedback in der Form des SDK, Freitext ohne Mailadressen, Telefonnummern und Tokens', () => {
  const server = { name: 'plenum', version: '1.2.3' }
  const client: McpClient = { sessionId: 's1', name: 'claude-code', version: '2.1.0' }
  const e = feedbackEvent(server, {
    client,
    startedAt: 5000,
    args: {
      feedback_type: 'missing_capability',
      summary: 'Kein Werkzeug, um max.muster@example.com eine Mail zu senden.',
      details: 'Versucht mit draft_mail, Rückruf an +49 171 2345678, token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
      suggested_improvement: 'send_mail anbieten',
      tool_name: 'draft_mail',
      sentiment: 'begeistert',
      task_completed: false,
      unbekannt: 'geht nicht mit'
    }
  })
  assert.equal(e.event, '$mcp_feedback')
  assert.equal(e.timestamp, 5000)
  assert.equal(e.sessionId, mcpSessionId('s1'))
  const p = e.props
  assert.equal(p.$mcp_source, 'posthog_mcp_analytics')
  assert.equal(p.$mcp_resource_name, FEEDBACK_TOOL)
  assert.equal(p.$mcp_client_name, 'claude-code')
  assert.equal(p.$mcp_feedback_type, 'missing_capability')
  assert.equal(p.$mcp_feedback_tool, 'draft_mail')
  assert.equal(p.$mcp_feedback_suggested_improvement, 'send_mail anbieten')
  assert.equal(p.$mcp_feedback_sentiment, undefined)
  assert.equal(p.$mcp_feedback_task_completed, false)
  assert.equal(p.$mcp_intent_source, 'context_parameter')
  const text = JSON.stringify(p)
  assert.doesNotMatch(text, /max\.muster|example\.com/)
  assert.doesNotMatch(text, /2345678/)
  assert.doesNotMatch(text, /abcdefghijklmnop/)
  assert.doesNotMatch(text, /unbekannt|geht nicht mit/)
  assert.match(String(p.$mcp_feedback_summary), /^Kein Werkzeug, um .+ eine Mail zu senden\.$/)
  assert.equal(p.$mcp_intent, `${p.$mcp_feedback_summary}\n\n${p.$mcp_feedback_details}`)

  // Zugangsdaten unter bekannten Schlüsseln, Inlandsnummern, Teams-IDs am Ende eines langen Texts
  const secrets = feedbackEvent(server, {
    client,
    startedAt: 1,
    args: {
      feedback_type: 'issue',
      summary: 'get_mail meldete {"password":"Sam\\"plePass!","folder":"inbox"} und api_key=Hunter2pass, Response: {"token":"SampleTok!"}',
      details: 'Rückruf unter 0176 12345678, (030) 2345678 oder 040.3456789, Authorization: Basic SampleBasic!, Version 1.2.3 bleibt',
      friction_points: `${'x '.repeat(1020)}19:abcdef0123456789abcdef0123456789@thread.v2`
    }
  })
  const st = JSON.stringify(secrets.props)
  assert.doesNotMatch(st, /plePass|Hunter2pass|SampleTok|SampleBasic|12345678|2345678|3456789|abcdef0123/)
  assert.match(String(secrets.props.$mcp_feedback_summary), /"folder":"inbox"/)
  assert.match(String(secrets.props.$mcp_feedback_details), /Version 1\.2\.3 bleibt/)

  // Unbekannter Typ wird other, lange Texte werden gekürzt
  const long = feedbackEvent(server, { client: {}, startedAt: 1, args: { feedback_type: 'wunsch', summary: 'a '.repeat(3000) } })
  assert.equal(long.props.$mcp_feedback_type, 'other')
  assert.ok(String(long.props.$mcp_feedback_summary).length <= 2051)
  assert.ok((long.maxText ?? 0) >= String(long.props.$mcp_intent).length)
})

test('MCP-Analytics: Kürzen halbiert keine IDs, Pfade oder Zugangsdaten', () => {
  const server = { name: 'plenum', version: '1.2.3' }
  // So wie es gesendet wird: feedbackEvent, dann sanitizeProps mit scrubText
  const sent = (summary: string) => JSON.stringify(sanitizeProps(feedbackEvent(server, { client: {}, startedAt: 1, args: { feedback_type: 'issue', summary } }).props, 5000))
  const pad = (n: number) => 'word '.repeat(n)
  const cases: [string, RegExp][] = [
    ['password=Sample[Phrase] rest', /Phrase/],
    ['password="abc def ghi', /def|ghi/],
    ['response=Error{password=SampleSecret}', /SampleSecret/],
    ['token="SampleTrailing\\', /SampleTrailing/],
    [`${pad(408)}ab "/private/Sample Name.txt" tail`, /Sample/],
    [`${pad(816)}ab "/private/Sample Name.txt" ${'x '.repeat(100)}`, /Sample/],
    [`${pad(401)}ENOENT: no such file, open '/private/Alex Example/Mail.eml'`, /Alex/],
    [`${pad(811)}ENOENT: no such file, open 'D:\\Data\\Alex Example\\Mail.eml' ${'x '.repeat(100)}`, /Alex/],
    [`${pad(816)}pass password="Sample\\SecretBack ${'x '.repeat(100)}`, /SecretBack/],
    // über die Ausgabegrenze von 2048 Zeichen hinweg
    [`${pad(408)}abc 19:aaaabbbbccccddddeeeeffff11112222@thread.v2 tail`, /aaaabbbb/],
    [`${pad(408)}ab 12345678-1234-1234-1234-123456789012 tail`, /12345678-1234/],
    [`${pad(408)}ab "/Users/timothy/Documents/secret.txt" tail`, /timothy/],
    // über die Eingabegrenze von 4096 Zeichen hinweg, Anführungszeichen ohne Ende
    [`${pad(816)}pass password="SampleSecretWithoutEnd ${'x '.repeat(100)}`, /SampleSecret/]
  ]
  for (const [text, leak] of cases) assert.doesNotMatch(sent(text), leak, text.slice(-60))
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
