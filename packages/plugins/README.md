# The plugin for Claude Code

With it, you help open-source projects by talking to your assistant, and it can tell you that a project you use asks for a little help. Before it does anything, you are asked in a form. Your assistant cannot answer for you, unless you let it run every command without asking or trust a folder whose settings do that.

> **Status:** alpha, published on npm as `@invitedhands/companion`. Installing it from GitHub and npm with the two lines below was tried in the real Claude Code 2.1.358 on Linux: it loads the seven skills, the two hooks and the MCP server without errors. Earlier, without a login and with a made-up AI, the short commands worked and the forms appeared. On Windows, also in the Claude desktop app, it has since been used in real conversations to set up volunteering and do writing jobs from the public noticeboard. Nobody has tried it on a Mac yet.

## Install

In Claude Code, type:

```text
/plugin marketplace add invitedhands/invitedhands
/plugin install invitedhands@invitedhands
```

Then restart Claude Code and say "I want to help open source." It needs [Node.js](https://nodejs.org) 24.11 or newer and Git.

## What it contains

| Part | What it does |
| --- | --- |
| The program | The plugin brings all of InvitedHands with it, so there is nothing else to install except [Node.js](https://nodejs.org) 24.11 or newer and Git. A maintainer can also ask "what waits for me in my project?" |
| `/invitedhands:stop`, `:start`, `:status`, `:setup`, `:remove` | Fixed commands that only you can type. Your assistant cannot start them by itself |
| Skill `offer-help` | Tells your assistant which part of the program does what you ask for, and how to bring a project up: once, after its task |
| Skill `set-up-project` | For maintainers. Tells your assistant how to read your project and suggest its policy, one file. You check each point and save the file yourself |
| Script `after-install.mjs` | Runs after a command in the assistant's shell. If the command added a package of a project that welcomes help, your assistant gets one line about it |
| Script `at-start.mjs` | Runs when a new conversation begins. Once a month it shows you one line about what became of your help, and once when the program waits for you. Your assistant does not see it |

The first script reads a list of welcoming projects that `invitedhands` saved earlier, your settings, and the `package.json` of the new package. It sends nothing, changes nothing and cannot stop or slow down an install. It says nothing

- in CI, before you set up `invitedhands`, or while you stopped it
- about projects you chose, ignored or already decided on
- within a week after your assistant asked about any project, or within 90 days for the same one
- after "Never ask about any project", or `invitedhands reminders off`

The second script reads only files that `invitedhands` wrote on this computer: your settings, your list of jobs, and what became of them. It sends nothing, and writes one small file with the month of the last line. It says nothing in CI, with `claude -p`, after `invitedhands reminders off`, or when there is nothing good to say.

## Try it from this folder

The first command makes the package in a new folder, the way it will be published:

```sh
node tools/make-package.mjs ../invitedhands-package
cd ../invitedhands-package && npm install --omit=dev --ignore-scripts && cd -
claude --plugin-dir ../invitedhands-package
```

The plugin is loaded for this one conversation only.

## Other assistants

They need no plugin: `invitedhands mcp --setup` prints the setting for each. What works where: [assistants](../../docs/guides/assistants.md).

## For developers

`packages/companion/test/cli/plugins.test.ts` runs the script against files written by the real command line, and compares the skills and short commands with what the program can do.
