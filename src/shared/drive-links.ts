// Dateien aus SharePoint und OneDrive for Business, die in Nachrichten stehen: als Anhang (properties.files)
// oder als Link im Text. Die App öffnet sie in der eigenen Vorschau. Graph findet sie über /shares
// (Adresse als u!<base64url>), mit dem eigenen Token an graph.microsoft.com, nie an den SharePoint-Host.

// SharePoint-Websites und OneDrive for Business liegen unter *.sharepoint.com, bei Mandanten aus der
// früheren Microsoft Cloud Deutschland unter *.sharepoint.de. Graph (global) löst beide auf (live 2026-12).
export function isSharePointUrl(url: string): boolean {
  const u = parse(url)
  return !!u && u.protocol === 'https:' && /(^|\.)sharepoint(-df)?\.(com|de)$/i.test(u.hostname)
}

// Was Graph über /shares auflösen kann: SharePoint und OneDrive for Business, dazu private OneDrive-Links.
// Die öffnet die App nicht selbst (driveFileLink), der MCP-Server liest sie.
export function isDriveUrl(url: string): boolean {
  const u = parse(url)
  return isSharePointUrl(url) || (!!u && u.protocol === 'https:' && /(^|\.)(onedrive\.live\.com|1drv\.ms)$/i.test(u.hostname))
}

// Freigabelinks tragen die Art im ersten Pfadteil: /:w:/ Word, /:x:/ Excel, /:p:/ PowerPoint, /:b:/ PDF,
// /:v:/ Video, /:i:/ Bild, /:t:/ Text, /:u:/ andere Datei. Ordner (/:f:/), OneNote (/:o:/), Loop (/:fl:/)
// und Listen öffnen weiter im Browser. Weiterleitungen (/:w:/r/<Pfad>) zählen wie ihr Pfad.
const SHARED = /^\/:([a-z]+):\/(r\/)?/i
const FILE_KINDS = new Set(['w', 'x', 'p', 'b', 'v', 'i', 't', 'u'])

// Endung einer Datei. Seiten (.aspx) zählen nicht.
const FILE_NAME = /\/[^/]*[^/.]\.([a-z0-9]{1,10})$/i

// Link aus dem Text einer Nachricht, der auf eine Datei zeigt: die Adresse für Graph, sonst null.
// Erkannt werden Freigabelinks, direkte Pfade mit Dateiendung und Videos in Stream (stream.aspx?id=<Pfad>).
export function driveFileLink(href: string): string | null {
  if (!isSharePointUrl(href)) return null
  const u = new URL(href)
  let path = u.pathname
  const shared = path.match(SHARED)
  if (shared) {
    if (!FILE_KINDS.has(shared[1].toLowerCase())) return null
    // Freigabelink: Graph löst ihn selbst auf
    if (!shared[2]) return href
    // Weiterleitung, etwa /:w:/r/sites/Team/Shared%20Documents/Plan.docx: der Rest ist der Pfad.
    // Weiterleitungen auf Doc.aspx bleiben unten im Browser.
    path = path.slice(shared[0].length - 1)
  }
  if (/\/_layouts\/15\/stream\.aspx$/i.test(path)) {
    const id = u.searchParams.get('id') ?? ''
    return id.startsWith('/') && isFilePath(id) ? `${u.origin}${encodePath(id)}` : null
  }
  if (/\/_layouts\//i.test(path)) return null
  // Abfrage und Anker gehören nicht zur Datei (etwa ?web=1)
  return isFilePath(safeDecode(path)) ? `${u.origin}${path}` : null
}

// Dateiname aus einem direkten Pfad. Freigabelinks verraten ihn nicht.
export function fileNameFromUrl(url: string): string | undefined {
  const u = parse(url)
  if (!u || SHARED.test(u.pathname)) return undefined
  const path = u.pathname.endsWith('/stream.aspx') ? (u.searchParams.get('id') ?? '') : safeDecode(u.pathname)
  return isFilePath(path) ? path.slice(path.lastIndexOf('/') + 1) : undefined
}

function isFilePath(path: string): boolean {
  const ext = path.match(FILE_NAME)?.[1]?.toLowerCase()
  return !!ext && ext !== 'aspx'
}

function encodePath(path: string): string {
  return path
    .split('/')
    .map((p) => encodeURIComponent(p))
    .join('/')
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

function parse(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}
