// Neues Konto: Anmeldung im Fenster mit Kontoauswahl, damit auch ein zweites Konto geht, wenn schon eins
// angemeldet ist. Der Code dient nur dazu, zu erfahren, wer sich angemeldet hat (Adresse, Mandant). Die
// Tokens holt danach SilentAuth still mit login_hint aus derselben Anmeldung (Cookies der WebView).
import { authorizeUrl, parseAuthRedirect, pkcePair, scopeFor, TEAMS_WEB_CLIENT_ID, TEAMS_WEB_REDIRECT_URIS, tokenUrl } from '@main/engine/silent-auth'
import { SPACES_AUDIENCE } from '@main/engine/teams-auth'
import { decodeJwt } from '@main/engine/tokens'
import { ORGANIZATIONS } from '@main/own-tokens'
import { authCrypto } from './crypto'
import { transport } from './transport'
import { authorizeInteractively } from './web-auth'

export interface Identity {
  upn: string
  tenantId: string
  oid: string
  displayName?: string
}

export class SignInError extends Error {}

// undefined: abgebrochen
export async function identify(): Promise<Identity | undefined> {
  const redirectUri = TEAMS_WEB_REDIRECT_URIS[0]
  const { verifier, challenge } = pkcePair(authCrypto)
  const state = authCrypto.randomUUID()
  const url = new URL(authorizeUrl({ tenant: ORGANIZATIONS, clientId: TEAMS_WEB_CLIENT_ID, redirectUri, audience: SPACES_AUDIENCE, challenge, state, nonce: authCrypto.randomUUID(), interactive: true }))
  url.searchParams.set('prompt', 'select_account')
  const location = await authorizeInteractively(url.toString(), redirectUri)
  if (!location) return undefined
  const r = parseAuthRedirect(location, redirectUri, state)
  if (!r || 'error' in r) throw new SignInError(r ? (r.aadsts ?? r.error) : 'redirect')
  const body = new URLSearchParams({ client_id: TEAMS_WEB_CLIENT_ID, grant_type: 'authorization_code', code: r.code, redirect_uri: redirectUri, code_verifier: verifier, scope: scopeFor(SPACES_AUDIENCE) })
  const res = await transport.token(tokenUrl(ORGANIZATIONS), body.toString(), new URL(redirectUri).origin)
  const access = typeof res.json.access_token === 'string' ? res.json.access_token : undefined
  const me = access ? decodeJwt(access) : null
  if (!me?.upn || !me.tid || !me.oid) throw new SignInError(typeof res.json.error === 'string' ? res.json.error : `HTTP ${res.status}`)
  return { upn: me.upn, tenantId: me.tid, oid: me.oid, displayName: me.name }
}
