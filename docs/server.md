# Plenum server

Plenum Sync is optional. Without it, the app works as before and keeps everything on the device. After signing in to a Plenum account in Settings › Plenum Sync, the app backs up the list of connected accounts and most settings on the Plenum server and brings them to other devices. The server also relays [MCP requests from anywhere](#mcp-from-anywhere) and the requests of the [iPhone app](#iphone-app) to a running Plenum, and sends the app's notifications. Later features that store their own data build on the same server.

The server is a [Convex](https://convex.dev) project in `convex/`, with sign-in by [Better Auth](https://better-auth.com) (`@convex-dev/better-auth`, installed locally in `convex/betterAuth/`).

## What goes to the server

| Synced | Stays on the device |
| --- | --- |
| Connected accounts: address, organization ID and name, display name. Guest organizations with their main account. iCloud: Apple ID, address, name. | Microsoft sign-ins and cookies, iCloud passwords, emails, chats, events, call notes |
| Settings marked `profile`, `account` or `accountRef` in `src/shared/sync/settings.ts` (appearance, email, notifications, event reminders per account, main account) | Settings marked `local`: devices for calls, signatures, agent and its permissions, call notes, usage data consent, presence sync, whether the device answers MCP requests |
| Only with MCP from anywhere turned on: each MCP request and its result while it is in flight, deleted right after the answer. A hash of the address's secret. | The secret itself, except on the device that created it |
| Only with the iPhone app: each request of the app and its result until the app has read it, the keys of the accounts that are signed in on each device, the app's push tokens and notification settings, and the keys of events that went out as notifications (two days). See [iPhone app](#iphone-app). | Everything else the app shows. It comes from a device with Plenum each time |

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
- `mcpRemote`, `mcpCalls`, `mcpResults` and the `mcp*` fields of `devices`: MCP from anywhere, see below.
- `phoneCalls`, `pushTokens`, `notificationPrefs`, `pushSent`, `apnsAuth` and the fields `phoneApi` and `relayAccounts` of `devices`: the iPhone app, see below.

`API_VERSION` in `convex/lib.ts` and `src/main/sync/plenum-sync.ts` must match. Raise it only for changes older apps would misread. Apps with a different version stop syncing and say whether the app or the server needs an update.

## MCP from anywhere

The [MCP server](mcp.md) listens only on `127.0.0.1`. To reach it from claude.ai, the Claude app on a phone or Claude Code on another computer, the Plenum server relays requests to a running Plenum with the same Plenum account. Plenum's access to Microsoft depends on the browser session inside the app, so the tools cannot run on the server itself. The device opens no port: it keeps its existing connection to the server and picks requests up from there.

```mermaid
sequenceDiagram
    participant C as MCP client (claude.ai, Claude Code)
    participant H as HTTP action /mcp
    participant DB as Convex tables
    participant P as Plenum on a device
    C->>H: POST /mcp/<secret> (JSON-RPC)
    H->>DB: look up the secret's hash, pick a device, insert into mcpCalls
    DB-->>P: subscription mcpRelay:pending
    P->>DB: claim (atomic)
    P->>P: run the request with the local MCP tools
    P->>DB: finish (result in mcpResults, large ones in file storage)
    H->>DB: poll until the result is there
    H-->>C: JSON-RPC response
    H->>DB: delete call, result and file
```

### Setup

1. Sign in to Plenum Sync.
2. Settings › Claude Code and Codex › "Reachable through the Plenum server". The device creates a secret and sends only its SHA-256 hash to the server.
3. Add the address shown there in claude.ai under Settings › Connectors as a custom connector, without OAuth. The Claude app on the phone picks it up from there. For Claude Code on another computer, copy the command, which sends the secret as `Authorization: Bearer`.

The [headless client](headless.md#from-anywhere) sets the same up in the terminal with `plenum mcp remote on|off|url|rotate`, without Plenum with a window.

### Who answers

- Every device has the switch "This device answers requests" (`mcpRemoteAnswers`, on by default, stays on the device). It is in Settings › Plenum Sync and, with the address on, in Settings › Claude Code and Codex. While the device is signed in to Plenum Sync and the switch is on, it reports to the server every minute (`devices.mcpSeenAt`, see [Presence](#presence)). While the address is on as well, it subscribes to its pending MCP calls.
- The server sends each request to a device that reported in the last 2.5 minutes. Headless instances go first. Otherwise requests stay with the device that answered last, so an agent's `read_file` and a later `draft_mail` with that file run on the same device. With no such device, the one that reported last gets the request.
- If that device does not take the request within 8 seconds (closed without signing off, offline), the server marks it unreachable and tries the next one, at most three. A device that quits normally signs off right away.
- With no reachable device, the client gets a JSON-RPC error (code `-32000`) that says so. The same happens if a request takes longer than 120 seconds.
- Requests may be up to 512 KB. Results up to 800 KB go into the database. Larger ones, up to 15 MB, go into Convex file storage. Above that the client gets an error per request that tells the agent to ask for less.
- The device runs each request through the same tools as the local server, with the same rights. `draft_mail` opens the draft on the device that answered, and `saved_to` paths point to files there.

### Security

- Anyone with the address can use all tools through any device that answers: read everything Plenum loads from your accounts, create mail drafts and set your out-of-office status.
- The server stores only the SHA-256 hash of the secret (32 random bytes). Only the device that created it knows the secret. It keeps it encrypted with the system keychain in `mcp-remote.json`, a headless client without a keyring in plain text readable only for its user (see [headless.md](headless.md#where-plenum-keeps-what)), and shows it in the settings or with `plenum mcp remote url`. Other devices show that the address exists but not the address itself.
- "New address" replaces the secret, the old address answers with 404 from then on. Turning it off makes the address answer with 404 until it is turned on again, with the same secret. Signing out of Plenum Sync deletes the secret on that device. The address keeps working for the other devices, turn it off or replace it there.
- Secret in the path or as a bearer token: the Convex deployment's logs (`npx convex logs`, the dashboard and log streams) record only the route (`POST /mcp/*`), not the path, so the secret does not show up there. A URL gets stored in more places than a header, though: in the client's settings, its logs and any proxy in between. claude.ai connectors take only a URL. Claude Code can send a header, so the command in the settings uses `--header "Authorization: Bearer …"` with the plain `/mcp` address.
- Results contain whatever the tools return, e.g. the text of a mail an agent reads. They stay in the database only until the HTTP action has answered, usually less than a second, and are deleted right after. A cron job (`convex/crons.ts`) removes anything left behind after ten minutes, for example when a client hung up.

### Server side

`convex/mcpHttp.ts` holds the HTTP action, `convex/mcpRelay.ts` the functions and tables, `convex/mcpRelayLib.ts` limits and helpers (tested in `test/mcp-remote.test.ts`). The app side is `src/main/mcp/remote.ts`. All tables and fields are additive, `API_VERSION` stays the same: an app with the feature reports "The Plenum server doesn't support remote access yet" against an older server, older apps ignore the new tables.

## iPhone app

The iPhone app (`apps/mobile`, see [mobile.md](mobile.md)) cannot talk to Microsoft itself either: the sign-ins live in the browser session of Plenum on a Mac, a PC or the [headless client](headless.md). So the app sends each request through the Plenum server to a device with the same Plenum account. The device runs it with its accounts and writes the result back. Microsoft does not push to third-party apps, so a running Plenum also forwards new messages, mails and calls to the server, which sends them to the iPhone through APNs.

```mermaid
sequenceDiagram
    participant A as iPhone app
    participant S as Plenum server
    participant P as Plenum on a device
    participant M as Microsoft
    A->>S: phone:request (method, account key, arguments)
    S->>S: pick a reachable device that has the account, insert into phoneCalls
    S-->>P: subscription phone:pending
    P->>S: claim (atomic)
    P->>M: run the request with the account's sign-in
    P->>S: finish (result, large ones in file storage)
    S-->>A: subscription phone:result
    A->>S: ack: call, result and file are deleted
```

### Requests

- The contract is `src/shared/phone/api.ts`: method names, arguments, results and error codes. The device side is `src/main/phone/`: `api.ts` checks the arguments and calls the same account methods as the desktop UI, `relay.ts` picks up, runs and answers the calls (`convex/phone.ts` on the server).
- Accounts are addressed by their key (`ms:<address>`, `icloud:<apple id>`, the same as for [sync](#sync)), never by the local ID of a device. Results that carry an account ID carry the key instead.
- The server sends a request to a reachable device that has the account signed in and knows the app's `PHONE_API_VERSION`. Headless instances go first, then the device that reported last. If the device does not take the request within 6 seconds, the server marks it unreachable and tries the next one, at most three. After 60 seconds the app gets a timeout.
- Results up to 800 KB stay in the database, larger ones up to 15 MB go to file storage. Above that the device answers with the error `too-large`. The app deletes the call and its result as soon as it has read it (`phone:ack`). A cron job removes anything left behind after ten minutes.
- Sending a mail creates a draft with the account's default Outlook signature, like the editor on the Mac, and sends it. If sending fails, the mail stays in Drafts.
- Images: profile pictures come from Teams, images in messages only from Teams' image service (`isAmsView`), the same rule as for the MCP tools. The device never sends its tokens to any other address an app request names.
- The device logs only method names, durations and sizes, never arguments or results.

### Presence

The server has to know which device is reachable and which accounts are signed in there. One component sends this for both the iPhone app and MCP from anywhere (`src/main/phone/presence.ts`): `phone:announce` with the switch, the API version and the keys of the accounts that are signed in right now. It sends it

- every minute while the device is signed in to Plenum Sync and "This device answers requests" is on, whether or not the MCP address is on,
- right away when an account signs in or out, and after a dropped connection,
- with "answers: no" when the switch goes off, on signing out of Plenum Sync and on quitting.

Against an older server without `phone:announce`, the device falls back to `mcpRelay:announce`, which MCP from anywhere already understood.

### Notifications

Plenum subscribes to `push:config`. Only while an iPhone with this Plenum account has registered for notifications and they are on in the app (`active`) does the device forward anything (`src/main/phone/push.ts`):

- new chat and channel messages, mentions and replies from the activity feed, new mails in the inbox, meetings someone started, and incoming calls (Plenum with a window only, the headless client has no call registration). Event reminders are not forwarded, the app schedules them on the iPhone itself.
- Each event has a key that is the same on every device, for example `chat:<account>:<chat>:<message>`. If several devices run, the server sends one notification per key. It keeps the keys, without content, for two days (`pushSent`).
- The device checks the app's notification settings first. Muted accounts, kinds, people and chats never leave the device.
- With "Show preview" off in the app, the device sends neither sender name nor text. The server puts in the kind ("New message") and the account instead, and leaves out IDs of chats and mails.
- With preview on, title and text go to the action `apns:notify`, which hands them straight to Apple. The action first asks the internal mutation `push:accept` whether to send, passing only key, account, kind, sender and chat, never title or text. So the content is in no table and in no arguments of a scheduled function (Convex keeps those for up to seven days).
- The device collects events for 400 ms and sends at most 50 per call. A failed call is logged and dropped, not retried.

The app registers its APNs device token with `push:register` (one per installation, deleted on `push:unregister` or when Apple reports it gone). The server signs in to APNs with the key from the deployment variables `APNS_KEY_ID`, `APNS_TEAM_ID` and `APNS_PRIVATE_KEY` (see [mobile.md](mobile.md)).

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
4. Build the app with `PLENUM_SERVER_URL` (port 3210) and `PLENUM_SERVER_SITE_URL` (the `SITE_URL`). In the iPhone app, "Other server" only needs the first address. The app asks `server:info` for the site address.

MCP from anywhere works the same on a self-hosted backend: the address is `<SITE_URL>/mcp/<secret>`, and the open-source backend runs the cleanup cron and file storage too (local disk or S3). claude.ai connects from Anthropic's servers, so `SITE_URL` must be reachable from the internet over HTTPS for it. Claude Code on your own network only needs to reach it.
