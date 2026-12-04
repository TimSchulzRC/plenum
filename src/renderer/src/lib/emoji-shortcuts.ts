// Text-Kürzel wie :D, <3 oder (like), die Teams beim Tippen in ein Emoji verwandelt.
// Die Tabelle kommt aus dem Teams-Katalog (scripts/teams-emoji.mjs), siehe EMOJI_SHORTCUTS in html.ts.

// Letztes Wort vor der Schreibmarke: am Textanfang oder nach Leerraum. So bleiben „http://“,
// „max(“ oder „a:D“ unberührt.
const LAST_WORD = /(?:^|[\s ])(\S{1,40})$/

// Kürzel am Ende von before. Gibt seine Länge und das Emoji zurück, sonst null.
// Klammerformen wie (Like) gelten auch in anderer Schreibweise, Gesichter wie :D und :d nicht,
// die sind im Katalog einzeln aufgeführt.
export function shortcutAt(before: string, table: ReadonlyMap<string, string>): { length: number; emoji: string } | null {
  const word = before.match(LAST_WORD)?.[1]
  if (!word) return null
  const emoji = table.get(word) ?? (word.startsWith('(') && word.endsWith(')') ? table.get(word.toLowerCase()) : undefined)
  return emoji ? { length: word.length, emoji } : null
}
