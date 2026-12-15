// Servermodus: Plenum läuft ohne Fenster auf einem Server, z. B. dem Heimserver, und stellt dort den
// MCP-Server für Agenten bereit. Gegenüber Teams verhält er sich still, damit er der App auf dem Rechner
// nicht in die Quere kommt: keine Präsenz (man ist nicht rund um die Uhr „verfügbar“), kein Anruf-Trouter
// (es klingelt nicht auf dem Server), keine Mitteilungen. Angemeldet wird über eine Seite im Browser
// (server-page.ts), die das Anmeldefenster als Bild zeigt.
//
// Ohne Electron-Abhängigkeiten, damit `pnpm test` die Logik direkt prüfen kann.

export const SERVER_FLAG = '--server'

// Größe des gedachten Bildschirms ohne X-Server. Ohne sie haben Fenster unter Chromiums Headless-Plattform 1 × 1 Pixel.
export const HEADLESS_SCREEN = '1280,900'

export function serverModeRequested(argv: readonly string[], env: NodeJS.ProcessEnv): boolean {
  return argv.includes(SERVER_FLAG) || env.PLENUM_SERVER === '1'
}

// Chromium wählt die Plattform vor dem ersten Skript, `--ozone-platform=headless` muss deshalb in der
// Befehlszeile stehen. Fehlt sie und es gibt keinen Bildschirm, bricht Chromium mit einer unklaren Meldung ab:
// vorher sagen, wie es geht. Mit X-Server (auch Xvfb) oder Wayland läuft der Servermodus auch ohne.
export function displayProblem(platform: NodeJS.Platform, ozonePlatform: string, env: NodeJS.ProcessEnv): string | undefined {
  if (platform !== 'linux' || ozonePlatform === 'headless' || env.DISPLAY || env.WAYLAND_DISPLAY) return undefined
  return [
    'Plenum: Kein Bildschirm gefunden. Den Servermodus ohne X-Server so starten:',
    `  plenum ${SERVER_FLAG} --ozone-platform=headless`,
    'Plenum: No display found. Start the server mode without an X server like this:',
    `  plenum ${SERVER_FLAG} --ozone-platform=headless`
  ].join('\n')
}

// Wer im Servermodus was tut. Eine Stelle, damit sich das Verhalten gegenüber Teams leicht prüfen lässt.
export interface ModeFeatures {
  // Fenster, Statusleiste, Menü, Dock
  ui: boolean
  // Aktivität an den Präsenzdienst melden (sonst kein Präsenz-Endpunkt)
  presence: boolean
  // Anruf-Trouter je Konto (sonst klingelt es hier nicht)
  calls: boolean
  // Mitteilungen zu Nachrichten, Mails und Terminen samt Abfrage dafür
  notifications: boolean
  // Selbst-Update
  updates: boolean
  // Agent in der App
  agent: boolean
  // Anmeldefenster öffnet beim Start von selbst
  autoSignIn: boolean
}

export function modeFeatures(server: boolean): ModeFeatures {
  const on = !server
  return { ui: on, presence: on, calls: on, notifications: on, updates: on, agent: on, autoSignIn: on }
}
