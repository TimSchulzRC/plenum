<img src="assets/social-preview.png" alt="Plenum: an open-source desktop client for Microsoft Teams, with mail and calendar. All accounts in one window, MCP server for AI agents.">

[![CI](https://github.com/TimSchulzRC/plenum/actions/workflows/ci.yml/badge.svg)](https://github.com/TimSchulzRC/plenum/actions/workflows/ci.yml)
[![Release](https://github.com/TimSchulzRC/plenum/actions/workflows/release.yml/badge.svg)](https://github.com/TimSchulzRC/plenum/actions/workflows/release.yml)
[![Latest nightly](https://img.shields.io/github/v/release/TimSchulzRC/plenum?include_prereleases&label=nightly)](https://github.com/TimSchulzRC/plenum/releases)
[![License: MIT](https://img.shields.io/github/license/TimSchulzRC/plenum)](LICENSE)

English · [Deutsch](README.de.md)

An open-source desktop client for Microsoft Teams with mail and calendar in the same window. Plenum has its own interface and talks to Teams, Outlook and Microsoft Graph directly. No Teams web app runs inside it, not even hidden.

Plenum runs on macOS today. Windows and Linux are planned.

> [!NOTE]
> Plenum is a private open-source project. It is not affiliated with Microsoft, and Microsoft neither supports nor reviews it. "Microsoft Teams" is a trademark of Microsoft Corporation.

## Why Plenum

- **All your accounts at once.** Sign in to several Microsoft accounts and guest tenants. Chats, notifications and unread counts from all of them arrive in one window, without switching tenants.
- **Your Teams data for AI agents.** A local MCP server lets Claude Code, Codex and other MCP clients read your chats, channels, calendar and mail. You need no app registration and no admin consent, because the server uses the sign-in you already have in the app.
- **Chat, mail and calendar together.** One inbox and one calendar across all accounts, including iCloud.
- **Calls and meetings.** Camera, screen sharing, background images, reactions and incoming calls, built on Plenum's own calling code.

## Install

Builds are on the [releases page](https://github.com/TimSchulzRC/plenum/releases). For now there are only nightlies. They are built from `main`, at most every 6 hours and only when there are new commits.

1. Download the DMG for your Mac: `…-mac-arm64.dmg` for Apple Silicon (M1 and later), `…-mac-x64.dmg` for Intel.
2. Drag Plenum from the DMG into Applications. Nightlies are called "Plenum (nightly)".
3. Apple has not notarized the app yet, so macOS blocks it on first start. Run this once in Terminal (for stable releases without " (nightly)"):

   ```sh
   xattr -dr com.apple.quarantine "/Applications/Plenum (nightly).app"
   ```

After that the app looks for updates by itself and shows an "Update" button at the bottom of the left bar when there is one. It checks the SHA256 sum of every download. The update needs the app to be in Applications, it does not work while the app runs from the DMG.

## What happens with your sign-in

You sign in on Microsoft's own sign-in page, inside a window of the app. Plenum never sees your password.

- The sign-in stays in the app's data folder on your Mac (`~/Library/Application Support/Plenum`).
- The app talks to Microsoft's servers and, for iCloud accounts, to Apple's. There is no Plenum server in between, and none exists.
- Your iCloud app-specific password is stored encrypted with the macOS keychain.
- Release builds send anonymous usage data and error reports to PostHog in the EU. You can turn this off under Settings → Privacy. Messages, names, mail addresses, account data and IP addresses are never sent. The full list of events is in [docs/analytics.md](docs/analytics.md) (German). Builds you make yourself send nothing.

Found a security problem? See [SECURITY.md](SECURITY.md).

## Features

**Chat**

- Chat list like in Teams: favorites (sortable by dragging), your own sections, chats, teams and channels
- Send, edit, delete and quote messages, reactions, read receipts, mentions, GIFs
- Channels with posts and replies
- Activity feed, people search, call history
- Set your status, notifications, Dock badge, mute single chats

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/chat-dark.png">
  <img src="assets/screenshots/chat-light.png" alt="A group chat in Plenum. The chat list shows two tenants, favorites, chats, and teams with channels.">
</picture>

**Mail**

- All accounts in one inbox, folders, search by words or by person
- Read (external images only on request), reply, reply all, forward, new mail with attachments up to 3 MB
- Mark as unread, flag, archive, delete, swipe gestures
- Notifications for new mail

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/mail-dark.png">
  <img src="assets/screenshots/mail-light.png" alt="The mail view with a shared inbox on the left and an open message on the right.">
</picture>

**Calendar**

- Week and work week across all accounts, with every calendar of an account selectable
- Create events with attendees, join meetings with one click
- Reminders before events and when a meeting starts

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/calendar-dark.png">
  <img src="assets/screenshots/calendar-light.png" alt="The calendar with a work week of events from a Microsoft account and an iCloud account.">
</picture>

**Calls and meetings**

- Preview, camera, microphone, device selection, screen sharing
- Raise hand, reactions, background images including your own
- Pop single videos out into their own windows, compact view that stays on top
- Incoming calls
- macOS video effects from the menu bar while the app is in the foreground

**iCloud**

- Add an iCloud account next to your Microsoft accounts (Settings → Accounts → Add iCloud account, Apple ID with an [app-specific password](https://support.apple.com/102654))
- Read, flag, archive and delete iCloud mail, see iCloud calendars in the shared calendar
- Sending mail, creating events and the MCP server do not work with iCloud yet

The interface is available in English and German and follows the system language.

## Claude Code and Codex (MCP)

Plenum includes a local MCP server. Claude Code, Codex and other MCP clients on the same machine can read your Teams data through it, across all signed-in accounts: chats, channels, messages, shared files and images, call history, activity, calendar, mail with attachments, and the people directory. The server cannot send, change or mark anything as read.

1. Open Settings → Claude Code and Codex and turn the MCP server on.
2. Copy the command for Claude Code or Codex (icon at the top right of the box) and run it in a terminal. It registers the server for all projects. The same page has the JSON entry and the section for `~/.codex/config.toml` for other clients.
3. Restart running Claude Code or Codex sessions.

Then ask something like "What's new in Teams today?", "Which calls did I miss?" or "What delivery date is in the last mail from Fabrikam?".

The server listens only on `127.0.0.1`, port 47311, and runs while the app is open. Its address contains a secret key. "New key" in the settings makes old entries invalid. If the port is taken, the app picks a free one and shows the new address.

<details>
<summary>Tools and details</summary>

Tools: `list_accounts`, `list_conversations`, `list_teams`, `get_messages`, `search_messages`, `list_files`, `read_file`, `get_call_history`, `get_activity`, `get_calendar`, `search_people`, `list_mail_folders`, `list_mail`, `search_mail`, `get_mail`, `read_mail_attachment`.

- `search_messages` and `list_files` read the most recently active conversations from a date on (default: 30 days) and search them locally. This is not a full-text search over the whole archive.
- `read_file` also saves every file to the temp folder under "Plenum MCP", so the agent can read PDFs and Office files. Files from SharePoint and OneDrive come through Microsoft Graph.
- `search_mail` lets Exchange search the whole mailbox with words or KQL (`from:`, `subject:`, `hasattachments:true`).
- `get_mail` returns HTML mail as readable text, table cells separated by "|" and links with their target. `read_mail_attachment` saves attachments like `read_file`.
- After a new key, remove the old entry (`claude mcp remove --scope user plenum` or `codex mcp remove plenum`) and run the new command.
- Servers registered under the old name `teams-everywhere` keep working.

</details>

## Known limits

- **Passkeys and Touch ID** do not work for the Microsoft sign-in in Electron. The app cancels that prompt, and Microsoft then offers other ways such as the Authenticator app.
- Plenum uses the same internal services as the Teams web app. They are not documented and can change, so a feature can break until the app catches up.
- Your organization decides which apps may access its data. If you are unsure whether you may use Plenum with a work account, ask your IT department.

## Build and contribute

```sh
pnpm install
pnpm run dev
```

You need Node.js 24 and pnpm. [docs/development.md](docs/development.md) explains the architecture, the build commands and the dev setup. [CONTRIBUTING.md](CONTRIBUTING.md) has the rules for pull requests.

Until November 2026 the app was called Teams Everywhere. Existing installations get Plenum as a normal update and keep accounts, sign-ins and settings.

## License

[MIT](LICENSE)
