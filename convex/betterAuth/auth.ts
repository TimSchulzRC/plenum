// Better Auth im Convex-Deployment: Anmeldung mit einem Code per Mail, ohne Passwort.
//
// Die App spricht die Endpunkte unter …convex.site/api/auth direkt an (kein Browser): Code anfordern
// (/email-otp/send-verification-otp), Code einlösen (/sign-in/email-otp, liefert den Sitzungstoken im
// Header set-auth-token), dann mit diesem Token als Bearer ein JWT für Convex holen (/convex/token).
//
// Umgebungsvariablen des Deployments (npx convex env set …):
// - BETTER_AUTH_SECRET: zufälliger Schlüssel für Signaturen
// - SITE_URL: Site-Adresse des Deployments, z. B. https://<name>.convex.site
// - RESEND_API_KEY und MAIL_FROM: Versand der Codes über Resend
// - AUTH_LOG_OTP=1: nur für Entwicklungs-Deployments, schreibt den Code ins Log statt eine Mail zu senden
import { createClient } from '@convex-dev/better-auth'
import { convex } from '@convex-dev/better-auth/plugins'
import type { GenericCtx } from '@convex-dev/better-auth/utils'
import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { APIError } from 'better-auth/api'
import { emailOTP } from 'better-auth/plugins'
import { components } from '../_generated/api'
import type { DataModel } from '../_generated/dataModel'
import authConfig from '../auth.config'
import schema from './schema'

export const authComponent = createClient<DataModel, typeof schema>(components.betterAuth, {
  local: { schema },
  verbose: false
})

// Code und Mail. Mailanbieter ist austauschbar, solange er per HTTP sendet (Convex-Funktionen haben fetch).
const OTP_MINUTES = 10

async function sendCode(email: string, otp: string): Promise<void> {
  if (process.env.AUTH_LOG_OTP === '1') {
    console.log(`Anmeldecode für ${email}: ${otp}`)
    return
  }
  const key = process.env.RESEND_API_KEY
  const from = process.env.MAIL_FROM
  // Better Auth fängt die Fehler ab und antwortet trotzdem mit Erfolg, sie landen nur im Log.
  // Ob Mails gehen, fragt die App vorher über server:info.
  if (!key || !from) {
    console.error('Mailversand nicht eingerichtet: RESEND_API_KEY und MAIL_FROM fehlen')
    throw APIError.fromStatus('SERVICE_UNAVAILABLE', { message: 'mail-not-configured' })
  }
  const text = [
    `Dein Code für die Anmeldung bei Plenum: ${otp}`,
    `Er gilt ${OTP_MINUTES} Minuten. Hast du keinen Code angefordert, kannst du diese Mail ignorieren.`,
    '',
    `Your Plenum sign-in code: ${otp}`,
    `It is valid for ${OTP_MINUTES} minutes. If you did not request it, you can ignore this email.`
  ].join('\n')
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from, to: [email], subject: `Plenum: ${otp}`, text })
  })
  if (!res.ok) {
    console.error(`Mailversand fehlgeschlagen (${res.status})`)
    throw APIError.fromStatus('BAD_GATEWAY', { message: 'mail-failed' })
  }
}

export const createAuthOptions = (ctx: GenericCtx<DataModel>) =>
  ({
    appName: 'Plenum',
    baseURL: process.env.SITE_URL,
    secret: process.env.BETTER_AUTH_SECRET,
    database: authComponent.adapter(ctx),
    // Eine Desktop-App bleibt lange angemeldet. Jede Nutzung am Tag verlängert die Sitzung.
    session: { expiresIn: 60 * 60 * 24 * 90, updateAge: 60 * 60 * 24 },
    // Zähler für die Grenzen liegen in der Datenbank, Convex-Funktionen teilen keinen Speicher
    rateLimit: { enabled: true, storage: 'database' },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: OTP_MINUTES * 60,
        allowedAttempts: 5,
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type !== 'sign-in') throw APIError.fromStatus('BAD_REQUEST', { message: 'unsupported' })
          await sendCode(email, otp)
        }
      }),
      convex({ authConfig })
    ]
  }) satisfies BetterAuthOptions

// Für die Better-Auth-CLI (Schema erzeugen)
export const options = createAuthOptions({} as GenericCtx<DataModel>)

export const createAuth = (ctx: GenericCtx<DataModel>) => betterAuth(createAuthOptions(ctx))
