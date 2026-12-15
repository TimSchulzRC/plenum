<img src="assets/social-preview.png" alt="Plenum: an open-source desktop client for Microsoft Teams, with mail and calendar. All accounts in one window, MCP server for AI agents.">

[![CI](https://github.com/TimSchulzRC/plenum/actions/workflows/ci.yml/badge.svg)](https://github.com/TimSchulzRC/plenum/actions/workflows/ci.yml)
[![Release](https://github.com/TimSchulzRC/plenum/actions/workflows/release.yml/badge.svg)](https://github.com/TimSchulzRC/plenum/actions/workflows/release.yml)
[![Latest nightly](https://img.shields.io/github/v/release/TimSchulzRC/plenum?include_prereleases&label=nightly)](https://github.com/TimSchulzRC/plenum/releases)
[![License: MIT](https://img.shields.io/github/license/TimSchulzRC/plenum)](LICENSE)

English · [Deutsch](README.de.md)

Plenum is an open-source desktop client for Microsoft Teams with mail and calendar in the same window. It talks to Teams, Outlook and Microsoft Graph directly, without a Teams web app running inside. It runs on macOS and Linux. Windows is planned.

- **All accounts at once.** Several Microsoft accounts and guest tenants in one window, with notifications from all of them and no tenant switching.
- **Teams data for AI agents.** A local MCP server lets Claude Code and Codex read your chats, calendar, mail and files in OneDrive and SharePoint. It uses your normal Teams sign-in and generally works wherever Teams on the web works for you.
- **One inbox, one calendar.** Mail and events from all accounts together, including iCloud.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/chat-dark.png">
  <img src="assets/screenshots/chat-light.png" alt="A group chat in Plenum. The chat list shows two tenants, favorites, chats, and teams with channels.">
</picture>

> [!NOTE]
> Plenum is a private project. It is not affiliated with Microsoft, and Microsoft neither supports nor reviews it. "Microsoft Teams" is a trademark of Microsoft Corporation.

## Install

### macOS

1. Download the DMG from the [releases page](https://github.com/TimSchulzRC/plenum/releases): `arm64` for Apple Silicon, `x64` for Intel. For now there are only nightly builds.
2. Drag Plenum into Applications.
3. Apple has not notarized the app yet, so run this once in Terminal:

   ```sh
   xattr -dr com.apple.quarantine "/Applications/Plenum (nightly).app"
   ```

The app then updates itself.

### Linux

Download the AppImage (`x86_64` or `arm64`) from the [releases page](https://github.com/TimSchulzRC/plenum/releases), make it executable with `chmod +x` and start it. It updates itself and needs `fusermount` from `fuse3`, without it start it with `--appimage-extract-and-run`. On Debian and Ubuntu you can also install the `.deb` with `sudo apt install ./Plenum-…deb`, which does not update itself.

Closing the window keeps Plenum running. The tray icon brings it back, or start the app again. Apple Intelligence for mail signatures is Mac only.

## Features

| | |
| --- | --- |
| **Chat** | Favorites and your own sections, teams and channels, quotes, reactions, mentions, GIFs, read receipts, activity feed, people search, status, scheduled out of office |
| **Mail** | Shared inbox, folders, search, reply and forward, attachments, flag, archive, swipe gestures, notifications |
| **Calendar** | Week and work week, every calendar selectable, new events with attendees in the calendar you pick, join with one click, reminders |
| **Files** | OneDrive, shared and recent files, team libraries and SharePoint sites, search, a channel's Files tab, preview of Office files, PDFs, images and videos, upload by drag and drop, new folders |
| **Calls** | Meetings and 1:1 calls with camera, screen sharing, background images, reactions, raise hand, pop-out videos, incoming calls |
| **iCloud** | Read mail, see calendars and add events next to your Microsoft accounts, with an [app-specific password](https://support.apple.com/102654) |

The interface is in English and German.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/mail-dark.png">
  <img src="assets/screenshots/mail-light.png" alt="The mail view with a shared inbox on the left and an open message on the right.">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/calendar-dark.png">
  <img src="assets/screenshots/calendar-light.png" alt="The calendar with a work week of events from a Microsoft account and an iCloud account.">
</picture>

## Agent

The agent is an experiment: turn it on under Settings › Labs. If Claude Code is not installed yet, Plenum shows the install command and picks it up once it is there.

Press ⌘J (Ctrl+J on Windows and Linux) or click the sparkle in the title bar to open the agent next to your mail and chats. For longer work it has its own page under Files in the left bar (⌘7), with your earlier chats listed. Ask it what is still unanswered, what was agreed in a chat, or let it draft a reply: the draft opens in Plenum's editor in the right account, and you send it yourself.

- The agent is your own [Claude Code](https://code.claude.com/docs/en/setup) with your own Claude plan. Plenum does not ship a model and has no API key. If you are not signed in, Plenum starts the normal `claude auth login` for you.
- The mail, chat or channel you have open goes along with the question. Type `@` to attach other mails, chats or people.
- Your other MCP servers and skills from Claude Code, for example a task system, work in the agent too. By default Claude Code's auto mode decides which steps need your approval. Settings › Agent can switch to never asking or to always asking.

Details are in [docs/agent.md](docs/agent.md).

## MCP server for AI agents

The server runs on your machine. It reads chats, channels, call history, activity, calendar, mail, people and files: those shared in chats and everything in OneDrive, SharePoint sites and team libraries the account can open. It sends nothing. An agent can open mail drafts in Plenum for you to review and send, and it can change your out-of-office status, so you can ask it to set you out of office from 3 pm today.

1. Turn it on under Settings → Claude Code and Codex.
2. Copy the command shown there and run it in a terminal.
3. Restart Claude Code or Codex, then ask "What's new in Teams today?".

Tools and details are in [docs/mcp.md](docs/mcp.md).

Plenum can also run without a window on Linux, macOS or Windows and serve the MCP server to agents there, for example on a home server. It then stays quiet toward Teams: no presence, no ringing, no notifications. One command installs it, and you sign in right in the terminal with `plenum login`, or bring your accounts along with `plenum sync login`. See [docs/headless.md](docs/headless.md).

### From anywhere

With [Plenum Sync](docs/server.md), the same tools also work from claude.ai, the Claude app on your phone and Claude Code on other computers. Turn on "Reachable through the Plenum server" under Settings → Claude Code and Codex and add the address shown there in claude.ai under Settings → Connectors. A running Plenum on one of your devices answers each request, so your Microsoft sign-ins never leave it. Requests and results pass through the Plenum server; how that works is in [docs/server.md](docs/server.md#mcp-from-anywhere).

## iPhone

The iPhone app in `apps/mobile` shows your calendar, chats and mail from all accounts in one place, sends replies and gives you notifications you can turn off per account, person or chat. It looks and works like an app from Apple: native tab bar, Liquid Glass, menus and sheets.

The phone does not sign in to Microsoft itself. It asks a running Plenum with the same [Plenum Sync](docs/server.md) account, ideally the [headless client](docs/headless.md) on a home server, and that Plenum also forwards new messages as notifications. There is no App Store build yet: build it yourself with Xcode, see [docs/mobile.md](docs/mobile.md) and [apps/mobile/README.md](apps/mobile/README.md).

## Privacy

- On your computer you sign in on Microsoft's own page in a Plenum window. Plenum never sees your password, and the sign-in stays on your computer.
- In the [headless client](docs/headless.md) you sign in from the terminal instead. What you type there, including your password, goes to Plenum on the same machine, which types it into Microsoft's page. Plenum neither stores nor logs it.
- The app talks only to Microsoft and, for iCloud, to Apple. With Plenum Sync, it also talks to the Plenum server, see [docs/server.md](docs/server.md) for what goes there. The iPhone app gets everything through the Plenum server from a running Plenum, and notifications through Apple's push service ([docs/mobile.md](docs/mobile.md)).
- If you use the agent, your questions and the mails or chats it reads go to Anthropic through your Claude Code, under your Claude plan's terms.
- Release builds send anonymous usage data and error reports to PostHog in the EU, never messages, names or addresses. Turn it off under Settings → Privacy. Details are in [docs/analytics.md](docs/analytics.md) (German).

Security problems: [SECURITY.md](SECURITY.md).

## Limits

- Passkeys and Touch ID do not work for the Microsoft sign-in. Microsoft then offers other ways such as the Authenticator app.
- Plenum uses the undocumented services of the Teams web app. When Microsoft changes them, a feature can break until the app catches up.
- If you are unsure whether you may use Plenum with a work account, ask your IT department.

## Develop

```sh
pnpm install
pnpm run dev
```

You need Node.js 24 and pnpm. See [docs/development.md](docs/development.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Until November 2026 the app was called Teams Everywhere.
