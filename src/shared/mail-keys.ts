// Tasten für die offene Mail: Entfernen legt sie in den Papierkorb (Gelöschte Elemente), Backspace
// archiviert sie. Endgültig gelöscht wird nichts. Nur ohne Sondertasten, damit ⌘⌫ und Co. bleiben, was sie sind.
export type MailKeyAction = 'delete' | 'archive'

export interface MailKeyInput {
  key: string
  meta?: boolean
  control?: boolean
  alt?: boolean
  shift?: boolean
}

export function mailKeyAction(k: MailKeyInput): MailKeyAction | null {
  if (k.meta || k.control || k.alt || k.shift) return null
  if (k.key === 'Delete') return 'delete'
  if (k.key === 'Backspace') return 'archive'
  return null
}

// Wo die Taste zum Schreiben oder zu einem anderen Bedienelement gehört: Felder, Editoren, Dialoge, Menüs
const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'

export function keyBelongsElsewhere(el: { closest(selector: string): unknown; isContentEditable?: boolean } | null): boolean {
  return !!el && (!!el.isContentEditable || !!el.closest(TYPING))
}
