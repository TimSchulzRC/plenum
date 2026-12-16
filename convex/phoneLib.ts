// Teile der Vermittlung für die iPhone-App ohne Convex-Laufzeit, damit `pnpm test` sie direkt prüfen kann.
// Ablauf und Tabellen: convex/phone.ts.
import { REACHABLE_MS } from './mcpRelayLib'

// So lange wartet der Server, bis ein Gerät den Aufruf übernimmt, dann versucht er das nächste
export const PHONE_CLAIM_MS = 6_000
// So lange darf ein Aufruf vom Eingang bis zur Antwort dauern. Die App wartet nicht länger.
export const PHONE_CALL_MS = 60_000
// Höchstens so viele Geräte nacheinander
export const PHONE_MAX_TRIES = 3

export interface PhoneDeviceRow {
  deviceId: string
  name: string
  mcpAnswers?: boolean
  mcpSeenAt?: number
  headless?: boolean
  phoneApi?: number
  // Konten, die auf dem Gerät gerade angemeldet sind (Schlüssel)
  relayAccounts?: string[]
}

export function phoneReachable(d: PhoneDeviceRow, now: number, api: number): boolean {
  return d.mcpAnswers === true && !!d.mcpSeenAt && now - d.mcpSeenAt < REACHABLE_MS && (d.phoneApi ?? 0) >= api
}

// Wer den Aufruf der App bekommt: erreichbar, kann die Schnittstelle, hat das Konto angemeldet, noch nicht
// versucht. Headless-Instanzen zuerst (sie laufen durch), dann das jüngste Lebenszeichen. Aufrufe ohne
// Konto (accounts) gehen an das Gerät mit den meisten Konten.
export function pickPhoneDevice<T extends PhoneDeviceRow>(devices: T[], now: number, api: number, account?: string, exclude: string[] = []): T | undefined {
  return devices
    .filter((d) => phoneReachable(d, now, api) && !exclude.includes(d.deviceId) && (!account || (d.relayAccounts ?? []).includes(account)))
    .sort(
      (a, b) =>
        Number(!!b.headless) - Number(!!a.headless) ||
        (account ? 0 : (b.relayAccounts?.length ?? 0) - (a.relayAccounts?.length ?? 0)) ||
        (b.mcpSeenAt ?? 0) - (a.mcpSeenAt ?? 0)
    )[0]
}
