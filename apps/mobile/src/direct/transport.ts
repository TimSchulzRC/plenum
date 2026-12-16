// Netzweg der stillen Anmeldung (AuthTransport in silent-auth.ts): /authorize in der unsichtbaren WebView mit
// den Anmelde-Cookies, der Token-Endpunkt über fetch mit dem Origin der Redirect-URI. Ohne diesen Origin löst
// Entra ID Codes und Refresh-Tokens einer Single-Page-App nicht ein.
import type { AuthTransport } from '@main/engine/silent-auth'
import { authorizeSilently } from './web-auth'

export const transport: AuthTransport = {
  authorize: (url, redirectUri) => authorizeSilently(url, redirectUri),
  token: async (url, body, origin) => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin }, body, credentials: 'omit' })
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
    return { status: res.status, json }
  }
}
