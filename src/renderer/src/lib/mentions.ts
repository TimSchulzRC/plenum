import type { MessageMention, Person } from '@shared/types'

// Beim Bearbeiten: Erwähnungen aus Teams (<span itemtype="…/Mention" itemid="0">) wieder zu
// Erwähnungen des Eingabefelds machen. Beim Speichern nummeriert der Hauptprozess alle neu und
// schickt properties.mentions mit, so wie Teams es beim Bearbeiten auch tut.
export function editableMentions(html: string, mentions: MessageMention[] | undefined): string {
  const byId = new Map((mentions ?? []).map((m) => [m.id, m]))
  const attr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  return html.replace(/<span\b([^>]*\bitemtype="[^"]*schema\.skype\.com\/Mention"[^>]*)>([^<]*)<\/span>/gi, (whole, attrs: string, inner: string) => {
    const m = byId.get(attrs.match(/\bitemid="([^"]*)"/i)?.[1] ?? '')
    if (!m) return whole
    const type = m.type && m.type !== 'person' ? ` data-type="${attr(m.type)}"` : ''
    return `<span class="mention" contenteditable="false" data-mri="${attr(m.mri)}"${type}>${inner}</span>`
  })
}

// Wen das Eingabefeld zum Erwähnen anbietet: ohne Suchtext alle, sonst wessen Name oder eines
// seiner Wörter so beginnt
export function matchMentions(people: Person[], q: string): Person[] {
  const query = q.trim().toLowerCase()
  return people.filter((p) => {
    const name = p.displayName?.toLowerCase()
    return !!name && (!query || name.startsWith(query) || name.split(/[\s,]+/).some((w) => w.startsWith(query)))
  })
}
