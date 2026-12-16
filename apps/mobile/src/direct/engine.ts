// Netzweg eines direkt angemeldeten Kontos (AccountEngine): dieselben Header wie am Desktop (ownRequest), über
// fetch statt über eine Electron-Sitzung. Tokens gehen nur an Microsoft-Hosts.
import { ownRequest, type AccountEngine, type RequestOptions } from '@main/engine/api-engine'
import { mayReceiveTokens } from '@main/engine/hosts'
import { TokenStore, type Family } from '@main/engine/tokens'
import type { AccountStatus } from '@shared/types'

export class PhoneEngine implements AccountEngine {
  readonly tokens = new TokenStore()
  status: AccountStatus = 'starting'
  statusDetail?: string
  readonly startedAt = Date.now()
  private readonly onStatus: () => void
  private readonly waiting = new Set<() => void>()

  constructor(onStatus: () => void) {
    this.onStatus = onStatus
    // Neue eigene Werte (Token, Skype-Token, Adressen): reicht es jetzt zum Abgleich?
    this.tokens.onOwn = () => {
      this.checkReady()
      for (const w of [...this.waiting]) w()
    }
  }

  // Wartet, bis test() stimmt (nach neuen Tokens erneut geprüft), höchstens ms. false: Zeit abgelaufen.
  until(test: () => boolean, ms: number): Promise<boolean> {
    if (test()) return Promise.resolve(true)
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer)
        this.waiting.delete(check)
        resolve(ok)
      }
      const check = () => {
        if (test()) done(true)
      }
      const timer = setTimeout(() => done(false), ms)
      this.waiting.add(check)
    })
  }

  checkReady(): void {
    if (this.status === 'ready' || !this.tokens.canSync()) return
    this.setStatus('ready')
  }

  setStatus(status: AccountStatus, detail?: string): void {
    if (this.status === status && this.statusDetail === detail) return
    this.status = status
    this.statusDetail = detail
    this.onStatus()
  }

  async request(family: Family, url: string, init: RequestOptions = {}): Promise<Response> {
    if (!mayReceiveTokens(url)) throw new Error('Kein Microsoft-Host')
    // Zeitlimit selbst: AbortSignal.timeout gibt es in Hermes nicht überall
    const { timeout, ...rest } = init
    const req = ownRequest(this.tokens, family, rest)
    const abort = new AbortController()
    const timer = timeout ? setTimeout(() => abort.abort(), timeout) : undefined
    try {
      // Cookies braucht keiner der Dienste, die Anmeldung steckt in den Headern
      return await fetch(url, { method: req.method, headers: req.headers, body: req.body as BodyInit | undefined, credentials: 'omit', signal: abort.signal })
    } finally {
      clearTimeout(timer)
    }
  }
}
