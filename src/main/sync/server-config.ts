// Adresse des Plenum-Servers. Eingebaut beim Bauen (electron.vite.config.ts), ungepackt zum Testen
// auch aus PLENUM_SERVER_URL und PLENUM_SERVER_SITE_URL zur Laufzeit.
import { siteUrlFor, type ServerEndpoints } from './server-auth'

declare const __PLENUM_SERVER_URL__: string
declare const __PLENUM_SERVER_SITE_URL__: string

export function serverEndpoints(env: NodeJS.ProcessEnv, packaged: boolean): ServerEndpoints | null {
  const built = typeof __PLENUM_SERVER_URL__ === 'string' ? __PLENUM_SERVER_URL__.trim() : ''
  const builtSite = typeof __PLENUM_SERVER_SITE_URL__ === 'string' ? __PLENUM_SERVER_SITE_URL__.trim() : ''
  const url = (!packaged && env.PLENUM_SERVER_URL?.trim()) || built
  if (!url) return null
  const site = (!packaged && env.PLENUM_SERVER_SITE_URL?.trim()) || (url === built ? builtSite : '') || siteUrlFor(url)
  if (!site) return null
  return { url: url.replace(/\/+$/, ''), siteUrl: site.replace(/\/+$/, '') }
}
