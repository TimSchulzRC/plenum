/* eslint-disable @typescript-eslint/no-explicit-any */
// Läuft in der "Main World" der Teams-Web-App. Die Funktion wird per toString()
// serialisiert, darf also keine Imports oder Variablen außerhalb nutzen.
// Anrufe laufen nicht mehr über die Web-App (src/main/calling, src/main/calls.ts). Hier bleiben nur die
// Anmeldeseiten, die Sichtbarkeit und das Aktivitätssignal für die Präsenz.

export function engineMainWorld(): void {
  const w = window as any
  if (w.__tmInstalled) return
  w.__tmInstalled = true

  const origLog = console.log.bind(console)
  const log = (...a: any[]): void => origLog('[tm]', ...a)

  // ---------- Anmeldeseiten: Passkeys/WebAuthn ----------
  // Electron hat auf macOS keine WebAuthn-Oberfläche (Touch ID, Passkeys). Ohne diesen Patch
  // wartet die Microsoft-Seite endlos auf ein Sicherheitsfenster. Wir lassen die Abfrage sofort
  // scheitern, damit Microsoft die übrigen Anmeldemethoden anbietet.
  if (!/(^|\.)teams\.(microsoft\.com|cloud\.microsoft|live\.com)$/.test(location.hostname)) {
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
      log('webauthn patch failed', String(e))
    }
    log('login page', location.hostname)
    return
  }

  // ---------- Seite gilt immer als sichtbar und fokussiert ----------
  try {
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => false })
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => 'visible' })
    Object.defineProperty(Document.prototype, 'webkitHidden', { configurable: true, get: () => false })
    Object.defineProperty(Document.prototype, 'webkitVisibilityState', { configurable: true, get: () => 'visible' })
    Document.prototype.hasFocus = function () {
      return true
    }
    for (const t of ['visibilitychange', 'webkitvisibilitychange']) {
      document.addEventListener(t, (e) => e.stopImmediatePropagation(), true)
      window.addEventListener(t, (e) => e.stopImmediatePropagation(), true)
    }
    window.addEventListener(
      'blur',
      (e) => {
        if (e.target === window) e.stopImmediatePropagation()
      },
      true
    )
  } catch (e) {
    log('visibility patch failed', String(e))
  }

  // ---------- Befehle aus dem Hauptprozess ----------
  document.addEventListener('__tm_to_main', (e: Event) => {
    let msg: any
    try {
      msg = JSON.parse((e as CustomEvent).detail)
    } catch {
      return
    }
    // Aktivität, damit die Präsenz nicht auf "Abwesend" fällt
    if (msg.ch === 'action' && msg.action === 'activity') {
      const x = 200 + Math.random() * 400
      const y = 200 + Math.random() * 300
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }))
      document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y }))
    }
  })

  // Ohne Query und Hash: Dort stehen Anmeldecodes (authv2#code=…) und die Mailadresse (login_hint)
  log('engine hooks installed', location.origin + location.pathname)
}
