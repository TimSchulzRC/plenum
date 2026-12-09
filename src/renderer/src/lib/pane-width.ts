// Breite der Spalten links vom Inhalt, die man am rechten Rand ziehen kann (PaneResizer).
// Die Breite steht als CSS-Variable am Dokument. Ohne gespeicherten Wert gilt die Breite aus styles.css.

export type Column = {
  // CSS-Variable, die styles.css für die Breite liest
  cssVar: string
  // Schlüssel im localStorage
  key: string
  min: number
  max: number
}

export const COLUMNS = {
  // Seitenleiste von Chat, Teams, Aktivität und Anrufe: eine Breite für alle, damit beim Wechsel nichts springt
  list: { cssVar: '--list-width', key: 'pane.list', min: 260, max: 560 },
  // Ordnerspalte in Mail, auch die Seitenleiste in Dateien (gleiche Klasse mail-folders)
  mailFolders: { cssVar: '--mail-folders-width', key: 'pane.mailFolders', min: 200, max: 420 },
  mailList: { cssVar: '--mail-list-width', key: 'pane.mailList', min: 280, max: 720 },
} satisfies Record<string, Column>

// So breit bleibt der Inhalt rechts mindestens, wenn man eine Spalte breiter zieht
export const MIN_MAIN = 360

// Größte Breite beim Ziehen: höchstens max und nur so weit, wie der Inhalt rechts noch Platz abgeben kann.
// Ist der schon knapp, bleibt die Spalte, wie sie ist, und kann nur schmaler werden.
export function dragLimit(col: Column, start: number, room: number): number {
  return Math.max(col.min, Math.min(col.max, Math.max(start, start + room)))
}

export function clampWidth(col: Column, want: number, limit = col.max): number {
  return Math.round(Math.max(col.min, Math.min(limit, want)))
}

// Gespeicherte Breite, wenn sie gültig ist, sonst null
export function parseWidth(col: Column, raw: string | null): number | null {
  if (raw == null || raw === '') return null
  const v = Number(raw)
  return Number.isFinite(v) && v >= col.min && v <= col.max ? Math.round(v) : null
}
