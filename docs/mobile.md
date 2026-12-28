# iPhone app

The iPhone app shows the same accounts as Plenum on the Mac: calendar, chats, mail, activity and call history from all Microsoft and iCloud accounts in one place, with notifications you can turn off per account, per kind, per person and per chat. It is a native app built with Expo and React Native in `apps/mobile` (how to build and run it: [apps/mobile/README.md](../apps/mobile/README.md)). Android is not built yet.

## How it gets its data

Plenum signs in to Microsoft with the browser session inside the app on your Mac, PC or the [headless client](headless.md). A phone cannot reuse that session, and Microsoft sends no pushes to third-party apps. So the iPhone app never talks to Microsoft. It signs in to your Plenum account and asks a running Plenum through the [Plenum server](server.md#iphone-app):

```mermaid
flowchart LR
  I[iPhone app] -- request --> S[(Plenum server)]
  S -- request --> P[Plenum on Mac, PC or home server]
  P -- Teams, Outlook, Graph, iCloud --> M[Microsoft, Apple]
  P -- result --> S -- result --> I
  P -- new message, mail, call --> S -- APNs --> I
```

This means:

- At least one Plenum with your Plenum account must be running and online, with "This device answers requests" on (Settings › Plenum Sync, on by default). A [headless client](headless.md) on a home server or VPS is the best fit, because it runs all the time. The server prefers it over a Mac that might be asleep.
- The app keeps the last result of everything it loaded on the phone. Without a reachable Plenum it shows that state and says so.
- Each account answers from a device where it is signed in. If the Mac has an iCloud account the server does not, the app gets iCloud from the Mac.
- Sending a chat message, replying to a mail or answering an invitation runs on that device with its sign-in, the same as on the Mac.

## Notifications

A running Plenum forwards new chat and channel messages, mentions, new mails, started meetings and incoming calls (Plenum with a window only) while an iPhone with your Plenum account has notifications on. The server checks the settings from the app and sends the notification through Apple's push service (APNs). With several Plenum instances running, each event still arrives once.

- In the app under Settings › Notifications: on/off, preview, kinds, and per account. Long-press a chat to mute it or the person. In a mail, the … menu mutes its sender.
- With preview off, neither sender nor text leave the Plenum device. The notification then only says "New message" and the account.
- Calendar reminders don't need the server: the app schedules them on the phone from the events it loaded.
- What passes through the server and what stays is in [server.md](server.md#notifications).

### Server setup

Notifications need a paid Apple Developer account. Create an APNs key under Certificates, Identifiers & Profiles › Keys (with "Apple Push Notifications service"), then set on the Convex deployment:

| Variable | Value |
| --- | --- |
| `APNS_KEY_ID` | Key ID of the APNs key |
| `APNS_TEAM_ID` | Team ID of the Apple Developer account |
| `APNS_PRIVATE_KEY` | Contents of the downloaded `.p8` file |

The same key works for the sandbox (debug builds from Xcode) and production (TestFlight, App Store). The app tells the server which one its token belongs to. Without these variables the server sends nothing and logs that once per attempt. Builds with a free Personal Team leave out the push entitlement (`PLENUM_IOS_PUSH=0`) and only get calendar reminders.

## Limits

- No calls. Meetings open in the Teams app or the browser with "Join". Call history is there.
- No files from OneDrive and SharePoint yet, and no mail attachments.
- New data shows up when you open a screen, pull to refresh, or every few seconds while a chat is open. The app gets no live updates from the server.
- The phone gets a notification even while you read the same chat on the Mac.
- iCloud accounts get no notifications for new mail, only event reminders. Plenum doesn't watch iCloud inboxes for new mail.
- Search finds mails only among those the app has already loaded, not in the whole mailbox.
