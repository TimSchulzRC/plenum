// Hilfen für die Dateiliste (OneDrive, SharePoint), ohne React, damit die Tests sie laden können.
import type { DriveEntry, DriveLocation } from '@shared/types'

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
