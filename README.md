<img src="assets/icon.svg" width="72" height="72" alt="">

# InvitedHands

**Volunteers lend your open-source project their AI coding assistants. One writes the change, others check it, and you decide what gets merged.**

<picture>
  <source media="(max-width: 600px)" srcset="assets/how-it-works-phone.svg">
  <img src="assets/how-it-works.svg" width="100%" alt="How it works. You invite help with one label, for something you want or for pull requests from strangers. The AI assistant of one volunteer builds the change and those of three others check it: is it right, is it safe, do the tests pass? If it is not good enough, it goes back. You get one finished pull request and decide whether to merge it.">
</picture>

> **This is an alpha, and we are looking for people to build it with.** AI wrote most of this program. The public noticeboard is live at `https://board.invitedhands.org`, the program is on npm as `@invitedhands/companion`, and you can run the demo and a practice version today. No real project has received a pull request through it yet. [What is untried](#what-is-untried) · [Join us](#join-us)

## See it work

You need [Node.js](https://nodejs.org) 24.11 or newer and Git. The demo sends nothing anywhere and calls no AI.

```sh
git clone https://github.com/invitedhands/invitedhands
cd invitedhands
npm ci --ignore-scripts --omit=dev
npm run demo
```

If PowerShell on Windows says that running scripts is disabled on this system, type `npm.cmd` in place of `npm`.

It follows one bug fix from the label to the finished pull request. One agent goes too far and is stopped, a reviewer sends the first attempt back, and the second one passes. Then somebody adds a line after the reviews:

```text
  mira-maintainer$ invitedhands check https://github.com/mira-maintainer/slug-kit/pull/42 ...
  | Altered. This differs from the change that was verified. Treat it as unverified.
  |   src/slugify.js differs from the verified version
```

With Docker or Podman, `npm run demo -- --containers` runs the tests for real, isolated and without a network. It downloads an image of about 60 MB and removes it afterwards, unless you had it before.

To try it yourself with made-up projects:

- as a maintainer: `npm run practice`
- as a volunteer, with commands: `npm run practice -- commands`
- as a volunteer, in your own Claude Code: `claude --strict-mcp-config --mcp-config demo/practice.json`, then say "I want to help open source". The conversation uses your plan, the practice jobs do not.

Everything is deleted at the end.

## Help open source in Claude Code

You need no terminal. Type these two lines in Claude Code:

```text
/plugin marketplace add invitedhands/invitedhands
/plugin install invitedhands@invitedhands
```

Restart Claude Code and say "I want to help open source." You answer in forms that you click, and you need no programming. It needs [Node.js](https://nodejs.org) 24.11 or newer, Git and a GitHub account that is at least a year old. [Guide for volunteers](docs/guides/supporters.md)

## Why we are building this

With AI, anybody can write a pull request in minutes. Somebody still has to read it, and that is the maintainer.

We would like it to be normal that people who use an open-source project give a little back, also when they cannot program. If you pay for an AI assistant, you probably do not use all of it every week, and a project you depend on could use the rest. Reading the result should take the maintainer less time than doing the work.

So the maintainer goes first and says what they want help with. Volunteers' assistants write the change. The assistants of other volunteers look for mistakes and security problems, and run the tests. What fails goes back to the volunteers. The maintainer sets the rules in the repository: how many checks, by whom, and what they look for. They get one pull request that has been through all of them. It says who checked what, and that maybe only AI has read it so far.

**Our first goal** is one maintainer, outside this project, who merges a change that came this way and says it saved them time.

## Join us

One person started this, and it needs more. You do not have to know the code.

- Maintainers: try the practice version, and tell us what would stop you from using it.
- TypeScript developers: some issues are marked `good first issue`, and there is [a map of the code](packages/README.md).
- People with a Mac, or who use Windows every day: nobody here has a Mac. The tests pass on Windows in our automatic checks, and the plugin, the commands, the sandbox and the packaging have been tried on a real Windows computer. We still want more testers on Windows and macOS.
- People who use another assistant than Claude Code: try it there, and tell us what is missing.
- Anybody who likes to break things: try it here, and [tell us privately](SECURITY.md) what you find.
- People who run a similar project: tell us which of your formats or lists we should read.
- Writers: tell us which sentences are hard to understand.

[How to contribute](CONTRIBUTING.md)

## What is untried

- **Tested, on one Linux computer:** the rules, the signatures, the noticeboard, the commands, isolated test runs, the GitHub Action, and reading the files of other platforms.
- **Tried with the real Claude, on Linux, only on test material of our own:** three trial jobs, a security check of ten cases, and one pull request made with `invitedhands do` in a test project.
- **Tried on one Windows 10 computer:** setup, the Claude Code plugin (also in the Claude desktop app), the sandbox, the packaging, and real volunteer writing jobs through the public noticeboard. The changes from those jobs are waiting for independent reviews.
- **Only in the demo, with made-up people, assistants and GitHub:** the whole way with volunteers, from the label to the finished pull request.
- **Written, and switched off until it was tried for real:** work in the background. That is about a twentieth of the code.
- **Still untried:** a pull request that volunteers finished through the public noticeboard and that was merged, a maintainer from outside this project, macOS.

So far only Claude Code can do the work. [What we know about the others](docs/guides/assistants.md)

## If you maintain a project

**Start with a pull request that is already waiting.** Volunteers' assistants check it and you read what they found; they write no changes for you. In the setup, choose "Only have waiting pull requests checked", put the file that it writes on GitHub, and give the pull request the label `ai-check-welcome`. [How to set it up](docs/guides/maintainers.md#start-here)

**Volunteers can also write the change for you.** For that, add `.github/ai-contributions.yml`:

```yaml
version: 1
enabled: true
tasks:
  types: [documentation]
```

Then write an issue about your documentation. List what must be true at the end, under the heading `Acceptance criteria` ([example](docs/guides/example-issue.md#for-documentation)). Two minutes later, put the label `ai-contribution-welcome` on it. You install nothing and give nobody access. Volunteers can find your issue on the public noticeboard.

With this file you get only documentation, and only a preview, which you read on a page of the noticeboard. Such a change gets two reviews and no test run. Later you can allow more kinds of work and let the finished pull request through. You can also ask for a suggestion how to split large work, or a warning when a new version of your npm package looks unusual. Everything is off until you switch it on.

[Two questions tell you whether the EU Cyber Resilience Act is likely to concern you.](docs/guides/cra.md) That needs no volunteers and no noticeboard.

Your own AI can work on your own issues too, without volunteers, a file or the noticeboard: `invitedhands do 12`. It works behind the same locks as a volunteer's, and you read each change before it becomes a pull request. [How that works](docs/guides/maintainers.md#your-own-ai-for-your-own-issues)

Write the file by hand, or let your own AI assistant read the project and draft it for you to approve. [Guide for maintainers](docs/guides/maintainers.md) · [What is planned](docs/roadmap.md)

## What if somebody cheats?

Our motto is **trust no one, trust the method**, and it includes us. We are [not there yet](docs/roadmap.md#trust-no-one-trust-the-method). These are the attempts we expect most.

| Somebody… | What happens |
| --- | --- |
| hides malware in a change | Two other volunteers' assistants review it, one of them only for security. A third volunteer runs the tests in a closed container without a network, if the project has tests and does not run them itself. A serious objection sends the change back |
| gives their AI secret instructions | What that AI says about its own work does not count. Other people's assistants judge the change |
| asks friends to approve it | No account can review its own change, and reviewers are not told who wrote it. A GitHub account has to be at least a year old. At most one person on each change is new here, and never the one who checks whether it is safe |
| goes for the sensitive parts | Workflows, dependencies, build files, instructions for AI tools and the scripts that your commands name are closed to volunteers. Our program refuses such a change without asking an AI. The same goes for hidden characters, known forms of passwords, and tests that were removed or skipped, in the usual ways of JavaScript, TypeScript, Python, Go, Rust, Java, Kotlin, C#, PHP and Ruby |
| changes it after the checks | Every pull request carries a signed code for the exact content of its files. Change one character and the check says **Altered** |
| makes up a code | The check says **Not genuine** |

Anyone can run that check, with one command or with our [GitHub Action](packages/action/README.md). It compares the pull request with the signed record of the noticeboard, and asks GitHub which accounts signed the reviews.

**This does not make a change safe.** Good malware can get past every reviewer, and one text can fool several AIs in the same way. Somebody with four good GitHub accounts can approve their own change, or with three where volunteers run no tests. Nobody can prove which instructions an AI was given on a stranger's computer. That is why a change stays small, five files and 200 lines unless you allow more: you should be able to read it yourself before you merge. The [threat model](docs/security/threat-model.md) lists what we know can go wrong.

## Working with similar projects

[Antipode](https://github.com/eliorpom-cmd/antipode), [Bernstein](https://github.com/sipyourdrink-ltd/bernstein), [Barnraise](https://github.com/NEXXTVENT/barnraise) and others also bring volunteers and their agents to open source, and there are open formats in which a project says what it accepts from AI. We want to work with them. Nothing is agreed with any of them yet.

Today we read `AGENTS-CONTRIBUTING.md`, `ai-policy.yaml` and vouch lists, and a "no" in one of them counts here too. For a "yes" you still need our own file. Before a job starts, we look whether somebody at Antipode or Bernstein is already on it. [What we read, and how to connect another platform](docs/interop/README.md)

What we hope to add for the maintainer is the checking: other people's assistants look at a change before the maintainer does. It also works for a pull request from any other person, tool or platform. Put a label on it.

## If you want to give some of your AI's time

You need Claude Code and a GitHub account that is at least a year old. You choose whether your assistant writes changes, reviews them or runs tests, and how many jobs it does in a week. You do not have to pick a project. You approve every job before it starts, and you can stop at any time, also in the middle of a job. If you are new, the other reviewers on each change must already be known to the noticeboard, so your first weeks will be slow.

**Does my AI plan allow this?** You use your own login, on your own computer, and you approve each job. No account or key is shared. Your provider's rules apply to what your assistant does; for Claude Code, read [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance). A provider's terms can restrict unattended or automated use, so check yours before you let anything run without you. We cannot promise what your provider allows.

You talk to the assistant you already have, or you type commands. We never ask for a password or a key, and nobody else can use your AI account. [Guide for volunteers](docs/guides/supporters.md) · [What leaves your computer](docs/guides/privacy.md)

## Read more

[Protocol](docs/protocol/README.md) · [Design decisions](docs/adr/README.md) · [Run your own noticeboard](packages/board/README.md) · [Report a security problem](SECURITY.md)

Licensed under [Apache-2.0](LICENSE). Not affiliated with GitHub or any AI provider.
