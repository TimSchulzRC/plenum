# Plenum server

Plenum Sync is optional. Without it, the app works as before and keeps everything on the device. After signing in to a Plenum account in Settings › Plenum Sync, the app backs up the list of connected accounts and most settings on the Plenum server and brings them to other devices. Later features that store their own data (and the iOS app) build on the same server.

The server is a [Convex](https://convex.dev) project in `convex/`, with sign-in by [Better Auth](https://better-auth.com) (`@convex-dev/better-auth`, installed locally in `convex/betterAuth/`).

## What goes to the server

| Synced | Stays on the device |
| --- | --- |
| Connected accounts: address, organization ID and name, display name. Guest organizations with their main account. iCloud: Apple ID, address, name. | Microsoft sign-ins and cookies, iCloud passwords, emails, chats, events, call notes |
| Settings marked `profile`, `account` or `accountRef` in `src/shared/sync/settings.ts` (appearance, email, notifications, event reminders per account, main account) | Settings marked `local`: devices for calls, signatures, agent and its permissions, call notes, usage data consent, presence sync |

Every field of `AppSettings` needs an entry in `SETTINGS`, otherwise the typecheck fails. Pick `local` for anything tied to the device, anything that needs something installed on it, and anything that would loosen the device's security.

A new device gets the accounts as placeholders: Microsoft accounts wait for the sign-in (the address is filled in), iCloud accounts for the app-specific password.

## Sync

`src/shared/sync/` holds the logic without Electron, tested in `test/plenum-sync.test.ts`. `src/main/sync/plenum-sync.ts` connects it to the app.

- Accounts have a key that is the same on every device (`ms:<address>`, `ms:<address>:<organization>` for guests, `icloud:<apple id>`). The server keeps deleted accounts as tombstones.
- The device remembers the last state it agreed on with the server (`plenum-sync.json`). Comparing local, server and that state shows who changed what: an account missing locally but known was removed here, an unknown one is new. On the first sync after signing in, both sides are merged and nothing is removed.
- Settings are one row each (per account for account settings). The newer change wins. On the first sync, the server's value wins, settings only set locally go up.
- The app subscribes to `sync:state` and syncs after every change on either side.

## Data model

`convex/schema.ts`:

- `orgs`, `members`: every user gets a personal organization on the first `me:hello`. Accounts and settings belong to it. Teams with several members are prepared in the model but not in the app yet.
- `devices`: one row per signed-in device with name, platform and app version.
- `accounts`, `settings`: synced data, see above.

`API_VERSION` in `convex/lib.ts` and `src/main/sync/plenum-sync.ts` must match. Raise it only for changes older apps would misread. Apps with a different version stop syncing and say whether the app or the server needs an update.

## Sign-in

The app talks to Better Auth over HTTP from the main process, without a browser window:

1. `POST /api/auth/email-otp/send-verification-otp` sends a six-digit code (valid ten minutes, five attempts).
2. `POST /api/auth/sign-in/email-otp` returns a session token. The app stores it encrypted with `safeStorage` in `plenum-account.json`.
3. `GET /api/auth/convex/token` with the session token as bearer returns a short-lived JWT for Convex.

Better Auth allows three code requests and three sign-in attempts per minute and IP address.

The [headless client](headless.md) signs in the same way from the terminal: `plenum sync login` asks for the address and the code. Without a keyring it keeps the session in `plenum-account.json` with file permissions 0600 instead of `safeStorage`.

## Development

`npx convex dev` asks for a Convex account on first run, creates your own dev deployment and writes it to `.env.local`. `electron-vite` builds the app against that deployment. Set the environment variables of the deployment once:

```sh
npx convex env set BETTER_AUTH_SECRET "$(openssl rand -base64 32)"
npx convex env set SITE_URL https://<deployment>.convex.site
# Codes in the logs (npx convex logs) instead of an email
npx convex env set AUTH_LOG_OTP 1
```

Overrides for an unpacked app at runtime: `PLENUM_SERVER_URL`, `PLENUM_SERVER_SITE_URL`. On Linux without a keyring, `PLENUM_ICLOUD_PLAINTEXT=1` lets the unpacked app store the sign-in anyway.

## Production

Deploy with `npx convex deploy`. The production deployment needs:

| Variable | Value |
| --- | --- |
| `BETTER_AUTH_SECRET` | random, at least 32 bytes |
| `SITE_URL` | `https://<deployment>.convex.site` |
| `RESEND_API_KEY` | API key from [Resend](https://resend.com) for the sign-in emails |
| `MAIL_FROM` | sender on a domain verified at Resend, e.g. `Plenum <login@example.com>` |

Release and PR builds take the server address from the repository variable `PLENUM_SERVER_URL` (Convex client address, `….convex.cloud`). Builds without it, e.g. in forks, have no Plenum account.

## Self-hosting

The same functions run on the [open-source Convex backend](https://github.com/convex/convex-backend/blob/main/self-hosted/README.md):

1. Start the backend and dashboard, generate an admin key.
2. `CONVEX_SELF_HOSTED_URL=<backend> CONVEX_SELF_HOSTED_ADMIN_KEY=<key> npx convex deploy`
3. Set the variables from the table above. `SITE_URL` is the address of the HTTP actions (port 3211 by default).
4. Build the app with `PLENUM_SERVER_URL` (port 3210) and `PLENUM_SERVER_SITE_URL` (the `SITE_URL`).
