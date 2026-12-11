# Pull requests

- Write title and description in English.
- The title says what changes for the user. It becomes the commit message.
- The description starts with the problem as the user sees it, then the fix in a few sentences. No list of changed files.
- Show the change when a picture helps: before/after screenshots made with example data for visible changes, a diagram (Mermaid renders on GitHub) for changes in structure or flow. Leave it out when it adds nothing, e.g. for a small fix or a text change.
- Agents end the description with `Created with <model> in <tool>.`
- The repo is public: no secrets, customer names, names or addresses of real people, tenant names or host names anywhere in the PR.

# Mac dev builds

- PR-Build builds the macOS dev app only for pull requests with the label `mac-build`. GitHub has few Mac runners, so a Mac build often waits 5 to 15 minutes or is cancelled without running.
- Add the label only when someone will test the change on a Mac, and only once the branch is ready for that. Every later push builds again, so avoid rebasing a labeled PR without need.
- The Mac build is not a required check. Don't wait for it unless you need its download.
