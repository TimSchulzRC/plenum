# Contributing

Thanks for wanting to improve Plenum. Bug reports, ideas and pull requests are welcome, in English or German.

## Bugs and ideas

Use the templates under [Issues](https://github.com/TimSchulzRC/plenum/issues/new/choose). Before you attach logs, remove names, mail addresses and message contents. The log is at `~/Library/Application Support/Plenum/logs/main.log`, with `pnpm run dev` at `~/Library/Application Support/Plenum (dev)/logs/main.log`.

Please do not report security problems in public. [SECURITY.md](SECURITY.md) says how.

## Developing

```sh
pnpm install
pnpm run dev
```

The dev variant has its own accounts and sign-ins and runs next to the installed app without touching its data. [docs/development.md](docs/development.md) describes the setup and the architecture.

Before every pull request:

```sh
pnpm run typecheck
pnpm test
pnpm run build
```

CI checks this on every pull request.

## Pull requests

- One topic per pull request. Small changes get merged faster.
- Write title and description in English. Start with the problem as the user sees it, then the fix in a few sentences.
- Visible changes need before and after screenshots with example data, never with real chats or names.
- If you change call code in `src/main/calling/`, test a real call or meeting.
- Texts in the interface go through `t()` with the German text as the key, plus the English entry in `src/shared/i18n/en/`.
- Add dependencies only when doing without them would take much more work.
- New usage events never carry contents, names or IDs and are listed in [docs/analytics.md](docs/analytics.md).
- The repo is public. Keep secrets, customer names, tenant names, host names and data of real people out of code, tests and pull requests.

## Releases

Nightlies are built from `main` by themselves. The maintainer creates stable releases. The process is in [docs/releasing.md](docs/releasing.md) (German).
