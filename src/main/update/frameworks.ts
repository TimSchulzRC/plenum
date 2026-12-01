import { execFile } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

// cdhash (hex), den die Signatur eines Bundles für verschachtelten Code festhält, aus
// Contents/_CodeSignature/CodeResources im XML-Format. `path` ist relativ zu Contents,
// z. B. "Frameworks/Electron Framework.framework".
export function sealedCdhash(codeResources: string, path: string): string | null {
  const key = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(`<key>${key}</key>\\s*<dict>\\s*<key>cdhash</key>\\s*<data>([^<]*)</data>`).exec(codeResources)
  return m ? Buffer.from(m[1].replace(/\s/g, ''), 'base64').toString('hex') : null
}

// Bei einer Signatur mit Zertifikat prüft codesign verschachtelten Code nur gegen dessen
// Requirement (Bundle-ID und Zertifikat). Ein Framework aus einer älteren Electron-Version
// bestünde die Prüfung also auch. Deshalb muss jedes übernommene Framework genau den cdhash
// haben, den das neue Bundle in seiner Signatur festhält.
export async function frameworksMatchSeal(bundle: string): Promise<boolean> {
  const { stdout: seal } = await execFileAsync('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', join(bundle, 'Contents', '_CodeSignature', 'CodeResources')], {
    maxBuffer: 64 * 1024 * 1024
  })
  const frameworks = join(bundle, 'Contents', 'Frameworks')
  for (const name of readdirSync(frameworks).filter((n) => n.endsWith('.framework'))) {
    const expected = sealedCdhash(seal, `Frameworks/${name}`)
    const { stderr } = await execFileAsync('/usr/bin/codesign', ['-d', '-vvv', join(frameworks, name)])
    // CDHash= steht erst ab -vvv in der Ausgabe.
    const actual = /^CDHash=([0-9a-f]+)$/m.exec(stderr)?.[1]
    if (!expected || expected !== actual) return false
  }
  return true
}
