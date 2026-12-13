// Dateien in OneDrive und SharePoint für die Ansicht „Dateien“ und den Reiter „Dateien“ im Kanal.
// Alles läuft über Graph mit dem eigenen Token (Files.ReadWrite.All, Sites.ReadWrite.All). Der Token geht
// nie an *.sharepoint.com: Downloads nehmen die vorsignierte Adresse aus Graph, ohne Token und Cookies.
// Ohne Electron-Abhängigkeit, damit die Tests die Datei direkt laden können.
import { Readable } from 'node:stream'
import type { DriveEntry, DriveFolder, DriveLocation, DrivePage, DrivePreviewKind, DrivePreviewNone, DriveRef, DriveSource, DriveSources } from '@shared/types'
import { t } from '@shared/i18n'
import { ExpectedError } from '@shared/analytics'
import { fileNameFromUrl, isDriveUrl } from '@shared/drive-links'
import { driveFileName, GRAPH, uploadDriveFile, type GraphRequest, type SessionRequest } from './chat-files'

// Einträge je Seite. Graph liefert bei Ordnern höchstens 200 (eigene Wahl: so viele wie erlaubt,
// große Ordner brauchen dann selten „Mehr laden“).
export const PAGE_SIZE = 200
export const SEARCH_SIZE = 50
// Größere Dateien lädt die App nicht in den Speicher, dafür gibt es „Im Browser öffnen“
export const MAX_DOWNLOAD = 250 * 1024 * 1024

const ITEM_SELECT = 'id,name,size,folder,file,package,webUrl,lastModifiedDateTime,lastModifiedBy,parentReference,remoteItem'
const FOLDER_SELECT = 'id,name,webUrl,parentReference'
const SEARCH_NEXT = 'search:'

const enc = encodeURIComponent

function time(s: unknown): number | undefined {
  if (typeof s !== 'string') return undefined
  const v = Date.parse(s)
  return Number.isFinite(v) ? v : undefined
}

function userName(identitySet: any): string | undefined {
  return identitySet?.user?.displayName || identitySet?.application?.displayName || undefined
}

// Ordner aus parentReference.path („/drives/b!…/root:/Angebote/2026“), sonst aus der Web-Adresse
// („…/sites/Vertrieb/Freigegebene Dokumente/Angebote/x.docx“ → „Vertrieb › Freigegebene Dokumente › Angebote“)
export function entryLocation(raw: any): string | undefined {
  const path: unknown = raw?.parentReference?.path
  if (typeof path === 'string') {
    const i = path.indexOf('root:')
    if (i >= 0) {
      const rest = safeDecode(path.slice(i + 5)).replace(/^\/+/, '')
      return rest ? rest.split('/').filter(Boolean).join(' › ') : t('Meine Dateien')
    }
  }
  const url: unknown = raw?.webUrl
  if (typeof url !== 'string') return undefined
  let parts: string[]
  try {
    parts = new URL(url).pathname.split('/').filter(Boolean).map(safeDecode)
  } catch {
    return undefined
  }
  parts.pop()
  if (parts[0] === 'personal') {
    // personal/<nutzer>/Documents/…: das eigene oder ein fremdes OneDrive
    const rest = parts.slice(3)
    return ['OneDrive', ...rest].join(' › ')
  }
  if (parts[0] === 'sites' || parts[0] === 'teams') parts = parts.slice(1)
  return parts.length ? parts.join(' › ') : undefined
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

// Eintrag aus Graph. Bei „Zuletzt verwendet“ und „Für mich freigegeben“ steckt die eigentliche Datei in
// remoteItem (sie liegt oft in einer anderen Bibliothek).
export function toEntry(raw: any, withLocation = false): DriveEntry | null {
  const r = raw?.remoteItem ?? raw
  const id = r?.id
  const driveId = r?.parentReference?.driveId ?? raw?.parentReference?.driveId
  const name = raw?.name ?? r?.name
  if (typeof id !== 'string' || typeof driveId !== 'string' || typeof name !== 'string') return null
  const folder = r?.folder ?? raw?.folder
  const file = r?.file ?? raw?.file
  const shared = r?.shared ?? raw?.shared
  const entry: DriveEntry = {
    id,
    driveId,
    name,
    folder: !!folder,
    childCount: typeof folder?.childCount === 'number' ? folder.childCount : undefined,
    size: typeof (r?.size ?? raw?.size) === 'number' ? (r?.size ?? raw?.size) : undefined,
    modified: time(r?.lastModifiedDateTime ?? raw?.lastModifiedDateTime),
    modifiedBy: userName(r?.lastModifiedBy ?? raw?.lastModifiedBy),
    webUrl: r?.webUrl ?? raw?.webUrl,
    mimeType: file?.mimeType
  }
  if (r?.package ?? raw?.package) entry.package = true
  const by = userName(shared?.sharedBy) ?? userName(shared?.owner)
  if (by && raw?.remoteItem) entry.sharedBy = by
  if (withLocation) entry.location = entryLocation(r)
  return entry
}

function entries(list: unknown, withLocation = false): DriveEntry[] {
  return (Array.isArray(list) ? list : []).map((x) => toEntry(x, withLocation)).filter((x): x is DriveEntry => !!x)
}

function toFolder(raw: any): DriveFolder | undefined {
  const driveId = raw?.parentReference?.driveId
  if (typeof raw?.id !== 'string' || typeof driveId !== 'string') return undefined
  return { driveId, itemId: raw.id, name: raw.name, webUrl: raw.webUrl }
}

// Nächste Seite nur von Graph: Der Token darf an keine andere Adresse
export function graphNext(next: unknown): string | undefined {
  return typeof next === 'string' && next.startsWith(`${GRAPH}/`) ? next : undefined
}

function itemUrl(driveId: string, itemId: string): string {
  return itemId === 'root' ? `${GRAPH}/drives/${enc(driveId)}/root` : `${GRAPH}/drives/${enc(driveId)}/items/${enc(itemId)}`
}

// Graph-Adresse einer Datei: per ID oder, für Dateien aus Nachrichten, über /shares mit ihrer Adresse
// (u! und die Adresse in base64url). Graph nimmt dort Freigabelinks und direkte Pfade.
export function driveItemAddress(ref: DriveRef): string {
  if (!('url' in ref)) return itemUrl(ref.driveId, ref.itemId)
  if (!isDriveUrl(ref.url)) throw new Error(t('Nur Dateien aus SharePoint und OneDrive lassen sich in der App öffnen'))
  return `${GRAPH}/shares/u!${Buffer.from(ref.url, 'utf8').toString('base64url')}/driveItem`
}

function children(base: string): string {
  return `${base}/children?$select=${ITEM_SELECT}&$top=${PAGE_SIZE}`
}

// Ordner samt erster Seite seines Inhalts, beides zugleich
async function folderPage(graph: GraphRequest, base: string, meta?: any): Promise<DrivePage> {
  const [m, list] = await Promise.all([meta ?? graph(`${base}?$select=${FOLDER_SELECT}`), graph(children(base))])
  let folder = toFolder(m)
  // Die Wurzel einer Bibliothek nennt ihre Bibliothek nicht immer, dann diese selbst fragen
  if (!folder && typeof m?.id === 'string' && base.endsWith('/root')) {
    const drive = await graph(`${base.slice(0, -'/root'.length)}?$select=id`).catch(() => null)
    if (typeof drive?.id === 'string') folder = { driveId: drive.id, itemId: m.id, name: m.name, webUrl: m.webUrl }
  }
  return { items: entries(list?.value), next: graphNext(list?.['@odata.nextLink']), folder }
}

// Batch-Anfragen fassen höchstens 20 Aufrufe
const BATCH = 20

// Suchtreffer tragen nicht immer die ID des driveItem (die Beispiele von Microsoft haben keine). Dann holt
// ein $batch das Element über Website, Liste und Listeneintrag. Treffer ohne diese Angaben fallen weg.
// snippets: Textauszug je Treffer (hit.summary), gleiche Reihenfolge wie resources.
export async function searchEntries(graph: GraphRequest, resources: any[], snippets: (string | undefined)[] = []): Promise<DriveEntry[]> {
  const out = resources.map((r) => toEntry(r, true))
  const missing: { i: number; url: string }[] = []
  resources.forEach((r, i) => {
    if (out[i]) return
    const site = r?.parentReference?.siteId
    const ids = r?.parentReference?.sharepointIds
    if (typeof site !== 'string' || !/^[\w.,-]+$/.test(site)) return
    if (typeof ids?.listId !== 'string' || !/^[0-9a-f-]{36}$/i.test(ids.listId) || !/^\d+$/.test(String(ids?.listItemId ?? ''))) return
    missing.push({ i, url: `/sites/${site}/lists/${ids.listId}/items/${ids.listItemId}/driveItem?$select=${ITEM_SELECT}` })
  })
  for (let k = 0; k < missing.length; k += BATCH) {
    const chunk = missing.slice(k, k + BATCH)
    const res = await graph(`${GRAPH}/$batch`, { method: 'POST', body: { requests: chunk.map((m) => ({ id: String(m.i), method: 'GET', url: m.url })) } })
    for (const r of Array.isArray(res?.responses) ? res.responses : []) {
      const i = Number(r?.id)
      if (r?.status !== 200 || !Number.isInteger(i) || out[i]) continue
      const e = toEntry(r.body)
      if (e) out[i] = { ...e, location: entryLocation(resources[i]) ?? entryLocation(r.body) }
    }
  }
  // Microsoft Search liefert Ordner und Notizbücher als Dateien, ohne folder-Facet (live 2026-12). Treffer
  // ohne Größe und ohne Endung fragt ein $batch nach ihrer echten Art.
  const unsure = out.flatMap((e, i) => (e && !e.folder && !e.package && !e.size && !/\.[a-z0-9]{1,5}$/i.test(e.name) ? [i] : []))
  for (let k = 0; k < unsure.length; k += BATCH) {
    const chunk = unsure.slice(k, k + BATCH)
    const res = await graph(`${GRAPH}/$batch`, {
      method: 'POST',
      body: { requests: chunk.map((i) => ({ id: String(i), method: 'GET', url: `/drives/${enc(out[i]!.driveId)}/items/${enc(out[i]!.id)}?$select=id,folder,package` })) }
    }).catch(() => null)
    for (const r of Array.isArray(res?.responses) ? res.responses : []) {
      const e = out[Number(r?.id)]
      if (r?.status !== 200 || !e || !chunk.includes(Number(r.id))) continue
      if (r.body?.folder) {
        e.folder = true
        if (typeof r.body.folder.childCount === 'number') e.childCount = r.body.folder.childCount
      }
      if (r.body?.package) e.package = true
    }
  }
  out.forEach((e, i) => {
    if (e && snippets[i]) e.snippet = snippets[i]
  })
  return out.filter((x): x is DriveEntry => !!x)
}

// Auszug aus Microsoft Search: <c0>Treffer</c0> und <ddd/> als Auslassung, sonst Klartext
export function snippetText(summary: unknown): string | undefined {
  if (typeof summary !== 'string') return undefined
  const text = summary
    .replace(/<ddd\s*\/>/gi, ' … ')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
  return text || undefined
}

async function search(graph: GraphRequest, query: string, from: number): Promise<DrivePage> {
  try {
    const res = await graph(`${GRAPH}/search/query`, {
      method: 'POST',
      body: { requests: [{ entityTypes: ['driveItem'], query: { queryString: query }, from, size: SEARCH_SIZE }] }
    })
    const box = res?.value?.[0]?.hitsContainers?.[0]
    const hits: any[] = Array.isArray(box?.hits) ? box.hits : []
    const items = await searchEntries(
      graph,
      hits.map((h) => h?.resource),
      hits.map((h) => snippetText(h?.summary))
    )
    return { items, next: box?.moreResultsAvailable ? `${SEARCH_NEXT}${from + SEARCH_SIZE}` : undefined }
  } catch (e) {
    // Microsoft Search kann im Mandanten fehlen oder gesperrt sein: dann nur das eigene OneDrive.
    // Drosselung ist kein Grund dafür.
    const status = (e as { status?: number })?.status
    if (from > 0 || status === 429 || status === 503) throw e
    const q = query.replace(/'/g, "''")
    const list = await graph(`${GRAPH}/me/drive/root/search(q='${enc(q)}')?$select=${ITEM_SELECT}&$top=${SEARCH_SIZE}`)
    return { items: entries(list?.value, true), next: graphNext(list?.['@odata.nextLink']), onlyMine: true }
  }
}

// Inhalt eines Orts. next: Wert aus der vorigen Seite. groupOf: Gruppe (Team) eines Kanals.
export async function listDrive(graph: GraphRequest, loc: DriveLocation, next?: string, groupOf?: (channelId: string) => string | undefined): Promise<DrivePage> {
  if (next) {
    if (loc.kind === 'search' && next.startsWith(SEARCH_NEXT)) return search(graph, loc.query, Number(next.slice(SEARCH_NEXT.length)) || 0)
    const url = graphNext(next)
    if (!url) throw new Error(t('Ungültige Folgeseite'))
    const list = await graph(url)
    const withLocation = loc.kind === 'recent' || loc.kind === 'shared' || loc.kind === 'search'
    return { items: entries(list?.value, withLocation), next: graphNext(list?.['@odata.nextLink']) }
  }
  switch (loc.kind) {
    case 'my':
      return folderPage(graph, `${GRAPH}/me/drive/root`)
    case 'folder':
      return folderPage(graph, itemUrl(loc.driveId, loc.itemId))
    case 'group':
      return folderPage(graph, `${GRAPH}/groups/${enc(loc.groupId)}/drive/root`)
    case 'channel': {
      // Der Dateiordner des Kanals liegt in der Bibliothek des Teams bzw. des privaten Kanals
      const groupId = groupOf?.(loc.channelId)
      if (!groupId) throw new Error(t('Für diesen Kanal kennt Teams keinen Dateiordner.'))
      const f = await graph(`${GRAPH}/teams/${enc(groupId)}/channels/${enc(loc.channelId)}/filesFolder`)
      const folder = toFolder(f)
      if (!folder) throw new Error(t('Teams hat für diesen Kanal keinen Dateiordner geliefert'))
      return folderPage(graph, itemUrl(folder.driveId, folder.itemId), f)
    }
    case 'site': {
      const res = await graph(`${GRAPH}/sites/${enc(loc.siteId)}/drives?$select=id,name,webUrl,driveType,lastModifiedDateTime`)
      const drives: any[] = (Array.isArray(res?.value) ? res.value : []).filter((d: any) => typeof d?.id === 'string')
      if (drives.length === 1) return folderPage(graph, itemUrl(drives[0].id, 'root'))
      // Mehrere Bibliotheken: jede als Ordner, ihre Wurzel heißt 'root'
      return {
        items: drives.map((d) => ({ id: 'root', driveId: d.id, name: d.name || t('Dokumente'), folder: true, webUrl: d.webUrl, modified: time(d.lastModifiedDateTime) }))
      }
    }
    // „Zuletzt verwendet“ und „Für mich freigegeben“: Microsoft hat beide Endpunkte abgekündigt (keine Daten
    // mehr nach November 2026) und keinen Ersatz genannt, auch insights/used und insights/shared sind
    // abgekündigt. Am 2026-12-08 lieferten beide live noch Einträge.
    case 'recent': {
      const list = await graph(`${GRAPH}/me/drive/recent?$top=${PAGE_SIZE}`)
      return { items: entries(list?.value, true), next: graphNext(list?.['@odata.nextLink']) }
    }
    case 'shared': {
      const list = await graph(`${GRAPH}/me/drive/sharedWithMe?$top=${PAGE_SIZE}`)
      return { items: entries(list?.value, true), next: graphNext(list?.['@odata.nextLink']) }
    }
    case 'search': {
      const q = loc.query.trim()
      if (!q) return { items: [] }
      return search(graph, q, 0)
    }
  }
}

// Alle Seiten einer Liste. Scheitert eine Folgeseite, bleibt, was schon da ist, mit incomplete.
async function allPages(graph: GraphRequest, url: string): Promise<{ value: unknown[]; incomplete?: boolean }> {
  const value: unknown[] = []
  const seen = new Set<string>()
  let next: string | undefined = url
  while (next && !seen.has(next)) {
    seen.add(next)
    let res: any
    try {
      res = await graph(next)
    } catch (e) {
      if (next === url) throw e
      return { value, incomplete: true }
    }
    if (Array.isArray(res?.value)) value.push(...res.value)
    next = graphNext(res?.['@odata.nextLink'])
  }
  return { value }
}

// Teams, in denen man Mitglied ist, und die SharePoint-Websites, die man öffnen darf. Gefolgte Websites
// (/me/followedSites) lehnt Graph für den Client der Teams-Web-App ab (403 accessDenied, live 2026-12).
export async function driveSources(graph: GraphRequest): Promise<DriveSources> {
  const [teams, sites] = await Promise.allSettled([graph(`${GRAPH}/me/joinedTeams`), allPages(graph, `${GRAPH}/sites?search=*`)])
  const byName = (a: DriveSource, b: DriveSource) => a.name.localeCompare(b.name)
  const list = (r: PromiseSettledResult<any>, kind: DriveSource['kind']): DriveSource[] =>
    r.status === 'fulfilled'
      ? (Array.isArray(r.value?.value) ? r.value.value : [])
          .filter((x: any) => typeof x?.id === 'string')
          .map((x: any) => ({ kind, id: x.id, name: x.displayName || x.name || x.webUrl || x.id, webUrl: x.webUrl }))
          .sort(byName)
      : []
  const out: DriveSources = { teams: list(teams, 'team'), sites: list(sites, 'site') }
  if (teams.status === 'rejected' && (sites.status === 'rejected' || sites.value.incomplete)) out.error = t('Teams und Websites konnten nicht geladen werden')
  else if (teams.status === 'rejected') out.error = t('Teams konnten nicht geladen werden')
  else if (sites.status === 'rejected') out.error = t('Websites konnten nicht geladen werden')
  else if (sites.value.incomplete) out.error = t('Nicht alle Websites konnten geladen werden')
  return out
}

type DriveFile<B = Uint8Array> = { name: string; contentType?: string; data: B }

// Datei laden: Graph nennt die vorsignierte Adresse, fetchBytes lädt sie ohne Token und Cookies
export async function downloadDriveItem(graph: GraphRequest, fetchBytes: (url: string) => Promise<Uint8Array>, file: DriveRef): Promise<DriveFile> {
  return originalFile(await graph(driveItemAddress(file)), fetchBytes)
}

// Vorsignierte Adresse in SharePoint als Strom: globales fetch statt der Sitzung, ohne Token und Cookies
export async function presignedStream(url: string): Promise<AsyncIterable<Uint8Array>> {
  const res = await fetch(url)
  if (!res.ok || !res.body) throw Object.assign(new Error(t('Die Datei ließ sich nicht laden (HTTP {status}).', { status: res.status })), { status: res.status })
  return Readable.fromWeb(res.body as never)
}

// max: größte Datei, die fetchBody laden darf. Der MCP-Server schreibt den Strom direkt in eine Datei und
// braucht keine Grenze (readDriveItem).
async function originalFile<B>(item: any, fetchBody: (url: string) => Promise<B>, max = MAX_DOWNLOAD): Promise<DriveFile<B>> {
  if (item?.folder) throw new ExpectedError(t('Ordner lassen sich nicht herunterladen'))
  if (item?.package) throw new ExpectedError(t('Notizbücher lassen sich nur im Browser öffnen'))
  if (Number(item?.size) > max) throw new ExpectedError(t('Die Datei ist größer als {mb} MB. Öffne sie im Browser.', { mb: max / 1024 / 1024 }))
  const link = item?.['@microsoft.graph.downloadUrl']
  if (typeof link !== 'string' || !link.startsWith('https://')) throw new Error(t('OneDrive hat keine Download-Adresse geliefert'))
  const data = await fetchBody(link)
  return { name: typeof item?.name === 'string' ? item.name : t('Datei'), contentType: item?.file?.mimeType, data }
}

// ---------- Lesen für den MCP-Server ----------

// Was „auto“ als PDF liefert: Texte und Folien, die ein Agent als Office-Datei nur als Binärdatei bekäme.
// Tabellen bleiben im Original, ihr PDF schneidet breite Blätter ab und verliert die Zellen.
const AUTO_PDF = new Set('doc docx epub odp odt pps ppsx ppt pptx rtf'.split(' '))

export type ReadFormat = 'auto' | 'original' | 'pdf'

// Datei für den Agenten: im Original oder von Graph in PDF umgewandelt (content?format=pdf). locate liest
// die Weiterleitung auf die vorsignierte Adresse, ohne ihr mit dem Token zu folgen. Scheitert die
// Umwandlung bei „auto“, kommt das Original. Ohne Größengrenze: der MCP-Server schreibt den Inhalt als
// Strom direkt in eine Datei.
export async function readDriveItem<B>(
  graph: GraphRequest,
  fetchBody: (url: string) => Promise<B>,
  locate: (url: string) => Promise<string>,
  driveId: string,
  itemId: string,
  format: ReadFormat
): Promise<DriveFile<B> & { convertedFrom?: string }> {
  const item = await graph(itemUrl(driveId, itemId))
  const name = typeof item?.name === 'string' ? item.name : t('Datei')
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  const pdf = !item?.folder && !item?.package && (format === 'pdf' ? TO_PDF.has(ext) : format === 'auto' && AUTO_PDF.has(ext))
  if (pdf) {
    try {
      const link = await locate(`${itemUrl(driveId, itemId)}/content?format=pdf`)
      if (!link.startsWith('https://')) throw new Error(t('OneDrive hat keine Download-Adresse geliefert'))
      return { name: `${name.slice(0, dot)}.pdf`, contentType: 'application/pdf', data: await fetchBody(link), convertedFrom: name }
    } catch (e) {
      const status = (e as { status?: number })?.status
      if (format === 'pdf' || status === 401 || status === 403 || status === 404 || status === 429 || status === 503) throw e
    }
  }
  return originalFile(item, fetchBody, Infinity)
}

// ---------- Vorschau in der App ----------

// Größere Dateien zeigt die Vorschau nicht, sie landen ganz im Speicher und gehen per IPC an die Oberfläche
export const PREVIEW_MAX = 100 * 1024 * 1024
export const TEXT_PREVIEW_MAX = 2 * 1024 * 1024

// Was Chromium selbst zeigen kann, mit dem MIME-Typ für den Blob (bestimmt, wie die Oberfläche ihn öffnet)
const SHOWN: Record<string, [DrivePreviewKind, string]> = {
  pdf: ['pdf', 'application/pdf'],
  png: ['image', 'image/png'],
  jpg: ['image', 'image/jpeg'],
  jpeg: ['image', 'image/jpeg'],
  gif: ['image', 'image/gif'],
  webp: ['image', 'image/webp'],
  bmp: ['image', 'image/bmp'],
  avif: ['image', 'image/avif'],
  ico: ['image', 'image/x-icon'],
  svg: ['image', 'image/svg+xml'],
  mp4: ['video', 'video/mp4'],
  m4v: ['video', 'video/mp4'],
  mov: ['video', 'video/quicktime'],
  webm: ['video', 'video/webm'],
  ogv: ['video', 'video/ogg'],
  mp3: ['audio', 'audio/mpeg'],
  m4a: ['audio', 'audio/mp4'],
  aac: ['audio', 'audio/aac'],
  wav: ['audio', 'audio/wav'],
  oga: ['audio', 'audio/ogg'],
  ogg: ['audio', 'audio/ogg'],
  opus: ['audio', 'audio/ogg'],
  flac: ['audio', 'audio/flac']
}

// Als Text, auch HTML und SVG-Quelltext nicht: die Oberfläche zeigt Text nur in <pre>
const TEXT = new Set(
  'txt md markdown csv tsv json xml log yml yaml ini cfg conf toml env properties vtt srt html htm css js mjs cjs ts tsx jsx py rb php java kt swift c h cpp hpp cs go rs sh bash zsh ps1 bat sql r tex'.split(' ')
)

// Graph wandelt diese Formate in PDF um (driveItem content?format=pdf)
const TO_PDF = new Set('doc docx epub eml msg odp ods odt pps ppsx ppt pptx rtf tif tiff xls xlsm xlsx'.split(' '))

export function previewKind(name: string): { kind: DrivePreviewKind; mime: string; convert?: 'pdf' } | null {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  if (SHOWN[ext]) return { kind: SHOWN[ext][0], mime: SHOWN[ext][1] }
  if (TEXT.has(ext)) return { kind: 'text', mime: 'text/plain' }
  if (TO_PDF.has(ext)) return { kind: 'pdf', mime: 'application/pdf', convert: 'pdf' }
  return null
}

export type LoadedPreview = { kind: DrivePreviewKind; name: string; mime: string; data: Uint8Array } | DrivePreviewNone

// Datei für die Vorschau laden. Umgewandelte Dateien nennt Graph per Weiterleitung auf eine vorsignierte
// Adresse: locate liefert sie, ohne ihr mit dem Token zu folgen, fetchBytes lädt dann ohne Token.
export async function previewDriveItem(
  graph: GraphRequest,
  fetchBytes: (url: string) => Promise<Uint8Array>,
  locate: (url: string) => Promise<string>,
  file: DriveRef
): Promise<LoadedPreview> {
  let item: any
  try {
    item = await graph(driveItemAddress(file))
  } catch (e) {
    // Dateien aus anderen Mandanten (etwa von Partnern im Chat) zeigt Graph dem eigenen Konto nicht (403).
    // Die öffnet der Browser mit seiner Anmeldung.
    if ('url' in file && (e as { status?: number })?.status === 403) return { kind: 'none', name: fileNameFromUrl(file.url) ?? t('Datei'), reason: 'browser' }
    throw e
  }
  const name = typeof item?.name === 'string' ? item.name : t('Datei')
  // Ein Link, der doch auf einen Ordner oder ein Notizbuch zeigt, geht wie bisher an den Browser
  if ('url' in file && (item?.folder || item?.package)) return { kind: 'none', name, reason: 'browser' }
  if (item?.folder) throw new ExpectedError(t('Ordner lassen sich nicht herunterladen'))
  const p = item?.package ? null : previewKind(name)
  if (!p) return { kind: 'none', name, reason: 'type' }
  const size = Number(item?.size)
  if (size > (p.kind === 'text' ? TEXT_PREVIEW_MAX : PREVIEW_MAX)) return { kind: 'none', name, reason: 'size' }
  if (p.convert) {
    // Umwandeln geht nur über die Bibliothek der Datei, auch wenn sie über ihre Adresse kam
    const driveId = 'url' in file ? item?.parentReference?.driveId : file.driveId
    const itemId = 'url' in file ? item?.id : file.itemId
    if (typeof driveId !== 'string' || typeof itemId !== 'string') return { kind: 'none', name, reason: 'convert' }
    let link: string
    try {
      link = await locate(`${itemUrl(driveId, itemId)}/content?format=${p.convert}`)
    } catch (e) {
      // Manche Mandanten sperren das Herunterladen von Office-Dateien (403), Office im Browser zeigt sie trotzdem.
      // Fehlende Rechte oder gelöschte Datei melden, sonst kann Graph diese Datei nicht umwandeln.
      const status = (e as { status?: number })?.status
      if ('url' in file && status === 403) return { kind: 'none', name, reason: 'browser' }
      if (status === 401 || status === 403 || status === 404 || status === 429 || status === 503) throw e
      return { kind: 'none', name, reason: 'convert' }
    }
    if (!link.startsWith('https://')) return { kind: 'none', name, reason: 'convert' }
    return { kind: p.kind, name, mime: p.mime, data: await fetchBytes(link) }
  }
  const link = item?.['@microsoft.graph.downloadUrl']
  if (typeof link !== 'string' || !link.startsWith('https://')) throw new Error(t('OneDrive hat keine Download-Adresse geliefert'))
  return { kind: p.kind, name, mime: p.mime, data: await fetchBytes(link) }
}

// Scheitert eine Datei, sind die davor schon oben. Der Fehler sagt, wie viele.
export class PartialUpload extends Error {
  readonly done: number
  readonly reason: unknown
  constructor(done: number, reason: unknown) {
    super(reason instanceof Error ? reason.message : String(reason))
    this.done = done
    this.reason = reason
  }
}

export async function uploadToFolder(
  graph: GraphRequest,
  session: SessionRequest,
  folder: { driveId: string; itemId: string },
  files: { name: string; data: Uint8Array }[]
): Promise<number> {
  let done = 0
  for (const f of files) {
    try {
      await uploadDriveFile(graph, session, { driveId: folder.driveId, folderId: folder.itemId }, f.name, f.data, false)
    } catch (e) {
      throw done ? new PartialUpload(done, e) : e
    }
    done++
  }
  return done
}

// Neuer Ordner. Gibt es den Namen schon, hängt OneDrive eine Nummer an.
export async function createFolder(graph: GraphRequest, folder: { driveId: string; itemId: string }, name: string): Promise<DriveEntry> {
  const clean = driveFileName(name)
  const res = await graph(`${itemUrl(folder.driveId, folder.itemId)}/children`, {
    method: 'POST',
    body: { name: clean, folder: {}, '@microsoft.graph.conflictBehavior': 'rename' }
  })
  const entry = toEntry(res)
  if (!entry) throw new Error(t('OneDrive hat den neuen Ordner nicht bestätigt'))
  return entry
}
