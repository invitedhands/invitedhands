# Working with other platforms

Some maintainers already say in another format what they accept from AI. We read these files, and every limit and every no in
them counts here. For a yes we need our own file. People who want to help can also find what other platforms offer. The code is
in `packages/interop`.

If you run one of these projects and want to connect it, start with [Writing an adapter](writing-an-adapter.md) or open an issue.

- [What works today](#what-works-today): formats and lists that we read
- [End users: helping on other platforms](#end-users-helping-on-other-platforms)
- [Checking an existing pull request](#checking-an-existing-pull-request)
- [Writing an adapter](writing-an-adapter.md), and [what the assistant gets instead of tools](connector-contract.md)

## Principles

- We do not support platforms that share logins, API keys or credits.
- A ban in one of the files that we read counts more than our own file.
- If one of them is broken, has a version that we do not know, or cannot be read, work stops, because it may hold a ban.
- An invitation in another format does not count as one for us. We hand out work only where our own file asks for it.
- We read other platforms. We never write, claim or sign in there, and never imitate their client.
- A review from another platform does not count as one of ours.

## What works today

The tests use captured samples and fakes. On 2026-12-28 the adapters were also run once, by hand and read-only, against the
current public files of six repositories and Antipode's live list. Nobody has used this layer in production, and no live
Bernstein claim comment was available to test with.

| Platform or format | What we read | What it changes for us | Is work taken there visible? |
| --- | --- | --- | --- |
| [agents-contributing](https://github.com/matipojo/agents-contributing) | `AGENTS-CONTRIBUTING.md`: kinds of help, labels, limits, forbidden paths, providers. The text below the settings reaches the agent as a guideline | Every limit and every no in it counts, next to our own file as well | Through GitHub: linked pull requests |
| [ai-policy](https://github.com/cedricbonhomme/ai-policy) | `ai-policy.yaml` or `.yml`, also under `.well-known/`. `AI_POLICY.md` is prose, and software cannot tell a ban from a welcome in it | Every limit and every no in it counts. `AI_POLICY.md` stops everything but previews, until the maintainer names it under `guidelines` in our policy | Not applicable |
| [Vouch](https://github.com/mitchellh/vouch) | `VOUCHED.td`, `.github/VOUCHED.td` | It decides who may submit | Not applicable |
| [Antipode](https://github.com/eliorpom-cmd/antipode) | Its public request list | We leave alone what is taken there | Yes, from the public list |
| [Bernstein](https://github.com/sipyourdrink-ltd/bernstein) | `.bernstein/volunteer.json`, claim comments on the issue | Its limits count, and we leave alone what is taken there | Yes, for 6 hours after a claim comment |
| [Barnraise](https://github.com/NEXXTVENT/barnraise) | `.github/barnraise.yml` and its label | We leave issues with its label alone | No |

We do not read [Agentic Commons](https://github.com/agentic-commons-foundation) yet. If you work on it and want that, please open an issue.

## Whom the others invite

| Source | Who is invited | Sentence that says so |
| --- | --- | --- |
| agents-contributing | any agent that works in its way | "a file a repository owner places at the root of a repository to invite AI agents to contribute" ([SPEC.md](https://github.com/matipojo/agents-contributing/blob/adb92a0b48e813c263b27eb70999ea624335af3c/SPEC.md)) |
| Antipode | its own donors | "I want pull requests from donors' agents on it." ([request form](https://github.com/eliorpom-cmd/antipode/blob/40139529857805e18ff091b7402b0c234d0380b1/.github/ISSUE_TEMPLATE/request.yml)) |
| Bernstein | its own volunteers | "The file declares the policy the project requires of every volunteer submission." That policy includes its signed receipt ([project guide](https://github.com/sipyourdrink-ltd/bernstein/blob/31636b8de37ab6bbdcafef0b3f7009e0cd7cc84b/docs/volunteer/project-guide.md)) |
| Barnraise | its own volunteers | "Install the app on a repository and label an issue `barnraise`." ([README](https://github.com/NEXXTVENT/barnraise/blob/d530d29576d0446dff299145da784293360dfdd5/README.md)) |

### Why a project with only `AGENTS-CONTRIBUTING.md` gets no work from us

That format invites every agent, and asks each of them for steps that we do not do, such as a draft pull request before the
work starts. A finished change of ours could therefore never be sent, and the volunteer would have spent their plan for
nothing. So we hand out no work there, and `invitedhands discover --elsewhere` shows how to help in the format's own way.

A maintainer who adds our own policy file agrees to our way of working. Then only the limits in `AGENTS-CONTRIBUTING.md` count.

## What a maintainer sees

Each refusal names the file, the rule and a way out. For example:

> ai-policy.yaml sets autonomousAgents.allowed: false. If you do want this work, add an actorExceptions entry with actor:
> invitedhands and autonomousAgentsAllowed: true.

This is what the format means. Its field is about opening a pull request
["without a person writing and posting each action"](https://github.com/cedricbonhomme/ai-policy/blob/main/writing-a-policy.md),
and with us AI does every step. So we refuse until the maintainer says otherwise.

Where the file does not forbid it, we read the words of the format and never decide in our own favour:

| In `ai-policy.yaml` | The format says | We |
| --- | --- | --- |
| `humanReview: required` | The submitter "has personally reviewed, understood and tested the change" | ask a person, also where agents may act alone |
| `accountability: contributor` | "The person who submits a contribution answers for all of it" | ask a person. Not where the file lets agents act alone: the format's own most open example has both, and names "whoever submits, or runs the agent that does" |
| Nothing about `autonomousAgents`, but a `statement` | A question that the file does not mention is answered in the `statement` | ask a person to read it, unless our own policy file names that statement under `guidelines` |
| `signoff: dco` or `cla` | "An agent can never provide one" | ask a person to sign |

## Preventing double work

`checkReservations` asks, in this order:

1. **GitHub.** Is the issue closed, assigned, marked as in progress or linked to an open pull request?
2. **Readable queues.** Does Antipode have an active request for this repository? Did a Bernstein volunteer claim the issue?

Each list is read at most once every ten minutes, whatever the number of volunteers. If a list cannot be read, work is
refused where the repository was last seen on that platform or carries its file. Elsewhere it goes on. The check runs again
right before a pull request is opened.

This reduces double work and cannot rule it out. Two people can still start in the same minute on two platforms.

## Using it in the board

[`packages/board/src/consent.ts`](../../packages/board/src/consent.ts) is the only place that uses it for work:

1. `repositoryFiles` names the files, and the board reads them together with the project.
2. `resolveConsent` turns all of them into one answer, at intake, before each job and before each release. From then on only the
   policy in that answer counts, never the one that stands in our own file alone.
3. `conditionProblems` says which rule about people, pace or issues is in the way.
4. `checkReservations` says whether somebody else is on the issue.

The answer is kept for as long as the files stay the same. Five real files cost about 4.5 ms of CPU on our test machine. The
slowest file of 16 KiB that we could make costs 140 ms, and one of them in every place that we read 600 ms.

`conditionProblems` treats a missing fact as a refusal. Show the `sponsor_confirms` sentences to the person who submits and
pass back, word for word, the ones they confirmed.

A project whose rules lead to such a sentence needs a person, so nothing for it can be finished in the background:

| Rule | What the person confirms |
| --- | --- |
| `ai-policy.yaml`, `humanReview: required` | "I have personally reviewed, understood and tested this change." |
| `ai-policy.yaml`, `accountability: contributor` | "I answer for all of this change, including every part that AI wrote." |
| `ai-policy.yaml`, `reproduced` | "I have reproduced the reported problem myself." |
| `ai-policy.yaml`, `provenance-attested` | "I have the right to submit every part of this change under the project's licence." |
| `ai-policy.yaml`, `prompt-logs-retained` | "I have kept the prompts and outputs behind this change and can show them on request." |
| `ai-policy.yaml`, `ci-green`, `type-check`, `no-generated-in-security-paths`, `tests-pass` for documentation, or its own form for naming AI | One sentence for each, because our checks do not prove it |
| `ai-policy.yaml` with free text, or silent about a kind of content or about agents that act alone | "I have read `ai-policy.yaml` and the project's AI policy, and this change follows both." |
| `AGENTS-CONTRIBUTING.md`, a `require` entry that no setting of ours covers, such as a changelog | "This contribution includes a changelog entry, as `AGENTS-CONTRIBUTING.md` requires." |
| `AI_POLICY.md` | "I have read `AI_POLICY.md` in the project and this change follows it." Only while our own policy file does not name that file under `guidelines`. Once it does, the assistants get its text and nobody has to confirm it |

Only the first five ask for something that a person did or can answer for. The others stand for what software cannot check
or read today.

Only somebody to whom our board assigned a review can send one. Nobody can hand in a review or a receipt of another platform.

## End users: helping on other platforms

`invitedhands discover --elsewhere` shows five places: Antipode, Good First Token, Bernstein, Barnraise, and the projects with an
`AGENTS-CONTRIBUTING.md`. For each one it gives the tool, the next step and how it differs from us. We never claim, comment, sign
or deliver there, and nothing is agreed with any of them.

```ts
import { elsewhere } from '@invitedhands/interop';

const platforms = await elsewhere({ port: new PublicLists(), store, now: Date.now() });
```

- Only Antipode has a list that we can read. The others return their link and a sentence that says why.
- `store` must be a file. Each run of the command line is a new process, and only a stored answer keeps the promise of one
  request in ten minutes.
- Titles come from strangers. They are cleaned, and they are still only text to read.
- Each platform says who reviews, what becomes public and whether it runs unattended, because this differs from ours.
- Nothing from this list may enter our board.

## Checking an existing pull request

Whatever platform created it, the result is a GitHub pull request, and we can check it independently when its maintainer asks.

```ts
import { assessContents, pullRequestProblems } from '@invitedhands/interop';

// `reader` is the GitHubReader from packages/github. First without file contents:
const facts = await reader.readPullRequest({ owner, name, number });
if (!facts) return refuse('not found');
const early = pullRequestProblems(facts);
if (early.length > 0) return refuse(early); // nothing was downloaded

// Then the contents, for the commit of the first reading, whatever was pushed since:
const pull = await reader.readPullRequest({ owner, name, number }, { contents: true, earlier: facts });
if (!pull) return refuse('not found');
const result = await assessContents(pull);
if (!result.checkable) return refuse(result.problems);
// result.changeset is our normal format, for the commit in pull.head_commit.
staticChecks(policy, 'pull_request', result.changeset); // the project's rules for volunteers' own work do not apply
```

- **Only our own policy file asks for a check**, with its `checks:` section, plus the label on the pull request. Ask
  `checkRequested` with the result of `parsePolicy`, not with `resolveConsent`: that one answers whether agents may contribute.
  A project can close itself to agents and still want its pull requests checked.
- **Read by commit, never by pull request number.** Take the head commit and the newest commit of the target branch once. Then use
  only GitHub's comparison of these two, and the trees and files it leads to. The file list of a pull request number shows
  whatever was pushed last, so its author could show one version and have another one checked.
- We check public, open pull requests with up to 20 text files. On the free server plan these may have 64 KiB together.
  Submodules, symbolic links, binary files, Git LFS files, changed permissions and paths that we protect everywhere are
  refused, each by name.
- The result belongs to one commit. A later push needs a new check.
- A renamed file counts as one file removed and one added.
- Messages can contain file names from the pull request. Escape them before showing them as Markdown.
- Which platform or agent made a pull request changes nothing. Everything except the author's account can be imitated, so we do
  not guess.

**State on 2026-12-28:** all parts exist and are connected. They were tested with made-up pull requests, never with a real
project.

### Why `help_review` does not count as a request

`AGENTS-CONTRIBUTING.md` has a kind of help called `help_review`, "Review an open PR", with the label `agents:review-wanted`. It
sounds like the same thing, and it is not:

| | `help_review` | Our check |
| --- | --- | --- |
| Who does it | Any agent that reads the file | People whom our board assigned, never the author |
| What comes out | The output `review`: a review posted on the pull request | A signed report. Nothing is posted |
| When it counts | "The owner marked the review as helpful" | When every assigned person reported on that exact commit |

The specification also says: "Produce only the configured output type". Our report is not that type, so the invitation does not
cover it.

- **Reading:** `help_review` never switches our checks on. Where a file asks for nothing else, our answer names the `checks:`
  section of our policy file.
- **One label for both:** a maintainer can write `eligible_labels: ["agents:review-wanted"]` in our `checks:` section. Then it is
  their decision, in our file.

## Known gaps

- A setting that the format does not have is passed over without a word in `AGENTS-CONTRIBUTING.md` and
  `.bernstein/volunteer.json`. In `ai-policy.yaml` it stops work.
- File names are matched exactly. `Ai-Policy.yaml` is not found.
- A policy in prose, such as `AI_POLICY.md` or `CONTRIBUTING.md`, can hold a ban that software cannot see. Only
  `AI_POLICY.md` stops work until the maintainer has answered for it.
- A project whose `ai-policy.yaml` has a rule for new contributors (`newContributors.stance`) gets no work at all, because
  nothing here can see who is new to a project. The refusal names the line.
- Antipode requests are free text. An active request for the same repository blocks all its issues, unless a line of it
  says that it closes, fixes or resolves another issue, such as `Closes owner/name#12`, and it names no other way this one.
  Only mentioning an issue changes nothing.
- Anyone can post a comment that looks like a Bernstein claim and so delay an issue for 6 hours.
- Antipode's list is read up to 100 entries. A longer list counts as unknown.
- The assessment was tested with constructed pull requests only, not yet with real ones.
- We only read the other formats. A maintainer who wants the same rules in `ai-policy.yaml` or `AGENTS-CONTRIBUTING.md` writes
  that file by hand.
