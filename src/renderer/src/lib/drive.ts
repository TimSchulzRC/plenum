// Hilfen für die Dateiliste (OneDrive, SharePoint), ohne React, damit die Tests sie laden können.
import type { DriveEntry, DriveLocation, DrivePage } from '@shared/types'

// Ein Schritt im Pfad: Ort und angezeigter Name. Liste (Brotkrumen) und Baum der Seitenleiste nutzen ihn.
export type Crumb = { loc: DriveLocation; name: string }

// Zuletzt geladene Seiten je Ort: Zurück und erneutes Öffnen zeigen sofort etwas. Liste und Baum teilen sie,
// der Baum hört mit, damit neue oder gelöschte Ordner auch dort erscheinen.
const pages = new Map<string, DrivePage>()
const listeners = new Set<(key: string, page: DrivePage) => void>()

export function cachedPage(key: string): DrivePage | undefined {
  return pages.get(key)
}

export function storePage(key: string, page: DrivePage): void {
  pages.set(key, page)
  for (const l of listeners) l(key, page)
}

export function onPageStored(l: (key: string, page: DrivePage) => void): () => void {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

// Orte, die Unterordner haben können und deshalb im Baum aufklappen
export function expandable(loc: DriveLocation): boolean {
  return loc.kind === 'my' || loc.kind === 'group' || loc.kind === 'site' || loc.kind === 'folder'
}

// Unterordner einer Seite als Schritte für den Baum, sortiert wie die Liste. Bibliotheken einer Website
// sind Ordner mit der ID 'root'.
export function childFolders(items: DriveEntry[], collator: Intl.Collator): Crumb[] {
  return sortEntries(
    items.filter((e) => e.folder),
    collator
  ).map((e) => ({ loc: { kind: 'folder', driveId: e.driveId, itemId: e.id }, name: e.name }))
}

// Wie weit der Baum einem Pfad folgt: Alle Schritte vor dem letzten klappen auf, wenn der Pfad an einem
// Ort beginnt, den der Baum zeigt (nicht bei Suche, „Zuletzt verwendet“ oder „Für mich freigegeben“).
export function ancestorKeys(accountId: string, path: Crumb[]): string[] {
  if (!path.length || !expandable(path[0].loc)) return []
  return path.slice(0, -1).map((c) => driveKey(accountId, c.loc))
}

export function driveKey(accountId: string, loc: DriveLocation): string {
  switch (loc.kind) {
    case 'folder':
      return `${accountId}|folder|${loc.driveId}|${loc.itemId}`
    case 'channel':
      return `${accountId}|channel|${loc.channelId}`
    case 'group':
      return `${accountId}|group|${loc.groupId}`
    case 'site':
      return `${accountId}|site|${loc.siteId}`
    case 'search':
      return `${accountId}|search|${loc.query}`
    default:
      return `${accountId}|${loc.kind}`
  }
}

// Ordnerinhalte sortiert die Liste selbst. „Zuletzt verwendet“ und Suche behalten die Reihenfolge von Graph,
// „Für mich freigegeben“ ebenso (neueste Freigabe zuerst).
export function sortedLocation(loc: DriveLocation): boolean {
  return loc.kind === 'my' || loc.kind === 'folder' || loc.kind === 'channel' || loc.kind === 'group' || loc.kind === 'site'
}

// Ordner zuerst, dann nach Namen wie im Finder (Zahlen nach ihrem Wert)
export function sortEntries(items: DriveEntry[], collator: Intl.Collator): DriveEntry[] {
  return [...items].sort((a, b) => (a.folder === b.folder ? collator.compare(a.name, b.name) : a.folder ? -1 : 1))
}
