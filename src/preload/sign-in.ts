// Preload des Anmeldefensters (sign-in.ts): Electron hat auf macOS keine WebAuthn-Oberfläche (Touch ID,
// Passkeys). Ohne diesen Patch wartet die Microsoft-Seite endlos auf ein Sicherheitsfenster. Die Abfrage
// scheitert sofort, Microsoft bietet dann die übrigen Anmeldemethoden an.
import { contextBridge, webFrame } from 'electron'

function signInMainWorld(): void {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const w = window as any
  if (w.__signInPatched) return
  w.__signInPatched = true
  try {
    const fail = () => Promise.reject(new DOMException('Passkeys werden in dieser App nicht unterstützt.', 'NotAllowedError'))
    const creds = navigator.credentials as any
    if (creds) {
      const origGet = creds.get?.bind(creds)
      creds.get = (opts: any) => (opts && opts.publicKey ? fail() : origGet ? origGet(opts) : fail())
      const origCreate = creds.create?.bind(creds)
      creds.create = (opts: any) => (opts && opts.publicKey ? fail() : origCreate ? origCreate(opts) : fail())
    }
    const PKC = w.PublicKeyCredential
    if (PKC) {
      PKC.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(false)
      PKC.isConditionalMediationAvailable = () => Promise.resolve(false)
      if (PKC.getClientCapabilities) PKC.getClientCapabilities = () => Promise.resolve({})
    }
  } catch (e) {
    console.log('[signin] Passkey-Patch fehlgeschlagen', String(e))
  }
  // Nur der Host: In Adresse und Fragment stehen Codes und die Mailadresse
  console.log('[signin] Seite', location.hostname)
}

try {
  contextBridge.executeInMainWorld({ func: signInMainWorld, args: [] })
} catch {
  void webFrame.executeJavaScript(`(${signInMainWorld.toString()})()`)
}
