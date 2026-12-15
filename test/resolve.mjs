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

export async function resolve(specifier, context, next) {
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
