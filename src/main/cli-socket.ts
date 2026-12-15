// Zugang für den Befehl „plenum“ (server-cli.ts) im Headless-Client. Der Befehl braucht so keinen Schlüssel und
// schickt keinen an einen fremden Prozess, der sich den TCP-Port genommen hat, während Plenum nicht lief.
// Dieselben Routen wie die Seite des Servers, dazu Plenum Sync und iCloud (server-page.ts).
//
// - Linux und macOS: ein Unix-Socket im Datenordner, nur für den eigenen Benutzer (0600).
// - Windows: eine Named Pipe mit zufälligem Namen. Den Namen schreibt Plenum in plenum.pipe im Datenordner, den nur
//   der Benutzer lesen kann (Benutzerprofil). Schreiben dürfen nach den Standardrechten einer Pipe nur der Benutzer
//   selbst, Administratoren und das System. Pipe-Namen kann aber jeder auflisten, und nach einem Absturz bleibt
//   plenum.pipe stehen: Ein anderer Benutzer könnte die Pipe unter dem alten Namen anlegen. Deshalb steht in
//   plenum.pipe auch ein Nachweis, den Plenum mit jeder Antwort schickt. Der Befehl schickt nichts mit Inhalt, bevor
//   die Gegenseite ihn gezeigt hat (ServerClient).
//
// Ohne Electron-Abhängigkeiten, damit `pnpm test` den Socket direkt prüfen kann.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { chmodSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const CLI_SOCKET = 'plenum.sock'
export const CLI_PIPE_FILE = 'plenum.pipe'
// Unix-Sockets vertragen nur kurze Pfade (sun_path: 108 Bytes unter Linux, 104 unter macOS)
export const MAX_SOCKET_PATH = 100
const PIPE = /^\\\\\.\\pipe\\plenum-[0-9a-f]{32}$/
const PROOF = /^[0-9a-f]{32}$/
export const PROOF_HEADER = 'x-plenum-proof'

export function cliSocketPath(dataDir: string): string {
  return join(dataDir, CLI_SOCKET)
}

// Adresse für den Befehl: der Socket, unter Windows der Name der Pipe und der Nachweis aus plenum.pipe.
// undefined: Plenum läuft nicht (keine Datei) oder die Datei stammt nicht von Plenum.
export function cliAddress(dataDir: string, platform: NodeJS.Platform = process.platform): { address: string; proof?: string } | undefined {
  if (platform !== 'win32') return { address: cliSocketPath(dataDir) }
  try {
    const [name = '', proof = ''] = readFileSync(join(dataDir, CLI_PIPE_FILE), 'utf8').split(/\r?\n/)
    return PIPE.test(name) && PROOF.test(proof) ? { address: name, proof } : undefined
  } catch {
    return undefined
  }
}

export type SocketHandler = (req: IncomingMessage, res: ServerResponse, rest: string) => Promise<void>

export interface CliSocket {
  server: Server
  // Adresse wie bei cliAddress
  address: string
  close(): void
}

// Lauscht auf dem Socket. Ein Socket aus einem abgestürzten Lauf wird ersetzt: Mehr als ein Plenum mit
// demselben Datenordner verhindert die Sperre der App (requestSingleInstanceLock).
export async function listenCliSocket(dataDir: string, handle: SocketHandler, platform: NodeJS.Platform = process.platform): Promise<CliSocket> {
  const windows = platform === 'win32'
  const address = windows ? `\\\\.\\pipe\\plenum-${randomBytes(16).toString('hex')}` : cliSocketPath(dataDir)
  const proof = windows ? randomBytes(16).toString('hex') : undefined
  if (!windows) {
    if (Buffer.byteLength(address) > MAX_SOCKET_PATH) throw new Error(`Socket path too long: ${address}`)
    try {
      if (lstatSync(address).isSocket()) unlinkSync(address)
    } catch {
      // gibt es nicht
    }
  }
  const srv = createServer((req, res) => {
    const fail = (status: number) => {
      if (!res.headersSent) res.writeHead(status)
      res.end()
    }
    // Eine kaputte Adresse darf den Server nicht beenden
    let rest: string
    try {
      rest = new URL(req.url ?? '/', 'http://plenum').pathname
    } catch {
      return fail(400)
    }
    if (proof) res.setHeader(PROOF_HEADER, proof)
    void handle(req, res, rest).catch(() => fail(500))
  })
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject)
    if (windows) return srv.listen(address, () => resolve())
    // Den Socket gleich mit 0600 anlegen, nicht erst danach einschränken
    const umask = process.umask(0o177)
    try {
      srv.listen(address, () => resolve())
    } finally {
      process.umask(umask)
    }
  })
  const pipeFile = join(dataDir, CLI_PIPE_FILE)
  if (windows) {
    const tmp = `${pipeFile}.${process.pid}.tmp`
    writeFileSync(tmp, `${address}\n${proof}\n`)
    renameSync(tmp, pipeFile)
  } else {
    chmodSync(address, 0o600)
  }
  return {
    server: srv,
    address,
    close: () => {
      srv.close()
      try {
        if (windows) {
          // Nur die eigene Datei: Ein neuer Lauf könnte sie schon ersetzt haben
          if (readFileSync(pipeFile, 'utf8').split(/\r?\n/)[0] === address) unlinkSync(pipeFile)
        } else if (lstatSync(address).isSocket()) unlinkSync(address)
      } catch {
        // schon weg
      }
    }
  }
}
