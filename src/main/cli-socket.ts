// Zugang für den Befehl „plenum“ (server-cli.ts) im Servermodus: ein Unix-Socket im Datenordner, nur für den
// eigenen Benutzer lesbar. Der Befehl braucht so keinen Schlüssel und schickt keinen an einen fremden Prozess,
// der sich den TCP-Port genommen hat, während Plenum nicht lief. Dieselben Routen wie die Seite des Servers.
//
// Ohne Electron-Abhängigkeiten, damit `pnpm test` den Socket direkt prüfen kann.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { chmodSync, lstatSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

export const CLI_SOCKET = 'plenum.sock'
// Unix-Sockets vertragen nur kurze Pfade (sun_path, 108 Bytes unter Linux)
export const MAX_SOCKET_PATH = 100

export function cliSocketPath(dataDir: string): string {
  return join(dataDir, CLI_SOCKET)
}

export type SocketHandler = (req: IncomingMessage, res: ServerResponse, rest: string) => Promise<void>

// Lauscht auf dem Socket. Ein Socket aus einem abgestürzten Lauf wird ersetzt: Mehr als ein Plenum mit
// demselben Datenordner verhindert die Sperre der App (requestSingleInstanceLock).
export async function listenCliSocket(path: string, handle: SocketHandler): Promise<Server> {
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH) throw new Error(`Socket path too long: ${path}`)
  try {
    if (lstatSync(path).isSocket()) unlinkSync(path)
  } catch {
    // gibt es nicht
  }
  const srv = createServer((req, res) => {
    const rest = new URL(req.url ?? '/', 'http://plenum').pathname
    void handle(req, res, rest).catch(() => {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject)
    // Den Socket gleich mit 0600 anlegen, nicht erst danach einschränken
    const umask = process.umask(0o177)
    try {
      srv.listen(path, () => resolve())
    } finally {
      process.umask(umask)
    }
  })
  chmodSync(path, 0o600)
  return srv
}

export function closeCliSocket(srv: Server | undefined, path: string): void {
  srv?.close()
  try {
    if (lstatSync(path).isSocket()) unlinkSync(path)
  } catch {
    // schon weg
  }
}
