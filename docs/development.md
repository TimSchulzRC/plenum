# Development

## Requirements

Node.js 24 (see `.nvmrc`) and pnpm in the version from `packageManager` in `package.json`.

```sh
pnpm install
pnpm run dev          # development with hot reload
pnpm run typecheck
pnpm test
pnpm run dist         # builds release/mac-arm64/Plenum.app (ad hoc signed)
pnpm run dist:release # builds DMG and ZIP for arm64 and x64 like the release pipeline
pnpm run dist:linux   # on Linux: builds the AppImage for this machine's architecture
pnpm run dist:linux:release # AppImage and .deb for x64 and arm64 like the release pipeline
scripts/linux-smoke.sh release/Plenum-<version>-linux-x86_64.AppImage # starts it under Xvfb, waits for the main window
```

## The dev variant

`pnpm run dev` and `pnpm start` run as "Plenum (dev)" with their own data folder `~/Library/Application Support/Plenum (dev)` (Linux: `~/.config/Plenum (dev)`). Accounts, sign-ins, settings and logs of the installed app stay untouched, and both can run at the same time. The dev folder does not depend on the checkout, so sign-ins survive new worktrees and updates.

Before every start, `scripts/dev-app.mjs` writes the name, a separate bundle ID (`io.github.timschulzrc.teamseverywhere.dev`) and the dev icon into the Electron.app under `node_modules` and signs it ad hoc again. That way the Dock and notifications show the dev icon, and macOS asks for notification permission separately for dev.

Every pull request gets a ready-made dev build to download. It also runs as "Plenum (dev)" with the same data folder (see [releasing.md](releasing.md#pr-builds), German).

Stable and nightly share the folder `~/Library/Application Support/Plenum` (Linux: `~/.config/Plenum`).

| Variable | Effect |
| --- | --- |
| `PLENUM_USER_DATA_DIR=<folder>` | Starts any variant with a different data folder |
| `TM_DEBUG_PORT=9339` | Starts the app with remote debugging. Only then is the diagnostic interface `debugRaw` active |

## Icons

Every variant has its own icon with the same mark: stable dark with an amber dot, nightly under a night sky, dev on a blueprint. `pnpm run icons` regenerates all icons from `scripts/icons.mjs`: the SVGs under `assets/icons` (dark and light), `build/icon.icns`, `build/icon-nightly.icns`, `build/icon-dev.icns` and the PNGs for Linux windows and the tray (`build/icon.png`, `build/icon-nightly.png`, `build/icon-dev.png`).

## README screenshots

The screenshots under `assets/screenshots` show invented example data. `scripts/readme-screenshots.mjs` starts the built app without a sign-in, replaces the answers of the main process with that data and takes the pictures in light and dark. It needs Linux with `xvfb-run`:

```sh
pnpm run build
node scripts/readme-screenshots.mjs
```

## Architecture

- **Engine per account** (`src/main/engine/`): its own session (`persist:acct-<id>`) with the sign-in cookies and without a window. `silent-auth.ts` fetches tokens silently by authorization code with PKCE, `teams-auth.ts` uses them to get the Skype token and the service addresses. The app calls the same internal services as the Teams web app: chat service, CSA (teams, channels, folders), middle tier (people, calendar), presence. A Trouter client of its own reports new messages and calls. Mail goes through Microsoft Graph, otherwise through Outlook REST. Sending always goes through Outlook, only its token has `Mail.Send`.
- **iCloud** (`src/main/icloud/`): calendar over CalDAV (`caldav.icloud.com`, recurring events with ical.js), mail over IMAP (`imap.mail.me.com`, imapflow, messages parsed with postal-mime). The app-specific password is stored in `icloud.json` in the data folder, encrypted with `safeStorage`.
- **Google** (`src/main/google/`): sign-in in the system browser (OAuth with PKCE and a loopback redirect), mail over IMAP with XOAUTH2 (`imap.gmail.com`, shared code with iCloud in `src/main/imap-account.ts`), calendar over the Google Calendar API. The OAuth client comes from `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` at build time (repo variable and secret in CI; set them in the environment for a local build). Without them a build can't add Google accounts. The refresh token is stored in `google.json`, encrypted with `safeStorage`.
- **Sign-in window** (`src/main/sign-in.ts`): shows only Microsoft's sign-in page. It does not load the redirect afterwards and redeems the code itself. It opens only when Microsoft asks for input.
- **Calls** (`src/main/calls.ts`, `src/main/calling/`): signalling and media run in the app, without a Teams web app. Notes on the protocol are in [research/teams-calls.md](research/teams-calls.md).
- **Interface** (`src/renderer/`): React with Fluent UI. Main window, call window, pop-out windows for single videos, ringing window.
- **MCP server** (`src/main/mcp/`): HTTP server on 127.0.0.1 with JSON-RPC following MCP (Streamable HTTP, without SSE). `tools.ts` has the read-only tools, `source.ts` connects them to the accounts. Settings and the key are in `mcp.json` in the data folder. In dev the server uses port 47312.
- **Headless client** (`src/main/server-mode.ts`, called server mode in the code): `--headless` starts without windows, Dock icon, presence, call registration, notifications and updates. `server-page.ts` serves accounts and sign-in under `/server/<key>` on the MCP server. The command `plenum` (`server-cli.ts`, built as `out/cli/cli.js` and run by Electron as Node) reaches the same routes through a Unix socket in the data folder, on Windows a named pipe (`cli-socket.ts`), and signs in from the terminal: `sign-in-form.ts` reads the offscreen sign-in window as text, fields and buttons and fills them. `plenum sync login` and `plenum icloud` use the same routes as the settings (`requestCode`, `verifyCode`, `setICloudAccount`). Without a keyring, `secrets.ts` keeps the Plenum Sync session and iCloud passwords in 0600 files. The fallback page shows the window as a picture (`remote-screen.ts`). `scripts/install-headless.sh` (Linux and macOS) and `scripts/install-headless.ps1` (Windows) install it, the `uninstall-headless` scripts remove it, `.github/workflows/headless.yml` runs both on all three systems with `scripts/headless-smoke.*`. Run it from a checkout with `pnpm run build`, then `PLENUM_USER_DATA_DIR=<folder> node_modules/electron/dist/electron . --headless --ozone-platform=headless` (the last flag only on Linux), and the command with `PLENUM_USER_DATA_DIR=<folder> ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron out/cli/cli.js status`. See [headless.md](headless.md).
- **Translations** (`src/shared/i18n/`): the German text in the source is the key, English lives in `en/`. A missing translation is a type error.

## More

- How versions and releases are made: [releasing.md](releasing.md) (German)
- Plenum Sync, the Plenum account and self-hosting the server: [server.md](server.md)
- Which usage events the app sends: [analytics.md](analytics.md) (German)
- Rules for pull requests: [CONTRIBUTING.md](../CONTRIBUTING.md)
