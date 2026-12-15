// Einstieg für den Befehl „plenum“ des Headless-Clients (server-cli.ts), gebaut als out/cli/cli.js (electron.vite.config.ts).
// Der Befehl aus scripts/install-headless.sh und .ps1 ruft ihn mit ELECTRON_RUN_AS_NODE=1 auf, also ohne Chromium.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defaultCliEnv, runCli } from './server-cli'
import { appVariant } from './variant'

function variant() {
  try {
    const pkg = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')) as { version?: string }
    return appVariant(__dirname.includes('app.asar'), pkg.version ?? '')
  } catch {
    return appVariant(false, '')
  }
}

runCli(process.argv.slice(2), defaultCliEnv(variant())).then(
  (code) => process.exit(code),
  (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`)
    process.exit(1)
  }
)
