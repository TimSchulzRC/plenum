# Server mode

Plenum can run without a window on a Linux server, for example a home server. There it keeps your accounts connected and serves the [MCP server](mcp.md) to agents on the same machine, such as Claude Code running in a terminal or in T3 Code.

The server stays quiet toward Teams, so it does not get in the way of Plenum on your laptop:

- It does not report presence. Teams builds your status from your other devices, so the server never keeps you "Available" around the clock.
- It does not register for calls. Calls ring only on your other devices.
- It shows no notifications and does not poll the inbox or calendar for them.
- It has no window, tray icon or agent sidebar, and it does not update itself.

Everything else works as on the desktop: chats, channels, mail, calendar and files stay in sync and are available through the MCP tools.

## Install

As your normal user, not as root:

```sh
curl -fsSL https://raw.githubusercontent.com/TimSchulzRC/plenum/main/scripts/install-server.sh | sh
```

The script installs the newest Linux build from the [releases](https://github.com/TimSchulzRC/plenum/releases), nightlies included, and checks its checksum. It sets up:

- the app in `~/.local/share/plenum`, unpacked, so it needs no FUSE,
- the command `plenum` in `~/.local/bin`,
- a systemd service `plenum` for your user, which starts with the machine and restarts after a crash.

On Debian and Ubuntu it installs missing libraries with `apt-get`, which asks for `sudo` once. If your user may not keep services running without a login, it also runs `sudo loginctl enable-linger` once. Without systemd, start Plenum yourself with `plenum serve`.

`PLENUM_APPIMAGE=<file or URL>` installs a specific AppImage instead, for example a build from a pull request. `PLENUM_HOME` and `PLENUM_BIN` choose other folders for the app and the command. `PLENUM_HOME` has to be a folder of its own, because uninstalling deletes it.

`plenum update` runs the script again. Before it touches the installed version, the script starts the new one once with an empty data folder and an MCP port of its own, so a running Plenum keeps running. With the service, the new version then also has to start with your data and a running MCP server. If either fails, the previous version stays or comes back. Without systemd, restart Plenum yourself after the update.

## Sign in

```sh
plenum login
```

Sign in right in the terminal: Plenum opens the Microsoft sign-in on the server and shows each page as text, with its fields and buttons. You type your email address, your password (hidden as you type) and the code, or you confirm the sign-in in the Authenticator app. Leave a field empty to see the other options on the page, such as "Sign-in options" or "Can't access your account?". A field that is already filled in keeps its value when you press Enter. If a page has no clear button to submit, Plenum lists its buttons after the fields. If you cancel a new sign-in, Plenum removes the account again, unless Microsoft has already signed it in and Plenum is only connecting it, or Plenum has restarted since and cannot tell: then it stays, and `plenum logout` removes it. When the sign-in is done, Plenum lists the account's guest organizations, and you pick the ones to add. They sign in through the main account, without another sign-in.

When Microsoft asks for a new sign-in later (for example after a password change), `plenum status` shows "Sign-in required" and `plenum login` offers to sign in again.

Passkeys and windows that the sign-in page opens on its own do not work on the server. Microsoft then offers other ways, such as the Authenticator app or a code.

## Connect agents

```sh
plenum mcp
```

shows the MCP server's address and the commands that add it to Claude Code and Codex, for example `claude mcp add --transport http --scope user plenum '<address>'`. The address contains a secret key, which is stored as `token` in `~/.config/Plenum/mcp.json`.

## Commands

| Command | |
| --- | --- |
| `plenum status` | Service, accounts with their state, port of the MCP server. Exits with 1 if the MCP server is not running |
| `plenum login [account]` | Add a Microsoft account, or sign in again |
| `plenum tenants [account]` | Add guest organizations of an account |
| `plenum logout [account]` | Remove an account and its sign-in from the server |
| `plenum mcp` | Commands for Claude Code and Codex |
| `plenum update` | Install the newest version (runs the install script again) |
| `plenum uninstall` | Remove Plenum, asks before it deletes accounts and sign-ins |
| `plenum serve` | Run in the foreground instead of as a service |

The service writes its log to the journal: `journalctl --user -u plenum`.

## Uninstall

```sh
plenum uninstall
```

stops and removes the service, the app and the command. It removes only what the install script wrote: a service or a `plenum` command from elsewhere stays. It asks before it deletes `~/.config/Plenum` with your accounts, sign-ins and the MCP key. The same script also runs without Plenum installed:

```sh
curl -fsSL https://raw.githubusercontent.com/TimSchulzRC/plenum/main/scripts/uninstall-server.sh | sh
```

## Sign in through a browser

If the sign-in in the terminal gets stuck on a page, there is also a page that shows the sign-in as a picture. You click into it and type as you would in a browser. The server listens only on `127.0.0.1`, so forward the port over SSH from your laptop and keep the port number the same:

```sh
ssh -L 47311:127.0.0.1:47311 my-server
```

Then open `http://127.0.0.1:47311/server/<token>/` with the token from `mcp.json`. Started in a terminal with `plenum serve`, Plenum prints this address.

## Security

- The sign-in cookies live in the data folder, as on the desktop, protected by the file permissions of your user.
- Anyone who can read `mcp.json` has the key and can read your Teams data through the MCP server. Run Plenum under your own user and do not share that user. `plenum status` does not show the key, only `plenum mcp` does.
- The `plenum` command talks to the server through a socket in the data folder (`plenum.sock`) that only your user can open. It needs no key for that, so it never sends one to whatever listens on the MCP port.
- What you type during the sign-in, including your password, goes to Plenum on the same machine, which types it into Microsoft's page. Plenum neither stores nor logs it. Input goes only into the field you saw: Plenum checks the page, the field and its label in the same step as it types. If anything has changed, it types nothing and shows the new page. If the page clears or replaces a value, or moves the cursor away before Plenum presses Enter, nothing is sent and the page shows again. What you type after a page changed is thrown away.
- The MCP server and the sign-in accept requests only for `127.0.0.1` and `localhost`, and refuse calls from other websites. To change the key, stop Plenum (`systemctl --user stop plenum`), delete `token` from `mcp.json` and start it again.
