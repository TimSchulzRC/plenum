import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changesSince, channelOf, checksumFor, compareVersions, pickUpdate, releaseChangeItems, type GithubRelease } from '../src/main/update/releases.ts'

function release(tag: string, opts: { prerelease?: boolean; draft?: boolean; arches?: string[]; patch?: boolean; linux?: string[]; body?: string } = {}): GithubRelease {
  const version = tag.replace(/^v/, '')
  return {
    tag_name: tag,
    html_url: `https://github.com/TimSchulzRC/plenum/releases/tag/${tag}`,
    draft: opts.draft ?? false,
    prerelease: opts.prerelease ?? version.includes('-'),
    body: opts.body,
    assets: [
      ...(opts.arches ?? ['arm64', 'x64']).map((arch) => ({
        name: `Plenum-${version}-mac-${arch}.zip`,
        browser_download_url: `https://example.invalid/${version}-${arch}.zip`,
        size: 1
      })),
      ...(opts.patch ? (opts.arches ?? ['arm64', 'x64']) : []).map((arch) => ({
        name: `Plenum-${version}-mac-${arch}-patch.zip`,
        browser_download_url: `https://example.invalid/${version}-${arch}-patch.zip`,
        size: 1
      })),
      ...(opts.linux ?? []).map((arch) => ({
        name: `Plenum-${version}-linux-${arch}.AppImage`,
        browser_download_url: `https://example.invalid/${version}-${arch}.AppImage`,
        size: 1
      })),
      { name: 'SHA256SUMS.txt', browser_download_url: 'https://example.invalid/sums', size: 1 }
    ]
  }
}

test('compareVersions sortiert Nightlies und Stable-Releases nach SemVer', () => {
  const sorted = [
    '0.1.1-nightly.20261119.1',
    '0.1.0',
    '0.1.0-nightly.20261118.12',
    '0.1.0-nightly.20261118.4',
    '0.2.0',
    '0.1.0-nightly.20261119.2'
  ].sort(compareVersions)
  assert.deepEqual(sorted, [
    '0.1.0-nightly.20261118.4',
    '0.1.0-nightly.20261118.12',
    '0.1.0-nightly.20261119.2',
    '0.1.0',
    '0.1.1-nightly.20261119.1',
    '0.2.0'
  ])
  assert.equal(compareVersions('v1.2.3', '1.2.3'), 0)
})

test('channelOf erkennt den Kanal an der Version', () => {
  assert.equal(channelOf('0.1.0-nightly.20261118.1'), 'nightly')
  assert.equal(channelOf('0.1.0'), 'stable')
})

test('Nightly-Installation bekommt den neuesten Nightly', () => {
  const releases = [release('v0.1.0-nightly.20261118.1'), release('v0.1.0-nightly.20261119.3'), release('v0.1.0-nightly.20261119.2')]
  const c = pickUpdate(releases, '0.1.0-nightly.20261118.1', 'arm64')
  assert.equal(c?.version, '0.1.0-nightly.20261119.3')
  assert.equal(c?.zip.name, 'Plenum-0.1.0-nightly.20261119.3-mac-arm64.zip')
  assert.equal(c?.checksums?.name, 'SHA256SUMS.txt')
})

test('Nightly-Installation wechselt auf einen neueren Stable-Release', () => {
  const c = pickUpdate([release('v0.1.0'), release('v0.1.0-nightly.20261119.3')], '0.1.0-nightly.20261119.3', 'x64')
  assert.equal(c?.version, '0.1.0')
})

test('Stable-Installation ignoriert Nightlies', () => {
  const releases = [release('v0.1.1-nightly.20261120.9'), release('v0.1.0')]
  assert.equal(pickUpdate(releases, '0.1.0', 'arm64'), null)
  assert.equal(pickUpdate([...releases, release('v0.1.1')], '0.1.0', 'arm64')?.version, '0.1.1')
})

test('ohne ZIP für die eigene Architektur, als Entwurf oder bei gleicher Version gibt es kein Update', () => {
  assert.equal(pickUpdate([release('v0.1.0-nightly.20261119.3', { arches: ['x64'] })], '0.1.0-nightly.20261118.1', 'arm64'), null)
  assert.equal(pickUpdate([release('v0.1.0-nightly.20261119.3', { draft: true })], '0.1.0-nightly.20261118.1', 'arm64'), null)
  assert.equal(pickUpdate([release('v0.1.0-nightly.20261118.1')], '0.1.0-nightly.20261118.1', 'arm64'), null)
})

test('Patch-ZIP wird mitgeliefert, wenn der Release eines für die eigene Architektur hat', () => {
  const withPatch = pickUpdate([release('v0.1.0-nightly.20261119.3', { patch: true })], '0.1.0-nightly.20261118.1', 'arm64')
  assert.equal(withPatch?.patch?.name, 'Plenum-0.1.0-nightly.20261119.3-mac-arm64-patch.zip')
  assert.equal(withPatch?.zip.name, 'Plenum-0.1.0-nightly.20261119.3-mac-arm64.zip')
  assert.equal(pickUpdate([release('v0.1.0-nightly.20261119.3')], '0.1.0-nightly.20261118.1', 'arm64')?.patch, null)
})

test('Linux nimmt die AppImage der eigenen Architektur, nie die Mac-ZIP', () => {
  const both = release('v0.1.0-nightly.20261119.3', { patch: true, linux: ['x86_64', 'arm64'] })
  const x64 = pickUpdate([both], '0.1.0-nightly.20261118.1', 'x64', 'linux')
  assert.equal(x64?.zip.name, 'Plenum-0.1.0-nightly.20261119.3-linux-x86_64.AppImage')
  assert.equal(x64?.patch, null)
  assert.equal(pickUpdate([both], '0.1.0-nightly.20261118.1', 'arm64', 'linux')?.zip.name, 'Plenum-0.1.0-nightly.20261119.3-linux-arm64.AppImage')
  // Release nur mit Mac-Dateien: Linux sieht kein Update
  assert.equal(pickUpdate([release('v0.1.0-nightly.20261119.3')], '0.1.0-nightly.20261118.1', 'x64', 'linux'), null)
  // Der Mac bleibt bei seiner ZIP
  assert.equal(pickUpdate([both], '0.1.0-nightly.20261118.1', 'x64', 'darwin')?.zip.name, 'Plenum-0.1.0-nightly.20261119.3-mac-x64.zip')
})

test('Tags, die keine Version sind, werden übersprungen', () => {
  assert.equal(pickUpdate([{ ...release('v0.1.0-nightly.20261119.3'), tag_name: 'update-feed' }], '0.1.0-nightly.20261118.1', 'arm64'), null)
})

test('checksumFor liest SHA256SUMS.txt', () => {
  const hash = 'a'.repeat(64)
  const sums = `${'b'.repeat(64)}  Plenum-1.0.0-mac-x64.zip\n${hash}  Plenum-1.0.0-mac-arm64.zip\n`
  assert.equal(checksumFor(sums, 'Plenum-1.0.0-mac-arm64.zip'), hash)
  assert.equal(checksumFor(sums, 'fehlt.zip'), null)
})

const notes = (since: string, ...items: string[]) =>
  [
    'Automatischer Nightly-Build aus `abc`.',
    '',
    '## Installation',
    '',
    '1. Passende Datei laden.',
    '- kein Änderungspunkt',
    '',
    `## Änderungen seit ${since}`,
    '',
    ...items.map((i) => `- ${i}`),
    '',
    `**Alle Änderungen**: https://example.invalid/compare/${since}`
  ].join('\n')

test('releaseChangeItems liest nur den Abschnitt Änderungen, ohne Hash und PR-Nummer', () => {
  const body = notes('v0.1.0', 'Kalender: Teilnehmer nachladen (d1f0551)', 'Mail attachments open on click (#103)', 'Bump x (#2) (abcdef123456)')
  assert.deepEqual(releaseChangeItems(body), ['Kalender: Teilnehmer nachladen', 'Mail attachments open on click', 'Bump x'])
  assert.deepEqual(releaseChangeItems('## Änderungen\r\n\r\nErster Release in diesem Kanal.'), [])
  assert.deepEqual(releaseChangeItems(null), [])
})

test('changesSince sammelt alle übersprungenen Releases bis zum Update, neueste zuerst', () => {
  const releases = [
    release('v0.1.0-nightly.20261118.4', { body: notes('a', 'schon installiert') }),
    release('v0.1.0-nightly.20261119.5', { body: notes('b', 'Erste Neuerung', 'Doppelt') }),
    release('v0.1.0-nightly.20261120.6', { body: notes('c', 'Zweite Neuerung', 'Doppelt') }),
    release('v0.1.0-nightly.20261121.7', { body: notes('d', 'Ohne Ziel') }),
    release('v0.1.0-nightly.20261120.9', { draft: true, body: notes('e', 'Entwurf') })
  ]
  assert.deepEqual(changesSince(releases, '0.1.0-nightly.20261118.4', '0.1.0-nightly.20261120.6'), [
    { version: '0.1.0-nightly.20261120.6', items: ['Zweite Neuerung', 'Doppelt'] },
    { version: '0.1.0-nightly.20261119.5', items: ['Erste Neuerung'] }
  ])
})

test('changesSince zeigt Stable-Installationen keine Nightlies', () => {
  const releases = [release('v0.2.0-nightly.20261119.5', { body: notes('a', 'Nightly') }), release('v0.2.0', { body: notes('b', 'Stable') })]
  assert.deepEqual(changesSince(releases, '0.1.0', '0.2.0'), [{ version: '0.2.0', items: ['Stable'] }])
})
