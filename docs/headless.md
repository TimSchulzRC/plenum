# Headless client

Plenum can run without a window on Linux, macOS and Windows, for example on a home server, a Mac mini in a closet or a Windows PC that stays on. There it keeps your accounts connected and serves the [MCP server](mcp.md) to agents on the same machine, such as Claude Code in a terminal or in T3 Code.

It needs nothing else: no Plenum with a window, no second device. You set it up in a terminal, sign in to Microsoft there, and with [Plenum Sync](server.md) it fetches the accounts and settings you already use elsewhere.

The headless client stays quiet toward Teams, so it does not get in the way of Plenum on your laptop:

- It does not report presence. Teams builds your status from your other devices, so the headless client never keeps you "Available" around the clock.
- It does not register for calls. Calls ring only on your other devices.
- It shows no notifications and does not poll the calendar for them. With the [iPhone app](server.md#notifications) registered for notifications, it forwards new messages, mails and started meetings to the Plenum server, and only then polls the inbox once a minute. Calls ring only on your other devices, so they reach the iPhone from there.
- It has no window, Dock icon, tray icon or agent sidebar, and it does not update itself.

Everything else works as on the desktop: chats, channels, mail, calendar and files stay in sync and are available through the MCP tools and the [iPhone app](server.md#iphone-app). Only `draft_mail` is missing, because it opens the draft in a window.

## Install

The install scripts take the newest build from the [releases](https://github.com/TimSchulzRC/plenum/releases), nightlies included, and check its checksum. They need no admin rights. Running a script again updates Plenum.

### Linux

As your normal user, not as root:

```sh
curl -fsSL https://raw.githubusercontent.com/TimSchulzRC/plenum/main/scripts/install-headless.sh | sh
```

This sets up:

- the app in `~/.local/share/plenum`, unpacked from the AppImage, so it needs no FUSE,
- the command `plenum` in `~/.local/bin`,
- a systemd service `plenum` for your user, which starts with the machine and restarts after a crash.

On Debian and Ubuntu the script installs missing libraries with `apt-get`, which asks for `sudo` once. If your user may not keep services running without a login, it also runs `sudo loginctl enable-linger` once. Without systemd, start Plenum yourself with `plenum serve`.

### macOS

In Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/TimSchulzRC/plenum/main/scripts/install-headless.sh | sh
```

The same script takes the ZIP for your Mac (Apple Silicon or Intel) and sets up:

- the app in `~/.local/share/plenum`, apart from a Plenum in Applications,
- the command `plenum` in `~/.local/bin`,
- a LaunchAgent `io.github.timschulzrc.plenum`, which starts Plenum when you log in to the Mac and restarts it after a crash.

Plenum then runs without a window and without a Dock icon. A LaunchAgent needs a login at the Mac: turn on automatic login on a Mac that should run Plenum after a restart. Installed over SSH without a login at the Mac, the script installs only the app and the command, and you start Plenum with `plenum serve`.

### Windows

In PowerShell:

```powershell
irm https://raw.githubusercontent.com/TimSchulzRC/plenum/main/scripts/install-headless.ps1 | iex
```

This sets up:

- the app in `%LOCALAPPDATA%\Programs\plenum\app`,
- the command `plenum` in `%LOCALAPPDATA%\Programs\plenum\bin`, which the script adds to your `PATH` (open a new console afterwards),
- a scheduled task `Plenum`, which starts Plenum without a window when you log in to Windows.

The Windows build is not signed.

### Options

| Variable | |
| --- | --- |
| `PLENUM_PACKAGE` | File or URL of a package to install instead of the newest release, for example a build from a pull request: the AppImage on Linux, the ZIP on macOS and Windows |
| `PLENUM_HOME` | Folder for the app (and on Windows the command). It has to be a folder of its own, because uninstalling deletes it |
| `PLENUM_BIN` | Folder for the command on Linux and macOS |
| `PLENUM_NO_SERVICE` | `1`: no service, LaunchAgent or scheduled task. Start Plenum yourself with `plenum serve` |

`plenum update` runs the install script again and keeps these settings. Before it touches the installed version, the script starts the new one once with an empty data folder and an MCP port of its own, so a running Plenum keeps running. With a service, the new version then also has to start with your data and a running MCP server. If either fails, the previous version stays or comes back. Without a service, restart Plenum yourself after the update.

## Sign in

Everything happens in the terminal on the machine with Plenum, also over SSH.

### Microsoft accounts

```sh
plenum login
```

Plenum opens the Microsoft sign-in on this machine and shows each page as text, with its fields and buttons. You type your email address, your password (hidden as you type) and the code, or you confirm the sign-in in the Authenticator app. Leave a field empty to see the other options on the page, such as "Sign-in options" or "Can't access your account?". A field that is already filled in keeps its value when you press Enter. If a page has no clear button to submit, Plenum lists its buttons after the fields. If you cancel a new sign-in, Plenum removes the account again, unless Microsoft has already signed it in and Plenum is only connecting it, or Plenum has restarted since and cannot tell: then it stays, and `plenum logout` removes it. When the sign-in is done, Plenum lists the account's guest organizations, and you pick the ones to add. They sign in through the main account, without another sign-in.

`plenum login <address>` signs in exactly that account: Microsoft gets the address filled in. For an account Plenum does not know yet, this adds it.

When Microsoft asks for a new sign-in later (for example after a password change), `plenum status` shows "Sign-in required" with the command for it, and `plenum login` offers to sign in again.

Passkeys and windows that the sign-in page opens on its own do not work here. Microsoft then offers other ways, such as the Authenticator app or a code.

### Plenum Sync

If you already use Plenum on another device with Plenum Sync, sign in to the same Plenum account:

```sh
plenum sync login
```

Plenum asks for your email address and sends a code there. Type the code in the terminal. Plenum then fetches your accounts and settings. The accounts arrive without their sign-ins, which never leave a device, and the command lists what each one still needs:

```text
These accounts still need to sign in here:
  plenum login jane@example.com
  plenum icloud jane@example.org
```

`plenum status` shows the same hints later. `plenum sync status` shows the state of Plenum Sync, `plenum sync logout` signs out and keeps the accounts on this machine.

Removing an account with `plenum logout` while Plenum Sync is on removes it on your other devices too. Plenum says so before it asks.

### iCloud

```sh
plenum icloud
```

asks for your Apple ID and an [app-specific password](https://support.apple.com/102654), which Plenum checks with Apple before it saves it. For an iCloud account that came with Plenum Sync, `plenum icloud <apple id>` asks only for the password.

## Where Plenum keeps what

The data folder holds accounts, sign-ins, settings, the MCP key and the logs:

| System | Data folder |
| --- | --- |
| Linux | `~/.config/Plenum` |
| macOS | `~/Library/Application Support/Plenum` |
| Windows | `%APPDATA%\Plenum` |

Plenum with a window uses the same folder. Only one of the two runs at a time for the same user: a second start ends right away.

- **Microsoft sign-ins** are cookies in the data folder, as on the desktop. Electron does not encrypt cookies. On Linux and macOS the headless client makes the data folder readable only for your user (0700), on Windows `%APPDATA%` already is.
- **Plenum Sync session, iCloud passwords and the address for MCP from anywhere** go into the system keyring when there is one: the login keychain on macOS, DPAPI on Windows, Secret Service or KWallet on a Linux desktop. A Linux server usually has no keyring. There the headless client writes them in plain text into `plenum-account.json`, `icloud.json` and `mcp-remote.json` in the data folder, readable only for your user (0600), as `gh`, Docker or `.netrc` do with their tokens. Anyone who can read these files can read the cookies next to them too. `plenum sync status` says which of the two applies. Plenum with a window stores no session or password without a keyring.

## Connect agents

```sh
plenum mcp
```

shows the MCP server's address and the commands that add it to Claude Code and Codex, for example `claude mcp add --transport http --scope user plenum '<address>'`. The address contains a secret key, which is stored as `token` in `mcp.json` in the data folder.

### From anywhere

With [Plenum Sync](#plenum-sync) signed in, the headless client can also answer requests from claude.ai, the Claude app on your phone and Claude Code on other computers. The requests go through the Plenum server to this machine, which opens no port for it. How that works and what passes through the server is in [MCP from anywhere](server.md#mcp-from-anywhere).

```sh
plenum mcp remote on
```

turns it on and shows the address for claude.ai (Settings › Connectors › custom connector, without OAuth) and the command for Claude Code on another computer. A headless client goes first when several devices answer, so requests reach it even while Plenum with a window runs on your laptop.

- `plenum mcp remote` shows whether it is on and whether this machine answers.
- `plenum mcp remote url` shows the address again.
- `plenum mcp remote rotate` creates a new address after asking. The old one stops working right away.
- `plenum mcp remote off` turns it off. The address answers with 404 until you turn it on again.

The address is shown only on the device that created it. If Plenum with a window created it, `plenum mcp remote rotate` creates one here instead.

### iPhone app

With Plenum Sync signed in, the headless client also answers the [iPhone app](server.md#iphone-app), without the MCP address. It reports to the Plenum server every minute with the accounts signed in here, and goes first when several devices could answer. The switch "This device answers requests" from Plenum with a window has no command here and stays on.

## Commands

| Command | |
| --- | --- |
| `plenum status` | Accounts with their state and what they still need, Plenum Sync, port of the MCP server. Exits with 1 if the MCP server is not running |
| `plenum login [account]` | Add a Microsoft account, or sign in again. With an address exactly that account |
| `plenum tenants [account]` | Add guest organizations of an account |
| `plenum icloud [apple id]` | Add an iCloud account, or type its app-specific password |
| `plenum logout [account]` | Remove an account and its sign-in from this machine |
| `plenum sync login [address]` | Sign in to Plenum Sync with a code by email |
| `plenum sync status` | State of Plenum Sync |
| `plenum sync logout` | Sign out of Plenum Sync, the accounts stay here |
| `plenum mcp` | Commands for Claude Code and Codex |
| `plenum mcp remote [on\|off\|url\|rotate]` | [MCP from anywhere](#from-anywhere): state, turn on or off, show the address, create a new one |
| `plenum update` | Install the newest version (runs the install script again) |
| `plenum uninstall` | Remove Plenum, asks before it deletes accounts and sign-ins |
| `plenum serve` | Run in the foreground instead of as a service |

Logs:

- Linux: `journalctl --user -u plenum`
- macOS: `~/.local/share/plenum/plenum.log`
- all systems: `logs/main.log` in the data folder

When Plenum is not running, the command says how to start it: `systemctl --user start plenum` on Linux, `launchctl kickstart gui/$(id -u)/io.github.timschulzrc.plenum` on macOS, `schtasks /run /tn Plenum` on Windows.

## Uninstall

```sh
plenum uninstall
```

stops and removes the service (LaunchAgent, scheduled task), the app and the command, on Windows also its `PATH` entry. It removes only what the install script wrote: a service or a `plenum` command from elsewhere stays. It asks before it deletes the data folder with your accounts, sign-ins and the MCP key. `PLENUM_PURGE=1` deletes it without asking, `PLENUM_PURGE=0` keeps it. The same scripts also run without Plenum installed:

```sh
curl -fsSL https://raw.githubusercontent.com/TimSchulzRC/plenum/main/scripts/uninstall-headless.sh | sh
```

```powershell
irm https://raw.githubusercontent.com/TimSchulzRC/plenum/main/scripts/uninstall-headless.ps1 | iex
```

## Sign in through a browser

If the sign-in in the terminal gets stuck on a page, there is also a page that shows the sign-in as a picture. You click into it and type as you would in a browser. Plenum listens only on `127.0.0.1`. On another machine, forward the port over SSH and keep the port number the same:

```sh
ssh -L 47311:127.0.0.1:47311 my-server
```

Then open `http://127.0.0.1:47311/server/<token>/` with the token from `mcp.json`. Started in a terminal with `plenum serve`, Plenum prints this address.

## Security

- Anyone who can read `mcp.json` has the key and can read your Teams data through the MCP server. Run Plenum under your own user and do not share that user. `plenum status` does not show the key, only `plenum mcp` does.
- The same goes for `mcp-remote.json` with MCP from anywhere turned on, but from any computer: its address works through the Plenum server. Only `plenum mcp remote url`, `on` and `rotate` show it.
- The `plenum` command talks to Plenum without the key: on Linux and macOS through a socket in the data folder (`plenum.sock`) that only your user can open, on Windows through a named pipe with a random name, which only your user can read from `plenum.pipe` in the data folder. It never sends the key to whatever listens on the MCP port.
- What you type during the sign-in, including your password, goes to Plenum on the same machine, which types it into Microsoft's page. Plenum neither stores nor logs it. Input goes only into the field you saw: Plenum checks the page, the field and its label in the same step as it types. If anything has changed, it types nothing and shows the new page. If the page clears or replaces a value, or moves the cursor away before Plenum presses Enter, nothing is sent and the page shows again. What you type after a page changed is thrown away.
- The code for Plenum Sync goes from the terminal to Plenum and from there to the Plenum server, like the code you type into the settings of Plenum with a window.
- The MCP server and the sign-in accept requests only for `127.0.0.1` and `localhost`, and refuse calls from other websites. To change the key, stop Plenum, delete `token` from `mcp.json` and start it again.
