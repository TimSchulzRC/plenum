// Wann die Teams-Web-App eines Kontos läuft, wenn es ohne sie auskommen soll: Gastmandanten mit der
// Einstellung „Gastmandanten ohne eigene Web-App“ (guestsWithoutWebApp), das Hauptkonto mit „Web-App des
// Hauptkontos nur bei Bedarf“ (mainWebAppOnDemand). Beim Hauptkonto holt OwnTokens alles im Heimatmandanten,
// sonst gilt dasselbe wie beim Gastmandanten.
//
// Gastmandant mit guestsWithoutWebApp: Dann holt die App Tokens, Skype-Token und Dienstadressen des Gastmandanten selbst
// (OwnTokens über die Sitzung des Hauptkontos) und gleicht Chats, Teams und Aktivität ohne Web-App ab.
// Die Web-App startet nur für Anrufe und Besprechungen (oder wenn man sie ansieht) und geht danach wieder.
// Klappt der eigene Weg nicht (Microsoft will eine Eingabe, Teams lehnt ab, keine Werte nach einer
// Weile), läuft die Web-App für diesen Gastmandanten wie bisher, bis zum nächsten Umschalten.
//
// Ohne Electron-Abhängigkeit, damit die Tests sie laden können.

// So lange läuft die Web-App nach einem Anruf weiter: ein Rückruf oder zweiter Versuch startet sie nicht neu
export const LINGER = 2 * 60_000
// Beim Hauptkonto länger: Dort kommen Rückrufe und zweite Anrufe öfter vor
export const MAIN_LINGER = 5 * 60_000
// So lange darf der erste eigene Abgleich dauern, dann Rückfall auf die Web-App
export const OWN_TIMEOUT = 90_000

export interface LightRecord {
  parentId?: string
  tenantId?: string
  homeTenantId?: string
}

export interface LightSettings {
  guestsWithoutWebApp?: boolean
  mainWebAppOnDemand?: boolean
}

// Soll das Konto laut Einstellung ohne Web-App laufen?
export function lightSetting(record: LightRecord, settings: LightSettings): boolean {
  return record.parentId ? !!settings.guestsWithoutWebApp : !!settings.mainWebAppOnDemand
}

// Mandant, in dem das Konto ohne Web-App seine Tokens holt (klein geschrieben). Ohne ihn geht es nur mit
// Web-App: beim Hauptkonto, solange der Heimatmandant noch nicht bekannt ist (neues Konto).
export function lightTenant(record: LightRecord): string | undefined {
  return (record.parentId ? record.tenantId : record.homeTenantId)?.toLowerCase() || undefined
}

export type FallbackReason = 'interaction' | 'config' | 'denied' | 'identity' | 'timeout'

export interface WebAppInputs {
  // Die Web-App läuft gerade
  running: boolean
  // Eigene Werte reichen für den Abgleich (Chat-Dienst und CSA) und gehören zum Gastmandanten
  ownReady: boolean
  // Ein Anruf in diesem Mandanten läuft oder startet
  inCall: boolean
  // Ihr Fenster ist offen (Anmeldung, „Teams-Webansicht anzeigen“)
  visible: boolean
}

export class GuestWebApp {
  private on = false
  private since = 0
  private neededAt = 0
  private wasReady = false
  private reason?: FallbackReason

  private readonly now: () => number
  private readonly linger: number

  // Ohne Parameter-Properties: Die Tests laden die Datei ohne Übersetzung (node --test)
  constructor(now: () => number = Date.now, linger = LINGER) {
    this.now = now
    this.linger = linger
  }

  // Einstellung an und kein Rückfall: Konto läuft ohne Web-App
  get light(): boolean {
    return this.on && !this.reason
  }

  get enabled(): boolean {
    return this.on
  }

  get fallback(): FallbackReason | undefined {
    return this.reason
  }

  // Einstellung übernehmen. Ein neuer Anlauf vergisst einen alten Rückfall. true, wenn sich etwas ändert.
  set(on: boolean): boolean {
    if (on === this.on) return false
    this.on = on
    this.since = this.now()
    this.wasReady = false
    this.reason = undefined
    return true
  }

  // Der eigene Weg geht nicht: ab jetzt mit Web-App. true nur beim ersten Grund (einmal ins Log).
  fail(reason: FallbackReason): boolean {
    if (!this.on || this.reason) return false
    this.reason = reason
    return true
  }

  // Die Web-App wird jetzt gebraucht (Anruf, Besprechung, Fenster)
  need(): void {
    this.neededAt = this.now()
  }

  // Kamen seit dem Einschalten nie eigene Werte und ist OWN_TIMEOUT um? Dann zurückfallen (fail('timeout')).
  timedOut(ownReady: boolean): boolean {
    if (ownReady) this.wasReady = true
    return this.light && !this.wasReady && this.now() - this.since >= OWN_TIMEOUT
  }

  // Soll die Web-App laufen?
  wanted(s: WebAppInputs): boolean {
    if (s.ownReady) this.wasReady = true
    if (!this.light) return true
    if (s.inCall || s.visible) {
      this.neededAt = this.now()
      return true
    }
    if (this.neededAt && this.now() - this.neededAt < this.linger) return s.running
    // Beim Umschalten mit laufender Web-App: sie bleibt, bis die eigenen Werte da sind
    if (!s.ownReady) return s.running
    return false
  }
}
