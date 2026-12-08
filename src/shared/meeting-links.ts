// Besprechungslinks in Terminen, für den Kalender in der Oberfläche und die Terminerinnerungen im Hauptprozess

// Teilnahmelink ohne Abfrageteil: Kalender und Chat liefern denselben Link mit unterschiedlichem context
export function normalizeJoinUrl(url: string): string {
  try {
    const u = new URL(url)
    return `${u.hostname.toLowerCase()}${decodeURIComponent(u.pathname).replace(/\/+$/, '')}`
  } catch {
    return url.trim()
  }
}

// Text mit Links in Stücke teilen, z. B. den Ort „Zoom; https://us02web.zoom.us/j/123?pwd=x“.
// Satzzeichen am Ende („…/j/123.“ oder „…; Raum 2“) gehören nicht zum Link.
export function splitLinks(text: string): { text: string; url?: string }[] {
  const parts: { text: string; url?: string }[] = []
  let last = 0
  for (const m of text.matchAll(/\bhttps?:\/\/[^\s<>"]+/g)) {
    const url = m[0].replace(/[.,;:!?)\]}'"]+$/, '')
    const at = m.index ?? 0
    if (at > last) parts.push({ text: text.slice(last, at) })
    parts.push({ text: url, url })
    last = at + url.length
  }
  if (last < text.length) parts.push({ text: text.slice(last) })
  return parts
}

// Anbieter von Videokonferenzen, deren Link im Ort steht, wenn die Einladung nicht aus Teams kommt
const MEETING_HOSTS = /(^|\.)(zoom\.us|zoom\.com|zoomgov\.com|meet\.google\.com|webex\.com|teams\.microsoft\.com|teams\.live\.com|gotomeeting\.com|meet\.goto\.com|whereby\.com|meet\.jit\.si)$/i

// Erster Besprechungslink im Text (nur https), sonst undefined
export function meetingLink(text?: string): string | undefined {
  if (!text) return undefined
  for (const p of splitLinks(text)) {
    if (!p.url) continue
    try {
      const u = new URL(p.url)
      if (u.protocol === 'https:' && MEETING_HOSTS.test(u.hostname)) return p.url
    } catch {
      /* kein gültiger Link */
    }
  }
  return undefined
}
