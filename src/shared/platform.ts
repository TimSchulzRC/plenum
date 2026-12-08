// Tasten und Kürzel je Betriebssystem. Auf dem Mac gilt die Befehlstaste (⌘), unter Linux und
// Windows Strg. Die Super-Taste unter Linux gehört der Arbeitsumgebung und kommt selten an.
// Ohne Electron und DOM, damit `pnpm test` die Logik direkt prüfen kann.

export function isMacPlatform(platform: string): boolean {
  return platform === 'darwin'
}

// Gedrückte Befehlstaste (Mac) bzw. Strg (sonst)
export function modKey(e: { metaKey: boolean; ctrlKey: boolean }, platform: string): boolean {
  return isMacPlatform(platform) ? e.metaKey : e.ctrlKey
}

// Kürzel zum Anzeigen: „⌘E“ bzw. „⌘ 1“ auf dem Mac, „Strg+E“ sonst
export function shortcutLabel(key: string, platform: string, ctrl = 'Ctrl'): string {
  if (isMacPlatform(platform)) return /^[A-Z]$/.test(key) ? `⌘${key}` : `⌘ ${key}`
  return `${ctrl}+${key}`
}

// Kürzel für die Einstellungen: ⌘ , auf dem Mac, Strg+, unter Linux und Windows
export function isSettingsShortcut(
  input: { type: string; key: string; meta: boolean; control: boolean; alt: boolean; shift: boolean },
  platform: string
): boolean {
  const mod = isMacPlatform(platform) ? input.meta && !input.control : input.control && !input.meta
  return input.type === 'keyDown' && input.key === ',' && mod && !input.alt && !input.shift
}
