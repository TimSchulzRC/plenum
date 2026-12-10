// Baut die Hilfsprozesse mit Apple Foundation Models nach out/native: Signaturen
// (native/mail-signatures.swift) und Mitschriften von Anrufen (native/call-notes.swift). Braucht macOS
// mit Xcode 26 oder neuer (FoundationModels), sonst übersprungen. Die App erkennt Signaturen dann nur
// mit Regeln und bietet keine Mitschrift an. Läuft vor electron-builder und `pnpm run dev`.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'out', 'native')
const HELPERS = ['mail-signatures', 'call-notes']
mkdirSync(outDir, { recursive: true })

const skip = (why) => {
  console.log(`[native] Hilfsprozesse übersprungen: ${why}`)
  process.exit(0)
}

if (process.platform !== 'darwin') skip('kein macOS')

let sdk
try {
  sdk = execFileSync('xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { encoding: 'utf8' }).trim()
} catch {
  skip('kein Xcode')
}
if (!existsSync(join(sdk, 'System/Library/Frameworks/FoundationModels.framework'))) skip('SDK ohne FoundationModels (Xcode 26 oder neuer nötig)')

for (const name of HELPERS) {
  const src = join(root, 'native', `${name}.swift`)
  const out = join(outDir, name)
  if (existsSync(out) && statSync(out).mtimeMs >= statSync(src).mtimeMs) {
    console.log(`[native] ${name} schon aktuell`)
    continue
  }
  try {
    // Nur arm64: Apple Intelligence gibt es nicht auf Intel-Macs
    execFileSync('xcrun', ['--sdk', 'macosx', 'swiftc', '-O', '-parse-as-library', '-target', 'arm64-apple-macos26.0', src, '-o', out], { stdio: 'inherit' })
    console.log(`[native] ${out}`)
  } catch (e) {
    console.warn(`[native] ${name} nicht gebaut: ${e.message}`)
  }
}
