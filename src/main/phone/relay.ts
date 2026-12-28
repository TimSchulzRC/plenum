// iPhone-App, Vermittlung auf dem Gerät: Plenum übernimmt Aufrufe der App, die über den Plenum-Server kommen
// (convex/phone.ts), führt sie mit api.ts aus und schreibt das Ergebnis zurück. Wie MCP von überall
// (mcp/remote.ts) nutzt es die Verbindung von Plenum Sync, einen offenen Port braucht es nicht. Das
// Lebenszeichen, mit dem der Server das Gerät findet, sendet presence.ts.
//
// Ohne Electron-Abhängigkeiten, damit `pnpm test` die Klasse direkt nutzt.
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { MAX_RESULT_BYTES } from '../../../convex/mcpRelayLib'
import { t } from '@shared/i18n'
import type { PhoneError } from '@shared/phone/api'
import type { RemoteConnection } from '../mcp/remote'
import { PhoneFailure } from './api'

export interface PhoneRelayDeps {
  api: { run(method: string, account: string | undefined, args: unknown): Promise<unknown> }
  // Schalter „Dieses Gerät beantwortet Aufrufe“
  answers(): boolean
  log: { info(...args: unknown[]): void; warn(...args: unknown[]): void }
}

// Für das Log: nur bekannte Methodennamen, nie Argumente
const shown = (method: unknown) => (typeof method === 'string' && /^[A-Za-z]{1,40}$/.test(method) ? method : '?')

export class PhoneRelay {
  private conn?: RemoteConnection
  private unsubPending?: () => void
  private listening = false
  private unsupported = false
  // Weist zurück, sobald die Verbindung wechselt oder abbricht. ConvexClient.close() lässt offene Mutationen
  // sonst für immer offen, und der Aufruf bliebe in inflight hängen.
  private lost?: { promise: Promise<never>; reject: (e: Error) => void }
  private readonly inflight = new Set<string>()
  private readonly deps: PhoneRelayDeps

  constructor(deps: PhoneRelayDeps) {
    this.deps = deps
  }

  attach(conn: RemoteConnection | null): void {
    if (conn && this.conn && conn.client === this.conn.client) return
    this.detach()
    this.conn = conn ?? undefined
    if (conn) {
      let reject: (e: Error) => void = () => undefined
      const promise = new Promise<never>((_, r) => (reject = r))
      promise.catch(() => undefined)
      this.lost = { promise, reject }
    }
    this.update()
  }

  // Schalter geändert
  refresh(): void {
    this.update()
  }

  stop(): void {
    this.detach()
  }

  private detach(): void {
    this.lost?.reject(new Error(t('Die Verbindung zum Plenum-Server ist abgebrochen. Versuch es noch einmal.')))
    this.lost = undefined
    this.stopListening()
    this.conn = undefined
    this.unsupported = false
  }

  private update(): void {
    const want = !!this.conn && this.deps.answers() && !this.unsupported
    if (want && !this.listening) this.listen()
    else if (!want && this.listening) this.stopListening()
  }

  private listen(): void {
    const conn = this.conn
    if (!conn) return
    this.listening = true
    const sub = conn.client.onUpdate(
      api.phone.pending,
      { deviceId: conn.deviceId },
      (ids) => {
        if (this.conn !== conn || !this.listening) return
        for (const id of ids) void this.handle(conn, id)
      },
      (e) => {
        if (this.conn !== conn) return
        // Server ohne iPhone-App (älterer Stand): kein Fehler der App
        if (/could not find/i.test(e.message)) {
          this.unsupported = true
          this.stopListening()
          this.deps.log.info('[phone] Server ohne iPhone-App')
          return
        }
        this.deps.log.warn('[phone] Abo der Aufrufe fehlgeschlagen', e.message)
      }
    )
    this.unsubPending = () => sub()
    this.deps.log.info('[phone] beantwortet Aufrufe der iPhone-App')
  }

  private stopListening(): void {
    this.unsubPending?.()
    this.unsubPending = undefined
    if (this.listening) this.deps.log.info('[phone] beantwortet keine Aufrufe der iPhone-App mehr')
    this.listening = false
  }

  private untilLost<T>(run: Promise<T>): Promise<T> {
    return this.lost ? Promise.race([run, this.lost.promise]) : run
  }

  private async handle(conn: RemoteConnection, callId: Id<'phoneCalls'>): Promise<void> {
    if (this.inflight.has(callId)) return
    this.inflight.add(callId)
    let what = '?'
    try {
      const claimed = await this.untilLost(conn.client.mutation(api.phone.claim, { callId, deviceId: conn.deviceId }))
      if (!claimed) return
      what = shown(claimed.method)
      const started = Date.now()
      let result: string | undefined
      let error: PhoneError | undefined
      try {
        let args: unknown
        try {
          args = JSON.parse(claimed.args)
        } catch {
          throw new PhoneFailure('invalid', t('Die Anfrage der iPhone-App ist ungültig ({field}).', { field: 'args' }))
        }
        result = JSON.stringify((await this.deps.api.run(claimed.method, claimed.account, args)) ?? null)
        const bytes = Buffer.byteLength(result)
        if (bytes > MAX_RESULT_BYTES) {
          result = undefined
          error = { code: 'too-large', message: tooLargeMessage(bytes) }
        }
      } catch (e) {
        error = e instanceof PhoneFailure ? { code: e.code, message: e.message } : { code: 'failed', message: (e as Error)?.message || t('Das hat auf dem Gerät nicht geklappt.') }
      }
      const ms = Date.now() - started
      if (error) {
        await this.untilLost(conn.client.mutation(api.phone.finish, { callId, deviceId: conn.deviceId, error }))
        this.deps.log.warn(`[phone] ${what} fehlgeschlagen (${error.code}, ${ms} ms)`)
        return
      }
      const kept = await this.untilLost(conn.client.mutation(api.phone.finish, { callId, deviceId: conn.deviceId, result }))
      this.deps.log.info(`[phone] ${what} beantwortet (${ms} ms, ${Math.round(Buffer.byteLength(result ?? '') / 1024)} KB${kept ? '' : ', zu spät'})`)
    } catch (e) {
      this.deps.log.warn(`[phone] ${what}: Antwort nicht zurückgeschrieben`, (e as Error).message)
    } finally {
      this.inflight.delete(callId)
    }
  }
}

function tooLargeMessage(bytes: number): string {
  const mb = (n: number) => (n / 1024 / 1024).toFixed(1).replace(/\.0$/, '')
  return t('Das Ergebnis ist mit {size} MB zu groß für den Plenum-Server (höchstens {max} MB).', { size: mb(bytes), max: mb(MAX_RESULT_BYTES) })
}
