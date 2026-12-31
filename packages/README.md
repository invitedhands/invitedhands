# A map of the code

TypeScript that Node.js runs directly, without a build step. Two programs take part: the noticeboard (`board`) and the one on the computers of volunteers and maintainers (`companion`). `protocol` holds the rules that both share.

## The packages

| Folder | What it is | Uses |
| --- | --- | --- |
| [`protocol`](protocol/src) | The rules as pure functions: the maintainer's file, what a change may touch, the gate that decides, signatures. No network and no disk | nothing of ours |
| [`interop`](interop/src) | Files and formats of other platforms, and the words that a volunteer's assistant gets | `protocol` |
| [`github`](github/src) | Everything that asks GitHub, and the check of a pull request | `protocol`, `interop` |
| [`board`](board/README.md) | The noticeboard: hands out jobs, collects results, signs. Runs at Cloudflare or on your computer | the three above |
| [`companion`](companion/src) | The program `invitedhands` on the computer of a volunteer or a maintainer. The largest part by far | the three above |
| [`action`](action/README.md) | The check of a pull request as a GitHub Action | `protocol`, `github` |
| [`keeper`](keeper/README.md) | Keeps the public record in a repository. Switched off | `protocol` |
| [`plugins`](plugins/README.md) | The plugin for Claude Code | `companion` |
| [`web`](web) | Pages for maintainers, in plain JavaScript | nothing |

## The way of one change

1. The maintainer's file becomes a policy: `protocol/src/policy.ts`.
2. The board gives somebody a job: `board/src/service/claiming.ts`.
3. The volunteer's program does it: `companion/src/flow/job.ts` asks the person, and `companion/src/runner/run-job.ts` starts the assistant.
4. Fixed rules look at the change before any AI does: `protocol/src/static-checks.ts`.
5. The result goes back to the board: `board/src/service/handing-in.ts`. Reviews and test runs take the same way.
6. The gate decides: `protocol/src/gate.ts`. It is one function without side effects, and the best place to begin reading.
7. The board allows one pull request: `board/src/service/releasing.ts`. The volunteer's program uploads it: `github/src/fork.ts`.
8. Anybody can check it: `github/src/check.ts`.

`npm run demo` walks exactly this way, with made-up people. It is in [`demo/`](../demo).

## Inside `companion/src`

| Folder | What it does |
| --- | --- |
| `commands` | One file for each command. Begin here if you know the command and not the code |
| `mcp`, `page` | The same things for an assistant, and as a local page for maintainers |
| `flow` | What a volunteer goes through: setup, a job, sending, stopping |
| `maintainer` | What a maintainer goes through: setup, asking, the list of what waits |
| `runner` | One job from start to finish, with the prompts and the reading of the answers |
| `adapters` | Starts an AI assistant. Only Claude Code so far |
| `sandbox` | Runs tests in a container without a network |
| `workspace` | The files of a project, in memory |
| `draft`, `policy` | Reads a project and suggests its file. Explains what is wrong with one |
| `discovery` | Finds the projects that you use |
| `platform` | What is different on Linux, macOS and Windows |
| `state` | What stays on the computer |
| `watch` | Warns when a new version of a package looks unusual |
| `background`, `own`, `record`, `program` | Work by itself, a maintainer's own assistant, the public record, updates. Written, and mostly switched off |

## Good to know

- **Tests** lie in `test/` of each package, and `test/adversarial/` holds attacks that must not work. GitHub and the assistant are made up there, so `npm run check` needs no account and no network.
- **Written by a program, never by hand:** `packages/action/dist` and the keeper's `index.mjs` (`npm run build:action`), `schemas/` (`npm run schemas`), `packages/web/words.js` (`node packages/companion/test/cli/page-words.ts --write`).
- **The words for the assistants** in `packages/interop/src/assistant/words.ts` and `packages/companion/src/runner/prompt-words.ts` are published in `recipes/` with a fingerprint. A change there is a new version for everybody, so ask first.
- **The maintainer's file** never changes its meaning. New settings are optional.
- [Why it is built this way](../docs/adr/README.md) · [The protocol](../docs/protocol/README.md) · [What can go wrong](../docs/security/threat-model.md)
