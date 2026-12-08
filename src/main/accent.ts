import { nativeTheme, systemPreferences, type WebContents } from 'electron'
import { accentFill } from './accent-fill'

// Akzentfarbe aus den Systemeinstellungen von macOS als CSS-Variablen für die eigenen Fenster: --system-accent
// und --system-accent-fill für Flächen mit weißer Schrift. styles.css leitet daraus die Markenfarbe ab, ohne
// die Variablen bleibt es beim Systemblau.
const windows = new Set<WebContents>()
const keys = new Map<WebContents, string>()

function accentCss(): string | undefined {
  const rgba = systemPreferences.getAccentColor()
  if (!/^[0-9a-f]{6}/i.test(rgba)) return undefined
  const accent = rgba.slice(0, 6)
  return `:root { --system-accent: #${accent}; --system-accent-fill: ${accentFill(accent)}; }`
}

// Neue Regel zuerst einsetzen, dann die alte entfernen: Das Fenster ist nie ohne Akzent
async function apply(wc: WebContents): Promise<void> {
  const css = accentCss()
  const key = css ? await wc.insertCSS(css) : undefined
  if (wc.isDestroyed()) return
  const old = keys.get(wc)
  if (key) keys.set(wc, key)
  else keys.delete(wc)
  if (old && old !== key) await wc.removeInsertedCSS(old)
}

let watching = false

// Für jedes geladene Dokument einsetzen und bei Änderungen in den Systemeinstellungen nachziehen
export function followSystemAccent(wc: WebContents): void {
  if (process.platform !== 'darwin') return
  windows.add(wc)
  wc.on('dom-ready', () => {
    // Nach einem Neuladen gilt der alte Schlüssel nicht mehr
    keys.delete(wc)
    void apply(wc).catch(() => undefined)
  })
  wc.once('destroyed', () => {
    windows.delete(wc)
    keys.delete(wc)
  })
  if (watching) return
  watching = true
  const refresh = () => {
    for (const w of windows) void apply(w).catch(() => undefined)
  }
  systemPreferences.subscribeNotification('AppleColorPreferencesChangedNotification', refresh)
  nativeTheme.on('updated', refresh)
}
