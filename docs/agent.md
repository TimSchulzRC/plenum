# Agent

The agent in Plenum is Claude Code running on your computer. Plenum starts it through the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) with your own `claude` executable, so it uses your Claude sign-in, your plan and your Claude Code settings. Plenum does not bundle a model, has no API key and never sees your Claude credentials.

## Setup

The agent is an experiment for now. It stays hidden (no sidebar, no page, no sparkle buttons, no ⌘J) until you turn it on under Settings › Labs.

1. Turn on "Agent" under Settings › Labs. Below the switch Plenum shows whether Claude Code is installed and signed in.
2. If Claude Code is missing, Plenum shows the install command for your system with a copy button: `curl -fsSL https://claude.ai/install.sh | bash` on macOS and Linux (or `brew install --cask claude-code` on macOS), `irm https://claude.ai/install.ps1 | iex` or `winget install Anthropic.ClaudeCode` on Windows. Plenum does not run it for you. While the hint is open, Plenum looks for `claude` every few seconds and when you switch back to the window, so after the install it moves on to the sign-in by itself. Anthropic's [setup guide](https://code.claude.com/docs/en/setup) has the other ways.
3. Open the agent with ⌘J. If Claude Code is not signed in, choose "Sign in with a Claude plan" or "Sign in with Anthropic Console". Plenum runs `claude auth login`, your browser opens the Claude sign-in page, and if the page shows a code you paste it into the sidebar.
4. Plenum looks for `claude` in `PATH` (also the one of your login shell, since apps started from the Dock do not get it) and in the usual install folders. Under Settings › Agent you can enter another path and pick a model.

## What the agent gets

- The mail, chat or channel that is open goes with the question, content included, so the agent does not have to search first. A chip above the input shows it. Click the chip to leave it out. Type `@` to attach more mails, chats, channels or people.
- The agent has the same tools as the [MCP server](mcp.md) (chats, channels, files, mail, attachments, calendar, calls, activity, people) for all accounts. They run inside the app, so the MCP server does not have to be on.
- `draft_mail` opens a reply, reply-all, forward or new mail in the editor of the right account, with recipients and quoted thread set as the Reply button sets them. `draft_chat_message` puts a draft into a chat's input. `open_in_plenum` shows a mail or chat. None of them sends anything. You review the draft and send it yourself.
- With the Labs switch for tasks on, the agent also reads and changes Plenum's own tasks, projects, people and databases ([tasks.md](tasks.md)). It can turn a mail into a task with the mail as source, or list what is waiting for a person. These changes stay in Plenum, carry "Agent in Plenum" as origin and can be undone.
- Answers link their sources as `plenum://mail/<account>/<id>`, `plenum://chat/<account>/<id>` or `plenum://item/<id>`. A click opens the mail, chat or entry in Plenum.
- Claude Code loads your user and project settings, MCP servers (for example a task or notes system) and skills. The chat lists servers that fail to connect.

## Permissions

The agent is meant to do things, not to ask for every step. Settings › Agent has three modes:

- **Automatic** (default). Claude Code's auto mode checks each step with its own classifier and asks only when it is unsure. Where Claude Code does not offer auto mode, it asks before changes, and the chat says so.
- **Allow everything.** The agent never asks. It may do anything Claude Code may do on this computer and in your MCP servers.
- **Always ask.** The agent asks before every step that changes something. Reading runs without asking, and so does whatever you allowed in Claude Code itself (allow rules in your Claude Code settings).

Plenum's own tools that read or open a draft never ask, in any mode. The tools that change tasks, projects or people go through the mode like any other change. A single chat can use another mode from the "…" menu in the agent header. The chat then shows the mode above the input until you switch back. The agent runs in its own working folder inside Plenum's app data, not in one of your projects.

## Sidebar and page

The agent opens in two places. ⌘J or the sparkle in the title bar opens it as a sidebar next to whatever is open, and the open mail or chat goes with the question. The agent also has its own page under Files in the left bar (⌘7). It lists your chats on the left and shows the selected chat at full height. Both show the same chats. On the page the sidebar stays closed. When the agent opens a draft or you click one of its links there, Plenum switches to the mail or chat and keeps the conversation open in the sidebar next to it.

The chat list works like the one in T3 Code, on the page and behind the clock button in the sidebar. "Waiting for you" on top holds chats that ask for your approval, then chats with an answer you have not seen yet (marked with a dot), then the rest. Below, folded by default, are the chats that are still working. Once they finish they move back up. Hover a chat and click the check mark when you are done with it. It moves to "Done" at the bottom, and a new question opens it again.

Each step the agent takes (reading a mail, searching, opening a draft) shows as a line while it runs. Once the answer arrives, those steps fold into one line such as "3 steps". Click it to see them again.

## Chats

Chats are kept in Plenum's app data (`agent/`) and continue the same Claude Code session, also after a restart. The Claude Code process stops after 10 minutes without a question and resumes on the next one.

## Privacy

Your questions and whatever the agent reads go to Anthropic through Claude Code, as when you use Claude Code in the terminal. Plenum's usage data only counts that the agent was used and which Plenum tools it called, never questions, answers or content (see [analytics.md](analytics.md)).
