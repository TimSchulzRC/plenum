# Server mode

Plenum can run without a window on a Linux server, for example a home server. There it keeps your accounts connected and serves the [MCP server](mcp.md) to agents on the same machine, such as Claude Code running in a terminal or in T3 Code.

The server stays quiet toward Teams, so it does not get in the way of Plenum on your laptop:

- It does not report presence. Teams builds your status from your other devices, so the server never keeps you "Available" around the clock.
- It does not register for calls. Calls ring only on your other devices.
- It shows no notifications and does not poll the inbox or calendar for them.
- It has no window, tray icon or agent sidebar, and it does not update itself.

Everything else works as on the desktop: chats, channels, mail, calendar and files stay in sync and are available through the MCP tools.

## Start

```sh
./Plenum-<version>-linux-x86_64.AppImage --server --ozone-platform=headless
```

With the `.deb`, run `plenum --server --ozone-platform=headless`. Without FUSE, set `APPIMAGE_EXTRACT_AND_RUN=1`. `--ozone-platform=headless` lets Chromium run without an X server and has to be on the command line. On a machine with a display (or under `xvfb-run`), `--server` alone is enough. `PLENUM_SERVER=1` has the same effect as `--server`.

Started in a terminal, Plenum prints two addresses:

```
Plenum: MCP server: http://127.0.0.1:47311/mcp/<key>
Plenum: Accounts and sign-in: http://127.0.0.1:47311/server/<key>/
```

The first one is for the agents. Register it with `claude mcp add --transport http --scope user plenum '<address>'`. The second one is the page for accounts and sign-in. Both contain the same secret key, which is stored as `token` in `mcp.json` in the data folder (`~/.config/Plenum`). Without a terminal, for example as a service, Plenum prints only the port and the path of `mcp.json`, so the key does not end up in the log. The addresses are then `http://127.0.0.1:<port>/mcp/<token>` and `http://127.0.0.1:<port>/server/<token>/`.

## Sign in

The server listens only on `127.0.0.1`. To open the page from your laptop, forward the port over SSH and keep the port number the same:

```sh
ssh -L 47311:127.0.0.1:47311 my-server
```

Then open the second address in your browser. "Add account" opens the Microsoft sign-in on the server and shows it on the page as a picture. Click into it and type as usual, including the code or the confirmation in the Authenticator app. The picture disappears once Microsoft has signed you in. Under "Guest organizations" you can add the guest tenants of an account, which sign in through the main account without another sign-in.

When Microsoft asks for a new sign-in later (for example after a password change), the account shows "Sign-in required" and gets a "Sign in" button again.

Passkeys and windows that the sign-in page opens on its own do not work on the server. Microsoft then offers other ways such as the Authenticator app.

## Run as a service

A user service starts Plenum with the server and restarts it after a crash:

```ini
# ~/.config/systemd/user/plenum.service
[Unit]
Description=Plenum server
After=network-online.target

[Service]
ExecStart=%h/Applications/Plenum.AppImage --server --ozone-platform=headless
Environment=APPIMAGE_EXTRACT_AND_RUN=1
Restart=on-failure

[Install]
WantedBy=default.target
```

```sh
systemctl --user enable --now plenum
loginctl enable-linger "$USER"   # keeps the service running without a login
journalctl --user -u plenum      # shows the port and the path of mcp.json
```

Updates are manual: replace the AppImage and run `systemctl --user restart plenum`.

## Security

- The sign-in cookies live in the data folder, as on the desktop, protected by the file permissions of your user.
- Anyone who can read `mcp.json` has the key and can read your Teams data through the MCP server. Run Plenum under your own user and do not share that user.
- What you type on the sign-in page, including your password, goes through the SSH tunnel to Plenum on the server, which types it into Microsoft's page. Plenum neither stores nor logs it.
- The page and the MCP server accept requests only for `127.0.0.1` and `localhost`, and refuse calls from other websites. "New key" does not exist on the server yet: to change the key, stop Plenum, delete `token` from `mcp.json` and start it again.
