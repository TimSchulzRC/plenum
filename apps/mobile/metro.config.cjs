// Die App nutzt Code der Electron-App direkt aus den Quellen: src/shared (@shared/*), die erzeugte
// Convex-API (@convex/*) und den Teil des Hauptprozesses ohne Electron und Node (@main/*, für die direkte
// Anmeldung bei Microsoft, geprüft von test/portable-core.test.ts). Was diese Dateien von npm importieren, kommt aus den Paketen dieser App,
// damit es React, Convex & Co. nur einmal gibt, auch wenn die Wurzel eigene Versionen hat.
const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)
const root = path.resolve(__dirname, '../..')
const shared = path.join(root, 'src/shared')
const convex = path.join(root, 'convex')
const main = path.join(root, 'src/main')
const entry = path.join(__dirname, 'index.ts')
const escape = (p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Expo beobachtet bei einem Workspace die ganze Wurzel. Bauergebnisse der Electron-App gehören nicht dazu.
config.resolver.blockList = [
  ...[].concat(config.resolver.blockList ?? []),
  ...['out', 'release', 'dist', 'native', '.t3', 'apps/mobile/ios', 'apps/mobile/dist'].map((d) => new RegExp(`^${escape(path.join(root, d))}[/\\\\]`))
]

config.resolver.resolveRequest = (context, name, platform) => {
  if (name.startsWith('@shared/')) return context.resolveRequest({ ...context, originModulePath: entry }, path.join(shared, name.slice(8)), platform)
  if (name.startsWith('@convex/')) return context.resolveRequest({ ...context, originModulePath: entry }, path.join(convex, name.slice(8)), platform)
  if (name.startsWith('@main/')) return context.resolveRequest({ ...context, originModulePath: entry }, path.join(main, name.slice(6)), platform)
  const bare = !name.startsWith('.') && !name.startsWith('/')
  const outside = [shared, convex, main].some((dir) => context.originModulePath.startsWith(dir + path.sep))
  if (bare && outside) return context.resolveRequest({ ...context, originModulePath: entry }, name, platform)
  return context.resolveRequest(context, name, platform)
}

module.exports = config
