# Pull requests

- Write title and description in English.
- The title says what changes for the user. It becomes the commit message.
- The description starts with the problem as the user sees it, then the fix in a few sentences. No list of changed files.
- Show the change when a picture helps: before/after screenshots made with example data for visible changes, a diagram (Mermaid renders on GitHub) for changes in structure or flow. Leave it out when it adds nothing, e.g. for a small fix or a text change.
- Agents end the description with `Created with <model> in <tool>.`
- The repo is public: no secrets, customer names, names or addresses of real people, tenant names or host names anywhere in the PR.

<!-- BEGIN:convex-agent-rules -->

## This is NOT the Convex you know

<!-- prettier-ignore -->
This version of Convex may differ from your training data: APIs, conventions and
recommended components may all have changed. Before writing any Convex code,
read `node_modules/convex/docs/what-to-use-when.md` first, then the relevant
guide in `node_modules/convex/docs/`. They match the installed version.

`node_modules/convex/docs/index.md` lists every page.

`npx convex dev` adds this block back if it's removed, so commit it with your
work.

<!-- To turn this off, run npx convex ai-files disable. -->
<!-- END:convex-agent-rules -->
