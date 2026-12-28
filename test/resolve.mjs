import { existsSync, statSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = new URL('../', import.meta.url)
const ALIASES = { '@shared/': 'src/shared/', '@/': 'src/renderer/src/' }

function candidate(url) {
  const path = fileURLToPath(url)
  if (existsSync(path) && statSync(path).isFile()) return url
  for (const ext of ['.ts', '.tsx', '/index.ts', '.js']) if (existsSync(path + ext)) return pathToFileURL(path + ext).href
  return undefined
}

// Die .ts-Quellen und die erzeugte Convex-API sind ES-Module. Ohne "type" in package.json müsste
// Node das je Datei erraten und warnt dabei (MODULE_TYPELESS_PACKAGE_JSON). Das Format steht deshalb hier fest.
const generated = new URL('convex/_generated/', root).href

export function resolve(specifier, context, next) {
  const result = find(specifier, context, next)
  if (result.format || !result.url.startsWith('file:')) return result
  if (/\.tsx?$/.test(result.url)) return { ...result, format: 'module-typescript' }
  if (result.url.startsWith(generated) && result.url.endsWith('.js')) return { ...result, format: 'module' }
  return result
}

function find(specifier, context, next) {
  // Pakete lösen ihre Pfade selbst auf, auch per require().
  if (context.parentURL?.includes('/node_modules/')) return next(specifier, context)
  for (const [alias, dir] of Object.entries(ALIASES)) {
    if (specifier.startsWith(alias)) {
      const found = candidate(new URL(dir + specifier.slice(alias.length), root).href)
      if (found) return next(found, context)
    }
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
    const found = candidate(new URL(specifier, context.parentURL).href)
    if (found) return next(found, context)
  }
  return next(specifier, context)
}
