// Versionsvergleich und Auswahl des passenden GitHub-Releases für den Updater.
// Ohne Electron-Abhängigkeiten, damit `pnpm test` die Logik direkt prüfen kann.
import type { ReleaseChanges } from '@shared/types'
import { t } from '@shared/i18n'

export type UpdateChannel = 'nightly' | 'stable'

export interface GithubAsset {
  name: string
  browser_download_url: string
  size: number
}

export interface GithubRelease {
  tag_name: string
  html_url: string
  draft: boolean
  prerelease: boolean
  body?: string | null
  assets: GithubAsset[]
}

export interface UpdateCandidate {
  version: string
  releaseUrl: string
  // Mac: ZIP mit dem App-Bundle, Linux: die AppImage
  zip: GithubAsset
  // App ohne Electron-Frameworks. Der Updater ergänzt sie aus der installierten App.
  patch: GithubAsset | null
  checksums: GithubAsset | null
}

interface ParsedVersion {
  core: [number, number, number]
  pre: string[]
}

function parseVersion(raw: string): ParsedVersion | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw.trim())
  if (!m) return null
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] }
}

export function isValidVersion(raw: string): boolean {
  return parseVersion(raw) !== null
}

// Vergleich nach SemVer 2.0: 0.1.0-nightly.20261118.4 < 0.1.0-nightly.20261118.12 < 0.1.0 < 0.1.1-nightly.20261119.1
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa) throw new Error(t('Ungültige Version: {version}', { version: a }))
  if (!pb) throw new Error(t('Ungültige Version: {version}', { version: b }))
  for (let i = 0; i < 3; i++) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i] < pb.core[i] ? -1 : 1
  }
  if (pa.pre.length === 0 || pb.pre.length === 0) {
    if (pa.pre.length === pb.pre.length) return 0
    return pa.pre.length === 0 ? 1 : -1
  }
  const n = Math.max(pa.pre.length, pb.pre.length)
  for (let i = 0; i < n; i++) {
    const x = pa.pre[i]
    const y = pb.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xNum = /^\d+$/.test(x)
    const yNum = /^\d+$/.test(y)
    if (xNum && yNum) {
      if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

// Nightly-Installationen bekommen Nightlies und Stable-Releases, Stable-Installationen nur Stable-Releases.
export function channelOf(version: string): UpdateChannel {
  return /-nightly\./.test(version) ? 'nightly' : 'stable'
}

// Installationen von vor der Umbenennung suchen nach „Teams-Everywhere-…“. Der Release-Workflow
// lädt deshalb jede ZIP zusätzlich unter dem alten Namen hoch (.github/workflows/release.yml).
export function zipAssetName(version: string, arch: string): string {
  return `Plenum-${version}-mac-${arch}.zip`
}

export function patchAssetName(version: string, arch: string): string {
  return `Plenum-${version}-mac-${arch}-patch.zip`
}

// AppImage für Linux. electron-builder nennt x64 dort x86_64, wie die meisten Linux-Downloads.
export function appImageAssetName(version: string, arch: string): string {
  return `Plenum-${version}-linux-${arch === 'x64' ? 'x86_64' : arch}.AppImage`
}

// Release passt zum Kanal der Installation: Stable-Installationen nehmen keine Vorabversionen.
function fitsChannel(r: GithubRelease, version: string, channel: UpdateChannel): boolean {
  return channelOf(version) === 'nightly' ? channel === 'nightly' : !r.prerelease
}

// platform wie process.platform: Auf dem Mac die ZIP (und das Patch-ZIP), unter Linux die AppImage
export function pickUpdate(releases: GithubRelease[], currentVersion: string, arch: string, platform = 'darwin'): UpdateCandidate | null {
  const linux = platform === 'linux'
  const channel = channelOf(currentVersion)
  let best: UpdateCandidate | null = null
  for (const r of releases) {
    if (r.draft) continue
    const version = r.tag_name.replace(/^v/, '')
    if (!isValidVersion(version)) continue
    if (!fitsChannel(r, version, channel)) continue
    if (compareVersions(version, currentVersion) <= 0) continue
    if (best && compareVersions(version, best.version) <= 0) continue
    const zip = r.assets.find((a) => a.name === (linux ? appImageAssetName(version, arch) : zipAssetName(version, arch)))
    if (!zip) continue
    const patch = linux ? null : (r.assets.find((a) => a.name === patchAssetName(version, arch)) ?? null)
    best = { version, releaseUrl: r.html_url, zip, patch, checksums: r.assets.find((a) => a.name === 'SHA256SUMS.txt') ?? null }
  }
  return best
}

// Liest die erwartete Prüfsumme einer Datei aus SHA256SUMS.txt (Format von `shasum -a 256`).
export function checksumFor(sums: string, fileName: string): string | null {
  for (const line of sums.split('\n')) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim())
    if (m && m[2] === fileName) return m[1].toLowerCase()
  }
  return null
}

// Punkte unter „## Änderungen …“ in den Release-Notes (.github/workflows/release.yml).
// Commit-Hash und PR-Nummer am Ende fallen weg, sie sagen in der App niemandem etwas.
export function releaseChangeItems(body: string | null | undefined): string[] {
  const items: string[] = []
  let inside = false
  for (const raw of (body ?? '').split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('#')) {
      inside = /^##\s+(Änderungen|Changes)\b/i.test(line)
      continue
    }
    if (!inside) continue
    const m = /^[-*]\s+(.+)$/.exec(line)
    if (!m) continue
    const text = m[1].replace(/(\s+\((#\d+|[0-9a-f]{7,40})\))+$/i, '').trim()
    if (text) items.push(text)
  }
  return items
}

// Änderungen aller Releases nach der installierten Version bis einschließlich `targetVersion`,
// neueste zuerst. Wer mehrere Nightlies übersprungen hat, sieht so alles, was dazukommt.
// Ein Punkt, der schon in einem neueren Release steht, erscheint nur dort.
export function changesSince(releases: GithubRelease[], currentVersion: string, targetVersion: string): ReleaseChanges[] {
  const channel = channelOf(currentVersion)
  const picked = releases
    .filter((r) => !r.draft)
    .map((r) => ({ r, version: r.tag_name.replace(/^v/, '') }))
    .filter(({ r, version }) => isValidVersion(version) && fitsChannel(r, version, channel))
    .filter(({ version }) => compareVersions(version, currentVersion) > 0 && compareVersions(version, targetVersion) <= 0)
    .sort((a, b) => compareVersions(b.version, a.version))
  const seen = new Set<string>()
  const out: ReleaseChanges[] = []
  for (const { r, version } of picked) {
    const items = releaseChangeItems(r.body).filter((item) => !seen.has(item))
    for (const item of items) seen.add(item)
    if (items.length) out.push({ version, items })
  }
  return out
}
