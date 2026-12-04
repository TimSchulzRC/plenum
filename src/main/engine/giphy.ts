// GIF-Suche über die Giphy-Erweiterung von Teams, wie der GIF-Knopf im offiziellen Client.
// Ohne Electron-Abhängigkeit, damit die Tests es direkt laden können.
import type { Gif } from '@shared/types'

export const GIPHY_PATH = '/beta/commands/com.microsoft.teamspace.inputextension.giphy/execute?version=1.0'

// Teams fragt 27 Treffer ab. Die Altersfreigabe richtet sich bei Teams nach der Richtlinie des
// Mandanten (Strict y, Moderate g, NoRestriction pg-13). Die kennen wir nicht, also g wie die
// Voreinstellung von Teams.
export function giphyRequest(query: string, lang: string): { name: string; value: string }[] {
  return [
    { name: 'query', value: query },
    { name: 'rating', value: 'g' },
    { name: 'limit', value: '27' },
    { name: 'lang', value: lang }
  ]
}

// Nur Bilder von Giphy über https: Die Adresse landet so in der Nachricht und bei allen Empfängern.
function giphyUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && /(^|\.)giphy\.com$/i.test(u.hostname) ? u.href : null
  } catch {
    return null
  }
}

interface RawGiphy {
  composeValue?: unknown
  fieldValues?: { fieldName?: unknown; fieldValue?: unknown }[] | null
}

// Antwort in GIFs umwandeln. Die Treffer stecken in einem Raster:
// { result: [{ templateType: 'Grid', result: [{ composeValue, fieldValues: [{ fieldName, fieldValue }] }] }] }
export function parseGiphys(res: unknown): Gif[] {
  const grid = (res as { result?: unknown } | null)?.result
  const list = Array.isArray(grid) ? (grid[0] as { result?: unknown } | undefined)?.result : undefined
  if (!Array.isArray(list)) return []
  const gifs: Gif[] = []
  for (const item of list as RawGiphy[]) {
    const field = (name: string) => {
      const v = item?.fieldValues?.find((f) => f?.fieldName === name)?.fieldValue
      return typeof v === 'string' ? v : ''
    }
    const url = giphyUrl(item?.composeValue)
    if (!url) continue
    const width = parseInt(field('width'), 10)
    const height = parseInt(field('height'), 10)
    if (!(width > 0 && height > 0)) continue
    // previewImageFW ist 200 breit und passt ins Raster, previewImage ist nur ein Daumennagel
    const preview = giphyUrl(field('previewImageFW')) ?? giphyUrl(field('previewImage')) ?? giphyUrl(field('image')) ?? url
    gifs.push({ url, preview, width, height, title: field('title').trim() })
  }
  return gifs
}
