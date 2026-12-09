// Claude Code des Nutzers finden, Version und Anmeldung prüfen, anmelden. Plenum liest, speichert und
// sendet keine Zugangsdaten: Die Anmeldung läuft über das unveränderte `claude auth login`, Plenum reicht
// nur den Einmalcode von claude.ai an die CLI weiter. Ohne Electron-Abhängigkeiten.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { claudeCandidates, parseAuthStatus, parseVersion, signInUrl, type AgentAuth, type AgentCli, type AgentSignIn } from '@shared/agent'

function run(file: string, args: string[], env: NodeJS.ProcessEnv, timeout = 15_000): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    execFile(file, args, { env, timeout, maxBuffer: 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException).code === 'number' ? Number((err as NodeJS.ErrnoException).code) : 1) : 0
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (err && !stdout ? err.message : ''), code })
    })
  })
}

function executable(p: string): boolean {
  try {
    accessSync(p, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

let shellPath: Promise<string | undefined> | undefined

// Aus dem Dock gestartet kennt die App den PATH der Shell nicht. Claude Code braucht ihn für MCP-Server,
// die über npx, uvx oder node laufen. Einmal aus der Login-Shell lesen.
export function loginShellPath(): Promise<string | undefined> {
  if (process.platform === 'win32') return Promise.resolve(undefined)
  shellPath ??= (async () => {
    const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash')
    const marker = '__PLENUM_PATH__'
    const { stdout } = await run(shell, ['-ilc', `printf '${marker}%s${marker}' "$PATH"`], process.env, 8000)
    return stdout.split(marker)[1] || undefined
  })()
  return shellPath
}

// Umgebung für Claude Code: PATH aus der Login-Shell vor dem eigenen
export async function agentEnv(): Promise<NodeJS.ProcessEnv> {
  const extra = await loginShellPath()
  const sep = process.platform === 'win32' ? ';' : ':'
  const path = [...new Set([...(extra ?? '').split(sep), ...(process.env.PATH ?? '').split(sep)].filter(Boolean))].join(sep)
  // Nicht an Claude Code weitergeben: Electron-Schalter, die den Kindprozess als Electron starten ließen
  const { ELECTRON_RUN_AS_NODE: _a, ELECTRON_NO_ATTACH_CONSOLE: _b, ...rest } = process.env
  return { ...rest, PATH: path }
}

// Pfad zu Claude Code: Einstellung, sonst PATH der Shell und übliche Orte
export async function findClaude(configured?: string): Promise<string | undefined> {
  if (configured?.trim()) return executable(configured.trim()) ? configured.trim() : undefined
  const env = await agentEnv()
  for (const p of claudeCandidates(homedir(), process.platform, env.PATH)) if (executable(p)) return p
  return undefined
}

export async function cliInfo(configured?: string): Promise<AgentCli> {
  const path = await findClaude(configured)
  if (!path) return { found: false, error: configured?.trim() ? 'not-executable' : undefined }
  const { stdout, stderr, code } = await run(path, ['--version'], await agentEnv())
  const version = parseVersion(stdout)
  if (code !== 0 || !version) return { found: false, path, error: (stderr || stdout).trim().slice(0, 300) || 'version' }
  return { found: true, path, version }
}

export async function authStatus(path: string): Promise<AgentAuth | undefined> {
  const { stdout } = await run(path, ['auth', 'status', '--json'], await agentEnv())
  return parseAuthStatus(stdout)
}

export type SignInMethod = 'claudeai' | 'console'

// Laufende Anmeldung über `claude auth login`. Die CLI öffnet die Anmeldeseite selbst im Browser und gibt
// die Adresse aus. Kann der Browser nicht zurückmelden, fragt sie nach dem Code von der Seite.
export class SignInProcess {
  private child?: ChildProcess
  private output = ''
  state: AgentSignIn = { waiting: true }

  private readonly onChange: (s: AgentSignIn) => void
  private readonly onDone: (ok: boolean) => void

  constructor(onChange: (s: AgentSignIn) => void, onDone: (ok: boolean) => void) {
    this.onChange = onChange
    this.onDone = onDone
  }

  async start(path: string, method: SignInMethod): Promise<void> {
    const child = spawn(path, ['auth', 'login', method === 'console' ? '--console' : '--claudeai'], {
      env: await agentEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.child = child
    const read = (b: Buffer) => {
      this.output = (this.output + b.toString('utf8')).slice(-20_000)
      const url = signInUrl(this.output)
      if (url && url !== this.state.url) this.update({ url })
    }
    child.stdout?.on('data', read)
    child.stderr?.on('data', read)
    child.on('error', (e) => this.finish(false, e.message))
    child.on('exit', (code) => this.finish(code === 0, code === 0 ? undefined : this.lastLine()))
  }

  // Code von der Anmeldeseite an die CLI
  sendCode(code: string): void {
    const c = code.trim()
    if (!c || !this.child?.stdin?.writable) return
    this.child.stdin.write(`${c}\n`)
  }

  cancel(): void {
    if (this.child && this.child.exitCode === null) this.child.kill()
  }

  private lastLine(): string | undefined {
    const lines = this.output.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^https:/.test(l))
    return lines.pop()?.slice(0, 300)
  }

  private update(patch: Partial<AgentSignIn>): void {
    this.state = { ...this.state, ...patch }
    this.onChange(this.state)
  }

  private finished = false
  private finish(ok: boolean, error?: string): void {
    if (this.finished) return
    this.finished = true
    this.update({ waiting: false, error: ok ? undefined : error })
    this.onDone(ok)
  }
}
