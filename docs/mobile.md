# iPhone app

The iPhone app shows the same accounts as Plenum on the Mac: calendar, chats, mail, activity and call history from all Microsoft and iCloud accounts in one place, with notifications you can turn off per account, per kind, per person and per chat. It is a native app built with Expo and React Native in `apps/mobile` (how to build and run it: [apps/mobile/README.md](../apps/mobile/README.md)). Android is not built yet.

## How it gets its data

The app gets its data in one of two ways, or both at once:

- **Signed in to Microsoft directly.** You sign in to a Microsoft work or school account in a sign-in window inside the app. The app then loads calendar, chats and mail itself, the same way Plenum on the Mac does. No other device and no Plenum account are needed.
- **Through a Plenum account.** The app asks a running Plenum on your Mac, PC or home server through the [Plenum server](server.md#iphone-app). This is the only way to get notifications for new messages and mail while the app is closed.

On first start the app offers both. Settings › Accounts › "Add Microsoft account" adds more direct accounts, and Settings › Plenum account signs in to Plenum later. If an account is both signed in directly and known to a Plenum device, the app answers it itself.

### Signed in directly

The app uses the same sign-in as Plenum on the Mac (the public client of Teams on the web, PKCE in `src/main/engine/silent-auth.ts`). The sign-in window is a web view. After you pick the account, the app gets its tokens silently from the same sign-in and renews them with a hidden web view while it is open. The code that talks to Teams, Outlook and Graph is the desktop code (`TeamsAccountCore` in `src/main/teams-account.ts`), with `fetch` instead of an Electron session (`apps/mobile/src/direct`).

- The app keeps only the account's address and tenant in the keychain, no tokens. The sign-in lives in the web view's cookies. When Microsoft wants you to sign in again, the lists show a banner. Tap it to sign in.
- The app syncs only while it is open. iOS suspends it in the background, so there are no notifications for new messages from a direct account. Calendar reminders still work.
- Guest tenants and iCloud are not available directly yet. Both still come through a Plenum account.
- Removing a direct account deletes its loaded data and reminders from the phone. Removing the last one also opens Microsoft's sign-out page in the hidden web view. If more than one account was ever signed in there, Microsoft may want you to pick the account to sign out, and the sign-in cookies stay until they expire.
- Signing out of the Plenum account keeps the direct accounts, their data and their reminders.
- Some organizations only let Microsoft Edge with Intune app protection open Microsoft 365 on iOS (a Conditional Access policy). For an account like that, the sign-in window shows "You must use Microsoft Edge" and stops. The app does not get around the policy. Add that account through a Plenum account instead, from a Mac or PC where it is signed in.

### Through a Plenum account

Plenum signs in to Microsoft with the browser session inside the app on your Mac, PC or the [headless client](headless.md). Microsoft sends no pushes to third-party apps, so a running Plenum watches for new messages and forwards them:

```mermaid
flowchart LR
  I[iPhone app] -- request --> S[(Plenum server)]
  S -- request --> P[Plenum on Mac, PC or home server]
  P -- Teams, Outlook, Graph, iCloud --> M[Microsoft, Apple]
  P -- result --> S -- result --> I
  P -- new message, mail, call --> S -- APNs --> I
```

This means:

- For accounts that aren't signed in directly, at least one Plenum with your Plenum account must be running and online, with "This device answers requests" on (Settings › Plenum Sync, on by default). A [headless client](headless.md) on a home server or VPS is the best fit, because it runs all the time. The server prefers it over a Mac that might be asleep.
- The app keeps the last result of everything it loaded on the phone. Without a reachable Plenum it shows that state and says so.
- Each account answers from a device where it is signed in. If the Mac has an iCloud account the server does not, the app gets iCloud from the Mac.
- Sending a chat message, replying to a mail or answering an invitation runs on that device with its sign-in, the same as on the Mac.

## Calendar

The menu at the top right switches between five views, like Calendar on the iPhone. The app keeps the last choice.

- **List.** Events by day, starting at the chosen day. The week strip and the title follow the day at the top of the list. Tap a day in the strip to start the list there, even if it has no events. "Earlier events" loads four weeks back, scrolling down loads more ahead.
- **Day, 3 days and week.** A time grid with all-day events on top and a red line for now. Overlapping events share the width. Swipe left or right to page. In the 3-day and week view, tap a day's header to open it in the day view.
- **Month.** The month as a grid with a dot per calendar for days with events, the chosen day's events below. Swipe left, right, up or down for the next or previous month. Tap the chosen day again to open it in the day view.

"Today" jumps back to today in every view, "Go to date" in the same menu opens a date picker. The app loads events in fixed four-week blocks (`apps/mobile/src/logic/calendar-views.ts`), so paging and switching views reuse what is already on the phone. It always loads the next four weeks too, because the reminders come from them.

## Notifications

Notifications for new messages and mail need a Plenum account. A running Plenum forwards new chat and channel messages, mentions, new mails, started meetings and incoming calls (Plenum with a window only) while an iPhone with your Plenum account has notifications on. The server checks the settings from the app and sends the notification through Apple's push service (APNs). With several Plenum instances running, each event still arrives once.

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
