import type { Gif } from '@shared/types'

const GIPHY_TYPE = 'http://schema.skype.com/Giphy'

function attr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// GIF so ins Eingabefeld, wie Teams es schickt: ein <readonly> mit dem Giphy-Typ um das Bild,
// höchstens 250 hoch. Daran erkennen Teams und die anderen Clients das GIF.
export function gifHtml(gif: Gif, alt: string): string {
  let { width: w, height: h } = gif
  if (h > 250) {
    w = Math.max(1, Math.round((250 * w) / h))
    h = 250
  }
  const a = attr(alt)
  return `<readonly title="${a}" aria-label="${a}" contenteditable="false" itemtype="${GIPHY_TYPE}"><img src="${attr(gif.url)}" width="${w}" height="${h}" alt="${a}"></readonly>`
}
