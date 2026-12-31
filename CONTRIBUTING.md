# Contributing

InvitedHands is an alpha, and we are looking for people to build it with. You do not have to know the code: trying it and telling us where you got stuck helps as much as a patch.

**Where to begin.** Run `npm run demo`, then `npm run practice`. [The map of the code](packages/README.md) shows which folder does what. Pick an issue marked `good first issue` and write in it that you take it. We assign it to you, and then no volunteer's assistant starts on it. Or open an issue and say what you would like to do. If the change is more than a small fix, ask first, so that nobody works on it for nothing.

**When you hear from us.** We aim to answer your first pull request within 2 days, even if only to say when we will look at it.

**With your own AI assistant.** Once the noticeboard is online, you can also choose this project in InvitedHands and give it a job or two a week ([guide for volunteers](docs/guides/supporters.md)). The issues for that are labelled `ai-contribution-welcome`. Volunteers' assistants may change documentation and tests here, and [our own file](.github/ai-contributions.yml) closes everything else to them.

## Set up

You need Node 24.11 or newer and Git. Docker is only needed for the isolation tests. If PowerShell on Windows says that running scripts is disabled on this system, type `npm.cmd` in place of `npm`.

```sh
npm ci
npm run lint && npm run typecheck                  # under a minute
node --test packages/protocol/test/plan.test.ts    # the tests of what you changed, with your own file here
npm run format                                     # puts the layout right, if lint complained about it
npm run check                                      # everything; about ten minutes with two processors
npm run test:docker                                # optional: tests the isolated container
```

While you work, the tests of what you changed are enough. Run `npm run check` once before you open the pull request.

## What we ask

- **One purpose per pull request**, small enough to read in one sitting.
- **A test that fails without your change**, for anything that changes behaviour.
- **Plain words** in code, comments and messages. Comments explain reasons, not what the next line does.
- **No new runtime dependency** without discussing it first. We have two.
- **AI help is fine.** Say so. If you open the pull request yourself, read every line first and be ready to explain it. Changes that come through InvitedHands follow [our own file](.github/ai-contributions.yml) and say that maybe only AI has read them.

Changes to the release gate, signatures, sandbox or consent rules get a closer review and need an update to the [threat model](docs/security/threat-model.md).

## Commit messages

One line in the imperative, up to 72 characters, then a blank line and the reason if it is not obvious: `Refuse labels applied by bots`.

By contributing you agree that your work is licensed under [Apache-2.0](LICENSE). Security problems go through [private reporting](SECURITY.md), never a public issue. Be kind; we follow the [Contributor Covenant](https://www.contributor-covenant.org/version/2/1/code_of_conduct/). Report behaviour that breaks it to contact@invitedhands.org.
