// Ein Microsoft-Konto, das sich auf dem iPhone selbst angemeldet hat: dieselbe Logik wie am Desktop
// (TeamsAccountCore), mit dem Netzweg über fetch (PhoneEngine) und eigenen Tokens über SilentAuth (OwnTokens).
// Gleicht ab, solange die App vorn ist. Im Hintergrund ruht alles, iOS hält die App dort ohnehin an.
import { ApiError } from '@main/engine/api'
import { ORGANIZATIONS, OwnTokens, type OwnFailure } from '@main/own-tokens'
import { TeamsAccountCore, type AccountEvents, type AccountRecord } from '@main/teams-account'
import { t } from '@shared/i18n'
import { authCrypto } from './crypto'
import { PhoneEngine } from './engine'
import { log } from './log'
import { transport } from './transport'
import { authorizeInteractively } from './web-auth'

// Takt des Abgleichs, solange die App vorn ist (Desktop: 12 s)
const TICK_MS = 15_000
// So viele Abfragen in Folge mit 401, dann neue Tokens, höchstens alle 15 Minuten (wie am Desktop)
const AUTH_FAILURES = 10
const RENEW_GAP_MS = 15 * 60_000

export interface DirectHooks {
  // Adresse, Name oder Mandant haben sich geändert: speichern
  save(): void
  // Zustand oder Zahlen haben sich geändert
  changed(): void
}

export class DirectAccount extends TeamsAccountCore<PhoneEngine> {
  private readonly own: OwnTokens
  private readonly hooks: DirectHooks
  private timer?: ReturnType<typeof setInterval>
  private authFailures: number
  private renewedAt: number
  private running: boolean

  constructor(record: AccountRecord, hooks: DirectHooks) {
    let self: DirectAccount | undefined
    const engine = new PhoneEngine(() => self?.statusChanged())
    super(record, engine, log)
    self = this
    this.hooks = hooks
    this.authFailures = 0
    this.renewedAt = 0
    this.running = false
    this.own = new OwnTokens(engine, record.id, { transport: () => transport, crypto: authCrypto, log, onFailure: (kind, detail) => this.onOwnFailure(kind, detail) })
  }

  // Starten: eigene Tokens im Heimatmandanten holen, sobald sie reichen, abgleichen
  begin(): void {
    this.start()
    this.own.start(this.record.homeTenantId ?? this.record.tenantId ?? ORGANIZATIONS, () => this.record.upn)
    this.resume()
  }

  // App wieder vorn: Tokens erneuern, sofort und dann im Takt abgleichen
  resume(): void {
    if (this.running) return
    this.running = true
    this.own.resume()
    this.timer = setInterval(() => this.tick(), TICK_MS)
    this.tick()
  }

  // App im Hintergrund
  pause(): void {
    this.running = false
    clearInterval(this.timer)
    this.own.stop()
  }

  // Konto entfernt: nichts mehr abfragen, Tokens vergessen
  destroy(): void {
    this.pause()
    this.stop()
    this.own.clear()
  }

  // Das Konto wurde im Fenster erneut angemeldet (wieder hinzugefügt): Hing es, mit den frischen Cookies still
  // neu versuchen, statt die Pause nach der verlangten Eingabe abzuwarten
  retry(): void {
    if (this.engine.status === 'ready') return
    this.engine.setStatus('starting')
    this.own.renew()
  }

  // Erneut anmelden, nachdem Microsoft eine Eingabe verlangt hat. false: abgebrochen oder nicht geklappt.
  async signIn(): Promise<boolean> {
    const req = this.own.signIn()
    if (!req) return false
    const location = await authorizeInteractively(req.url, req.redirectUri)
    if (!location) return false
    const ok = await req.complete(location)
    if (ok) {
      this.engine.setStatus('starting')
      this.engine.checkReady()
    }
    return ok
  }

  private tick(): void {
    if (this.running && this.engine.status === 'ready') this.syncTick()
  }

  private statusChanged(): void {
    // Gerade bereit geworden: gleich abgleichen, nicht erst im nächsten Takt
    if (this.engine.status === 'ready') this.tick()
    this.hooks.changed()
  }

  private onOwnFailure(kind: OwnFailure, detail: string): void {
    log.warn(`[${this.id}] Eigene Anmeldung geht nicht (${kind}, ${detail})`)
    if (kind === 'interaction') this.engine.setStatus('login-required', t('Anmeldung bei Microsoft erforderlich'))
    else this.engine.setStatus('error', detail)
  }

  protected override emit<K extends keyof AccountEvents>(event: K, ..._args: AccountEvents[K]): void {
    if (event === 'record-updated') this.hooks.save()
    this.hooks.changed()
  }

  // Lehnen die Dienste die Tokens dauerhaft ab (widerrufen), neue holen
  protected override noteSync(e?: unknown): void {
    if (!(e instanceof ApiError && e.status === 401)) {
      this.authFailures = 0
      return
    }
    if (this.engine.status !== 'ready') return
    if (++this.authFailures < AUTH_FAILURES || Date.now() - this.renewedAt < RENEW_GAP_MS) return
    this.authFailures = 0
    this.renewedAt = Date.now()
    this.own.renew()
  }
}
