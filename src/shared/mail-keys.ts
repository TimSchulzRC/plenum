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

// Pfeil hoch und runter wechseln in der Liste zur Mail darüber oder darunter, wie in Outlook
export function mailStep(k: MailKeyInput): 1 | -1 | null {
  if (k.meta || k.control || k.alt || k.shift) return null
  if (k.key === 'ArrowDown') return 1
  if (k.key === 'ArrowUp') return -1
  return null
}

// Index der Mail, zu der ein Pfeil führt. Ist keine offen (i < 0), beginnt Pfeil runter oben.
// Am Rand der Liste: null, die offene Mail bleibt.
export function stepIndex(length: number, i: number, step: 1 | -1): number | null {
  if (i < 0) return step === 1 && length > 0 ? 0 : null
  const next = i + step
  return next >= 0 && next < length ? next : null
}

// Nach Archivieren oder Löschen der Mail an Stelle i öffnet die darunter, an letzter Stelle die darüber.
// Damit lässt sich der Posteingang Mail für Mail abarbeiten.
export function nextAfterRemove(length: number, i: number): number | null {
  if (i < 0) return null
  if (i + 1 < length) return i + 1
  return i > 0 ? i - 1 : null
}

// Wo Pfeiltasten schon etwas tun: Leisten, Reiter, Regler, Bäume, Tabellen
const ARROWS = '[role="toolbar"], [role="tablist"], [role="radiogroup"], [role="slider"], [role="tree"], [role="grid"], [role="menubar"]'

export function arrowBelongsElsewhere(el: { closest(selector: string): unknown; isContentEditable?: boolean } | null): boolean {
  return keyBelongsElsewhere(el) || (!!el && !!el.closest(ARROWS))
}

// Wo die Taste zum Schreiben oder zu einem anderen Bedienelement gehört: Felder, Editoren, Dialoge, Menüs
const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'

export function keyBelongsElsewhere(el: { closest(selector: string): unknown; isContentEditable?: boolean } | null): boolean {
  return !!el && (!!el.isContentEditable || !!el.closest(TYPING))
}
