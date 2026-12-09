# MCP server

Plenum includes a local MCP server. Claude Code, Codex and other MCP clients on the same machine read your Teams data through it, across all signed-in Microsoft accounts. The server cannot send anything or mark anything as read. The only thing it can change is your out-of-office status. Setup is in the [README](../README.md#mcp-server-for-ai-agents).

## Connection

- The server listens only on `127.0.0.1`, port 47311 (dev: 47312), and runs while the app is open. If the port is taken, the app picks a free one and shows the new address.
- The address contains a secret key. "New key" in the settings makes old entries invalid. Afterwards remove the old entry (`claude mcp remove --scope user plenum` or `codex mcp remove plenum`) and run the new command.
- Servers registered under the old name `teams-everywhere` keep working.
- iCloud accounts are not available through the server yet.

## Tools

| Area | Tools |
| --- | --- |
| Accounts and people | `list_accounts`, `search_people` |
| Chats and channels | `list_conversations`, `list_teams`, `get_messages`, `search_messages` |
| Files | `list_files`, `read_file` |
| Calls, activity, calendar | `get_call_history`, `get_activity`, `get_calendar` |
| Mail | `list_mail_folders`, `list_mail`, `search_mail`, `get_mail`, `read_mail_attachment` |
| Out of office | `get_out_of_office`, `set_out_of_office` |

## Details

- `search_messages` and `list_files` read the most recently active conversations from a date on (default: 30 days) and search them locally. This is not a full-text search over the whole archive.
- `read_file` and `read_mail_attachment` also save the file to the temp folder under "Plenum MCP", so the agent can read PDFs and Office files. Files from SharePoint and OneDrive come through Microsoft Graph.
- `search_mail` lets Exchange search the whole mailbox with words or KQL (`from:`, `subject:`, `hasattachments:true`).
- `get_mail` returns HTML mail as readable text, table cells separated by "|" and links with their target.
- While an account has no mail token yet, the mail tools say so in their answer.
- `set_out_of_office` turns on the automatic replies of the mailbox, optionally only between `start` and `end` (ISO 8601, or `15:00` for today). During that time Teams shows the purple "Out of office" status and the reply as a note on your profile. Exchange turns it on and off by itself, so Plenum does not need to be running. Teams picks up the change after a few minutes. Without `account` it applies to all main accounts. Guest tenants share the mailbox of their main account. Replies you leave out stay as they are.
