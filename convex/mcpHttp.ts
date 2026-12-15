// MCP-Adresse des Servers (Streamable HTTP, Antworten als JSON, ohne SSE): /mcp/<geheimnis> oder /mcp
// mit „Authorization: Bearer <geheimnis>“. Die Anfrage geht über mcpCalls an ein Gerät, die Aktion wartet
// auf die Antwort. Ablauf in mcpRelay.ts.
//
// Das Geheimnis landet nie in einem Log dieser Funktionen. Die Logs des Deployments zeigen nur die Route
// („POST /mcp/*“), nicht den Pfad. Proxys davor können den Pfad aber mitschreiben, darum gibt es auch die
// Form mit Bearer (docs/server.md).
import { internal } from './_generated/api'
import { httpAction } from './_generated/server'
import { CALL_MS, CLAIM_MS, MAX_REQUEST_BYTES, MAX_TRIES, MESSAGES, UNAVAILABLE, isInitialize, nextDelay, requestIds, rpcErrors, secretFrom } from './mcpRelayLib'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function plain(status: number, text: string, headers: Record<string, string> = {}): Response {
  return new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...headers } })
}

function json(body: unknown, headers: Record<string, string> = {}, status = 200): Response {
  if (body === null) return new Response(null, { status: 202, headers })
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

export const mcpEndpoint = httpAction(async (ctx, request) => {
  const url = new URL(request.url)
  const { secret, form } = secretFrom(url.pathname, request.headers.get('authorization'))
  const reject = () => (form === 'path' ? plain(404, 'Unbekannte Adresse') : plain(401, 'Schlüssel fehlt oder ist falsch', { 'www-authenticate': 'Bearer' }))
  if (!secret) return reject()
  const hash = await sha256(secret)
  if (!(await ctx.runQuery(internal.mcpRelay.resolve, { hash }))) return reject()
  // Kein SSE-Strom und keine Sitzungen zum Beenden
  if (request.method !== 'POST') return plain(405, 'Nur POST', { allow: 'POST' })

  const raw = await request.text()
  if (new TextEncoder().encode(raw).length > MAX_REQUEST_BYTES) return plain(413, MESSAGES.tooLarge)
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Kein gültiges JSON' } }, {}, 400)
  }
  if (Array.isArray(body) && body.length === 0) return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Leere Anfrage' } })

  const header = (name: string) => {
    const value = request.headers.get(name)
    return value ? value.slice(0, 256) : undefined
  }
  // Session-ID beim initialize wie beim lokalen Server, sie fasst die Aufrufe eines Chats in den Nutzungsdaten zusammen
  const headers: Record<string, string> = {}
  let sessionId = header('mcp-session-id')
  if (!sessionId && isInitialize(body)) {
    sessionId = crypto.randomUUID()
    headers['mcp-session-id'] = sessionId
  }
  // Nur Benachrichtigungen (etwa notifications/initialized): Das Gerät braucht sie nicht
  if (!requestIds(body).length) return json(null, headers)

  const client: { sessionId?: string; userAgent?: string; vendorClient?: string; protocolVersion?: string } = {}
  for (const [key, value] of [
    ['sessionId', sessionId],
    ['userAgent', header('user-agent')],
    ['vendorClient', header('x-anthropic-client')],
    ['protocolVersion', header('mcp-protocol-version')]
  ] as const) {
    if (value) client[key] = value
  }

  const queued = await ctx.runMutation(internal.mcpRelay.enqueue, { hash, body: raw, client })
  if (queued.status === 'denied') return reject()
  if (queued.status === 'none') return json(rpcErrors(body, UNAVAILABLE, MESSAGES.noDevice), headers)
  const callId = queued.callId
  let device = queued.name
  const tried = [queued.deviceId]
  const started = Date.now()
  let claimBy = started + CLAIM_MS
  let delay = 50
  try {
    for (;;) {
      await sleep(delay)
      delay = nextDelay(delay, Date.now() - started)
      const state = await ctx.runQuery(internal.mcpRelay.poll, { callId })
      if (state.status === 'done') {
        if (state.empty) return json(null, headers)
        if (state.body !== undefined) return json(state.body, headers)
        const blob = state.file ? await ctx.storage.get(state.file) : null
        if (!blob) return json(rpcErrors(body, UNAVAILABLE, MESSAGES.noAnswer(device)), headers)
        // Ganz lesen, bevor drop die Datei löscht
        return json(await blob.text(), headers)
      }
      if (state.status === 'gone') return json(rpcErrors(body, UNAVAILABLE, MESSAGES.noAnswer(device)), headers)
      const now = Date.now()
      if (now - started > CALL_MS) return json(rpcErrors(body, UNAVAILABLE, MESSAGES.timeout(device)), headers)
      if (state.status === 'pending' && now > claimBy) {
        const next = await ctx.runMutation(internal.mcpRelay.retarget, { callId, exclude: tried, move: tried.length < MAX_TRIES })
        if (next.status === 'moved') {
          tried.push(next.deviceId)
          device = next.name
          claimBy = now + CLAIM_MS
        } else if (next.status !== 'running') {
          return json(rpcErrors(body, UNAVAILABLE, MESSAGES.noAnswer(device)), headers)
        }
      }
    }
  } finally {
    await ctx.runMutation(internal.mcpRelay.drop, { callId })
  }
})
