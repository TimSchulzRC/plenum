// Kann ein Anhang ein eingebettetes Bild sein? Exchange markiert nicht jedes per cid: eingebundene Bild
// als inline: Teams-Benachrichtigungen etwa binden Logo und Profilbilder per cid: ein, Graph meldet
// sie aber mit isInline false. Deshalb gilt auch ein Bild als Kandidat, wenn das HTML überhaupt cid:
// nutzt. Ob es wirklich eingebettet ist, zeigt erst seine Content-ID (withImages): Ein Bild, das das
// HTML nicht nutzt, bleibt ein Anhang. body undefined: unbekannt, dann zählt jedes Bild.
export function maybeEmbedded(a: { isInline: boolean; contentType?: string }, body?: string): boolean {
  if (a.isInline) return true
  return /^image\//i.test(a.contentType ?? '') && (body === undefined || /cid:/i.test(body))
}
