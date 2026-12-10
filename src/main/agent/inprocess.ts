// Plenums MCP-Werkzeuge im Prozess an den Agenten hängen, ohne Port und ohne Schlüssel. Das Agent SDK
// ruft instance.connect(transport) auf und tauscht darüber JSON-RPC aus. Den Teil erledigt hier dasselbe
// McpProtocol wie beim lokalen Server.
import type { McpProtocol } from '../mcp/protocol'

interface Transport {
  start(): Promise<void>
  send(message: unknown): Promise<void>
  close(): Promise<void>
  onmessage?: (message: unknown) => void
  onclose?: () => void
  onerror?: (error: Error) => void
}

export interface InProcessServer {
  connect(transport: Transport): Promise<void>
  close(): Promise<void>
}

export function inProcessServer(protocol: McpProtocol): InProcessServer {
  let current: Transport | undefined
  return {
    async connect(transport) {
      current = transport
      transport.onmessage = (message) => {
        void protocol
          .handle(message, { inApp: true })
          .then((res) => (res ? transport.send(res) : undefined))
          .catch((e: Error) => transport.onerror?.(e))
      }
      await transport.start()
    },
    async close() {
      const t = current
      current = undefined
      await t?.close()
    }
  }
}
