# MCP server

Plenum includes a local MCP server. Claude Code, Codex and other MCP clients on the same machine read your Teams data through it, across all signed-in Microsoft accounts. The server cannot send anything or mark anything as read. It can open mail drafts for you to send, and it can change your out-of-office status. Setup is in the [README](../README.md#mcp-server-for-ai-agents).

## Connection

- The server listens only on `127.0.0.1`, port 47311 (dev: 47312), and runs while the app is open. If the port is taken, the app picks a free one and shows the new address.
- In the headless client, Plenum runs without a window and the MCP server is always on, see [headless.md](headless.md).
- The address contains a secret key. "New key" in the settings makes old entries invalid. Afterwards remove the old entry (`claude mcp remove --scope user plenum` or `codex mcp remove plenum`) and run the new command.
- Servers registered under the old name `teams-everywhere` keep working.
- With Plenum Sync, the same tools are reachable from anywhere through the Plenum server: claude.ai, the Claude app and Claude Code on other computers. See [MCP from anywhere](server.md#mcp-from-anywhere). Paths such as `saved_to` then point to files on the device that answered.
- iCloud accounts are not available through the server yet.

## Tools

| Area | Tools |
| --- | --- |
| Accounts and people | `list_accounts`, `search_people` |
| Everything with one person | `get_person_timeline` |
| Chats and channels | `list_conversations`, `list_teams`, `get_messages`, `search_messages` |
| Files | `search_drive`, `list_drive_locations`, `list_drive_folder`, `list_files`, `read_file` |
| Calls, activity, calendar | `get_call_history`, `get_call_notes`, `get_activity`, `get_calendar` |
| Mail | `list_mail_folders`, `list_mail`, `search_mail`, `get_mail`, `read_mail_attachment`, `draft_mail` |
| Out of office | `get_out_of_office`, `set_out_of_office` |

## Details

- `search_messages` and `list_files` read the most recently active conversations from a date on (default: 30 days) and search them locally. This is not a full-text search over the whole archive.
- `search_drive` searches OneDrive, SharePoint and the files of Teams channels with Microsoft Search, including the text inside files. Each hit has a `snippet` with the matching passage. It understands KQL (`filetype:docx`, `author:"…"`, `LastModifiedTime>=2026-01-01`). If Microsoft Search is turned off in the tenant, it only searches file names in your own OneDrive.
- `list_drive_locations` lists your OneDrive, recent and shared files, your teams and the SharePoint sites you can open. `list_drive_folder` lists one of them, a channel's files or a folder, 200 entries per call with `next_cursor` for more.
- `read_file` takes `drive_id` and `item_id` from those tools, or the `url` of a file or image from a message. Word, PowerPoint, RTF and OpenDocument text files from OneDrive and SharePoint come as PDF, converted by Microsoft Graph (`format: auto`). `format: pdf` converts Excel too, `format: original` returns the file unchanged.
- `read_file` and `read_mail_attachment` also save the file to the temp folder under "Plenum MCP", so the agent can read PDFs and Office files. Files from SharePoint and OneDrive come through Microsoft Graph. The token never goes to SharePoint: downloads use the pre-signed address from Graph.
- Files in guest tenants are not available yet.
- `get_call_history` gives each call its start (`time`, including ringing) and, for calls that were answered, the conversation from pickup to hang-up (`from`, `to`, `duration_sec`). With `since` and `until` an agent reads the calls of one day, e.g. for time tracking.
- `get_call_notes` reads the notes Plenum took of calls and meetings on this Mac (Settings › Labs › "Take notes of calls"): who was there, when, and the summary with key points, decisions and tasks. With `note_id` it returns the whole transcript with speaker and time. Without the experiment, or on Linux, it says that notes are off.
- `get_person_timeline` lists everything with one person in time order, newest last: the 1:1 chat, their and your messages in group and meeting chats, mails from and to them, calls, call notes and meetings, including the next 14 days. `person` takes a name, a mail address or an id from `search_people` or `get_call_history`. Plenum looks for the person among your chat partners first, then in the directory. If a name fits several people, the tool lists them and asks for the full name, address or id. It reads every 1:1 chat with the person and the 8 most recently active group and meeting chats, and searches mail with `participants:`. Group calls count for everyone who was in them.
- Agents use `get_person_timeline` to check whether a task, promise or request still holds. The server instructions tell them to look at what came after the source, in every channel, before they report something as open. Example: a call note says you will call Anna back, and Anna wrote in chat afterwards that this is no longer needed.
- `get_call_history` and `get_call_notes` add `later_chat` when the last message in the chat with the other side came after the call ended. This comes from the chat list and costs no extra request. Call and system events do not count, so when a later call covers a message, only `get_person_timeline` shows it.
- `search_mail` lets Exchange search the whole mailbox with words or KQL (`from:`, `subject:`, `hasattachments:true`).
- `get_mail` returns HTML mail as readable text, table cells separated by "|" and links with their target.
- While an account has no mail token yet, the mail tools say so in their answer.
- `draft_mail` opens a new mail, reply, reply-all or forward in Plenum's editor, the same way the agent in the app does. For replies it takes the `message_id` from `get_mail` or `list_mail` and fills in recipients, subject and the quoted thread. Plenum adds your signature and saves the draft to Drafts right away, so it also shows up in Outlook. Nothing is sent: you review the draft and send it yourself. If Plenum's window is closed, it opens again with the draft. The [headless client](headless.md) has no window and no `draft_mail`. Attachments are local paths from the "Plenum MCP" temp folder, e.g. `saved_to` from `read_file`. An agent copies other files into that folder first, so its own file permissions apply.
- `set_out_of_office` turns on the automatic replies of the mailbox, optionally only between `start` and `end` (ISO 8601, or `15:00` for today). During that time Teams shows the purple "Out of office" status and the reply as a note on your profile. Exchange turns it on and off by itself, so Plenum does not need to be running. Teams picks up the change after a few minutes. Without `account` it applies to all main accounts. Guest tenants share the mailbox of their main account. Replies you leave out stay as they are.
