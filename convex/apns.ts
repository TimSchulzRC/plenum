'use node'
// Versand der Mitteilungen an Apple (APNs, HTTP/2 mit Anmelde-Token). Läuft in Node, weil fetch in der
// Convex-Laufzeit kein HTTP/2 spricht und ES256 hier am einfachsten mit node:crypto geht.
//
// Umgebungsvariablen des Deployments (docs/mobile.md):
// - APNS_KEY_ID, APNS_TEAM_ID: Schlüssel-ID und Team-ID aus dem Apple-Developer-Konto
// - APNS_PRIVATE_KEY: Inhalt der .p8-Datei (mit oder ohne Kopf- und Fußzeile)
// Ohne sie verschickt der Server nichts und schreibt das einmal je Lauf ins Log.
import { createPrivateKey, sign } from 'node:crypto'
import { connect, type ClientHttp2Session } from 'node:http2'
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import { action, type ActionCtx } from './_generated/server'
import { APNS_JWT_REFRESH_MS, MAX_EVENTS, apnsHost, apnsPayload, collapseId, jwtSigningInput, tokenGone } from './pushLib'
import { pushEvent } from './pushValidators'
import type { PushEvent } from '../src/shared/phone/push'

interface ApnsConfig {
  keyId: string
  teamId: string
  key: string
}

function config(): ApnsConfig | null {
  const keyId = process.env.APNS_KEY_ID?.trim()
  const teamId = process.env.APNS_TEAM_ID?.trim()
  const raw = process.env.APNS_PRIVATE_KEY?.trim()
  if (!keyId || !teamId || !raw) return null
  const body = raw.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  return { keyId, teamId, key: `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g)?.join('\n')}\n-----END PRIVATE KEY-----\n` }
}

async function jwt(ctx: ActionCtx, cfg: ApnsConfig): Promise<string> {
  const cached = await ctx.runQuery(internal.push.apnsJwt, {})
  const now = Date.now()
  if (cached && cached.keyId === cfg.keyId && now - cached.issuedAt < APNS_JWT_REFRESH_MS) return cached.jwt
  const iat = Math.floor(now / 1000)
  const input = jwtSigningInput(cfg.keyId, cfg.teamId, iat)
  const signature = sign('sha256', Buffer.from(input), { key: createPrivateKey(cfg.key), dsaEncoding: 'ieee-p1363' })
  const token = `${input}.${signature.toString('base64url')}`
  await ctx.runMutation(internal.push.saveApnsJwt, { keyId: cfg.keyId, jwt: token, issuedAt: now })
  return token
}

function post(session: ClientHttp2Session, path: string, headers: Record<string, string>, body: string): Promise<{ status: number; reason?: string }> {
  return new Promise((resolve, reject) => {
    const req = session.request({ ':method': 'POST', ':path': path, ...headers })
    let status = 0
    let data = ''
    req.setEncoding('utf8')
    req.on('response', (h) => (status = Number(h[':status'] ?? 0)))
    req.on('data', (chunk: string) => (data += chunk))
    req.on('end', () => {
      let reason: string | undefined
      try {
        reason = data ? (JSON.parse(data) as { reason?: string }).reason : undefined
      } catch {
        reason = undefined
      }
      resolve({ status, reason })
    })
    req.on('error', reject)
    req.setTimeout(10_000, () => req.close())
    req.end(body)
  })
}

// Vom Gerät: neue Nachrichten, Mails und Anrufe. accept prüft Abgleich und Einstellungen ohne den Inhalt,
// danach geht die Mitteilung direkt an Apple. Titel und Text liegen nur im Speicher dieser Aktion.
export const notify = action({
  args: { deviceId: v.string(), events: v.array(pushEvent) },
  handler: async (ctx, a): Promise<{ sent: number }> => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) throw new ConvexError('unauthenticated')
    if (a.events.length > MAX_EVENTS) throw new ConvexError('too-many-events')
    const userId = identity.subject
    // Je Schlüssel nur die letzte Fassung: Sie prüft accept, und genau sie geht an Apple
    const latest = [...new Map(a.events.map((e) => [e.key, e])).values()]
    const filter = latest.map(({ key, account, kind, sender, conversationId, time }) => ({ key, account, kind, sender, conversationId, time }))
    const { keys, preview }: { keys: string[]; preview: boolean } = await ctx.runMutation(internal.push.accept, { userId, events: filter })
    const events: PushEvent[] = latest.filter((e) => keys.includes(e.key))
    if (events.length) await deliver(ctx, userId, events, preview)
    return { sent: events.length }
  }
})

async function deliver(ctx: ActionCtx, userId: string, events: PushEvent[], preview: boolean): Promise<void> {
  const cfg = config()
  if (!cfg) {
    console.warn('APNs nicht eingerichtet: APNS_KEY_ID, APNS_TEAM_ID und APNS_PRIVATE_KEY fehlen')
    return
  }
  const { tokens, labels } = await ctx.runQuery(internal.push.tokens, { userId })
  if (!tokens.length) return
  const auth = await jwt(ctx, cfg)
  const sessions = new Map<string, ClientHttp2Session>()
  const session = (host: string) => {
    let s = sessions.get(host)
    if (!s || s.closed || s.destroyed) {
      s = connect(host)
      s.on('error', () => undefined)
      sessions.set(host, s)
    }
    return s
  }
  let sent = 0
  let failed = 0
  try {
    for (const t of tokens) {
      for (const e of events) {
        const payload = apnsPayload(e, { preview, locale: t.locale, accountLabel: labels[e.account] })
        try {
          const res = await post(
            session(apnsHost(t.environment)),
            `/3/device/${t.token}`,
            {
              authorization: `bearer ${auth}`,
              'apns-topic': t.bundleId,
              'apns-push-type': 'alert',
              'apns-priority': '10',
              'apns-collapse-id': collapseId(e.key),
              // Anrufe und Besprechungen sind nach einer Minute vorbei, der Rest darf einen Tag warten
              'apns-expiration': String(Math.floor(Date.now() / 1000) + (e.kind === 'call' || e.kind === 'meeting' ? 60 : 86_400)),
              'content-type': 'application/json'
            },
            JSON.stringify(payload)
          )
          if (res.status === 200) sent++
          else {
            failed++
            console.warn(`APNs ${res.status} ${res.reason ?? ''}`)
            if (tokenGone(res.status, res.reason)) await ctx.runMutation(internal.push.dropToken, { token: t.token })
            // Ungültiges Token: die übrigen Ereignisse für dieses Gerät gar nicht erst versuchen
            if (tokenGone(res.status, res.reason)) break
          }
        } catch (err) {
          failed++
          console.warn('APNs nicht erreichbar', (err as Error).message)
        }
      }
    }
  } finally {
    for (const s of sessions.values()) s.close()
  }
  console.log(`APNs: ${sent} verschickt${failed ? `, ${failed} fehlgeschlagen` : ''}`)
}
