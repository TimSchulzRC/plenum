# Tasks, projects, people and companies

Plenum keeps your own tasks, projects, people and companies next to mail and chats. A task can come straight from a mail or a chat message and remembers where it came from. A person collects the mails, chats and meetings you had with them, and a company does the same for all its people. Everything stays on this computer, and the agent and the MCP server can read and change it.

The feature is an experiment. Turn it on under Settings › Labs ("Tasks, projects and people"). It then appears in the left bar (⌘8) and as buttons on mails and chat messages. While the switch is off, Plenum does not load the data at all.

## What you see

- **Today** lists what is overdue, due today, waiting for someone else, in progress and due in the next 7 days, plus what you finished today. It shows tasks assigned to you and tasks without an assignee. "You" is the person whose email matches one of your accounts. If there is none yet, Today offers to create it.
- **Quick capture** on top of Today and every list turns one line into a task: `Send quote #Website @Anna friday !` sets the project, the assignee, the due date and the priority (`!` high, `!!` urgent). The chips below the line show what it understood before you press Enter.
- **All tasks, Projects, People, Companies** and each custom database have a page with three layouts: list, board and table. Each page has a search, a status filter, grouping and sorting, and remembers its layout. On the board you drag cards between columns. The columns come from the status, a select or a single relation such as the project. A board by status shows every status, done ones included, so it has no status filter.
- **The panel** on the right edits one entry: fields, a Markdown description and the history of who changed what. A project shows its tasks, the share that is done and everyone involved, grouped by company. A person shows the tasks waiting for them and their recent mails, chats and meetings across all accounts. A company shows its open tasks and the recent mails, chats and meetings of its people.

## From mail and chat

- A mail has "Create task from this mail" in its toolbar. A chat or channel message has "Create task" in its "…" menu. Both open a dialog with the title filled in (subject or first sentence) and the source attached. You can change the fields before saving.
- The source is stored as a reference: account, mail or message ID, subject or chat title, sender and time. The content stays at Microsoft. A click on the source chip opens the mail, or the chat scrolled to that message. For a reply in a channel it opens the thread and highlights the reply.
- The profile card of a person in chats and mail has "Save as person" or "Open person". Plenum fills in name, email, job title and the Microsoft account link, and the company if the email domain matches one.

## Model

Types are data. Plenum ships four system types, Task, Project, Person and Company, with fixed core fields that the app relies on:

| Type | Core fields |
| --- | --- |
| Task | Status (Open, In progress, Done, Dropped), Due, Priority, Assignee, Project, Waiting for, Source |
| Project | Status (Planned, Active, Paused, Done, Dropped), Period, Owner, Customer, Companies involved, People involved, Progress, Tasks |
| Person | Email, Company, Position, Phone, Last contact, Microsoft account, Tasks, Owner of, Involved in |
| Company | Relationship (Customer, Prospect, Partner, Service provider, Supplier, Former), Website, Phone, Last contact, People, Projects as customer, Involved in |

Core fields cannot be deleted or change their kind. Their names and the built-in options come from the translation until you rename them. You can add your own fields to every type and your own status options, each in one of the groups open, active or done.

Custom databases ("Quotes", "Contracts", "Books") hold everything else. They get the same layouts and panel. Field kinds are text, number, date, period, checkbox, select, relation, link, email, phone and source, plus one status per database, which makes entries completable and puts them on the board.

A relation can have an inverse side in the target: a relation "Customer" from Quotes to People can show "Quotes" on each person. The inverse side stores nothing. It reads the entries that point to this one, and editing it writes to the other side. Project ↔ tasks, person ↔ assigned tasks, person ↔ owned projects, company ↔ people and project ↔ companies and people involved work the same way.

Last contact is computed, not stored: the newest mail with the person, 1:1 chat, or past meeting with at most 12 attendees. For a company it is the newest of its people. Plenum refreshes it in the background when you open the people or companies page, at most every 6 hours per person, and caches it in `items/contacts.json`.

## Companies and who is involved

A customer is not a type of its own. "Customer" is how a company relates to you, and that changes: a prospect becomes a customer, a partner can be a customer at the same time. So a company has a relationship field with several values, and "my customers" is the companies list filtered or grouped by it.

Projects often involve more parties than the customer: a partner who brought the project in, other service providers of the customer, each with their own project lead or sales contact. A project records this in three fields:

- **Customer**: the company the project is for.
- **Companies involved**: partners and service providers working on it.
- **People involved**: everyone you deal with in the project. Each person belongs to one company, and their position (project lead, sales) is on the person.

The project panel shows them as "People involved by company": the customer first, then the companies involved, then companies that only take part through one of their people, and people without a company last. A company's page lists its projects as customer and the projects it is involved in, and its people list their projects too.

Plenum matches people to companies by email domain. The domains of a company come from its website and the addresses of its people. Free mail domains such as gmail.com or web.de never count. A new person gets the company whose domain matches, unless the match is ambiguous or a company is given explicitly. A company page offers to assign existing people without a company whose address matches.

## Storage

The data lives in the app's data folder under `items/`, behind a narrow interface (`src/main/items/store.ts`), so a sync server or a CRDT core can replace it later.

- `changes.jsonl` gets every change first, as one line with its origin and the full entry afterwards, synced to disk with fsync. It is also the history.
- `items.json` holds the full state with the number of the last change in it. Plenum writes it two seconds after the last change, atomically through a temporary file and a rename, and keeps the previous version as `items.json.bak`.
- On start Plenum reads the state and replays the newer changes, so a crash loses nothing that was confirmed. A torn last line is skipped. Past 4 MB the log moves to `changes.1.jsonl`.
- Entries have stable IDs (`i_…`), creation and change times and the origin of each change. Deleting is soft: deleted entries stay restorable, and the notice after deleting offers Undo.
- The files carry a schema version. Data from a newer Plenum version opens read-only.

## Agent and MCP

The agent in Plenum and MCP clients such as Claude Code get these tools (see [mcp.md](mcp.md)):

| Tools | What they do |
| --- | --- |
| `list_databases` | types with their fields, options and counts |
| `search_items`, `get_item` | filter by text, status, due date, assignee ("mine") and any field; full entry with relations, sources and history |
| `create_item`, `update_item` | values by field name; a source by mail or message ID, which the tool resolves and stores like the buttons do |
| `delete_item`, `restore_item` | soft delete and undo |
| `create_database`, `update_database` | new databases, fields, options and inverse relations; `update_database` applies all its changes or none |
| `get_changes` | what changed since a cursor or a time, with origin, so an agent can see what you did by hand |

- Every change carries its origin: you, the agent in Plenum, or the MCP client under the name it reports (`agent:claude-code`, for example). The history in the panel shows it.
- The tools only write to Plenum's own data. They never send a mail or message and never answer an invitation.
- In the agent, reading never asks. Writing tools are left to Claude Code's auto mode, and "Always ask" asks before each one.
- Answers link entries as `plenum://item/<id>`. A click opens the entry in Plenum.

## Not yet

- Notes. The model has room for them: a note would be another system type with a Markdown body, and relations and sources already work across types.
- Sync between computers. The store interface is ready for it, the data stays local for now.
- Recurring tasks, reminders for due dates, and tasks from calendar events (the source kind exists).
- Saved views with their own filters. Each page remembers one layout.
