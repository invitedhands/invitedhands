# Protocol, version 1

Six artefacts and one HTTP API. JSON Schemas are in [`schemas/`](../../schemas), generated from the code that enforces them. All digests are `sha256:` plus the hex SHA-256 of canonical JSON (RFC 8785, integers only).

```text
policy + approved issue ──► task ──► candidate ──► attestations ──► gate ──► release authorization ──► pull request
      (maintainer)        (fixed)   (implementer)  (other people)  (code)     (10 minutes, one use)    (volunteer)
```

| Artefact | Made by | Binds to | Schema |
| --- | --- | --- | --- |
| Policy | Maintainer, in the repository | | `ai-contributions.v1` |
| Task | Board | Repository, issue text digest, baseline commit, policy digest, origin | `task.v1` |
| Candidate | Implementer | Baseline commit, blob ids before and after each file | `candidate.v1` |
| Attestation | Implementer, reviewers, test runner | Candidate, task, policy and baseline digests, lease | `attestation.v1` in a DSSE envelope |
| Release authorization | Board | Candidate, task and evidence digests, submitting device, branch, title, body | `release.v1` in a DSSE envelope |
| Evidence bundle | Board, public | Everything above | `evidence.v1` |

## Life of a task

| State | Moves on when | To |
| --- | --- | --- |
| `eligible` | someone takes the implementation lease | `implementing` |
| `implementing` | a candidate arrives, or the lease lapses | `validation_pending`, or back to where it was |
| `validation_pending` | board checks size, paths, scope, secrets, test weakening, and notes what the change newly does, such as starting a program | `independent_review`, or `rejected`. A later version that fails here goes back to `changes_requested` |
| `independent_review` | all seats reported, or somebody objected and the others had 48 hours to finish, and the gate ran | `qualified`, `changes_requested` or `rejected` |
| `changes_requested` | anybody who may work for the project writes the next version, on top of the last one or from the start. After a set number of versions it waits for a word from the project | `implementing`, or `cancelled` when the project drops it |
| `qualified` | every check still holds. If the project asks for a person, somebody also has to stand behind it | `release_authorized`, or back to `independent_review` when somebody whose review counted was blocked or has left |
| `release_authorized` | the pull request is confirmed, or ten minutes pass | `submitted`, or back to `qualified` |
| `submitted` | the maintainer decides | `merged` or `closed`. Back to `qualified` when somebody opened the pull request for the writer and closed it again |

From any state before `submitted`, withdrawn consent or competing work leads to `cancelled`, and passing the deadline leads to `expired`. There is no way from missing evidence to release.

## Each feature is its own switch

What the file does not name is off. So a project can use one of these without the others, and `featuresOf` says which ones a file switches on.

| In the file | What it switches on |
| --- | --- |
| `tasks.types` with at least one kind of work | Volunteers work on issues with the label |
| `checks` | Volunteers check pull requests that exist already |
| `plans` | Volunteers suggest how to split large work |
| `cra: true` | Seven more questions in each security review, for the Cyber Resilience Act |
| `watch: true` | [A warning when a new version looks unusual](../guides/maintainers-reference.md#when-a-new-version-looks-unusual) |

Without one of the first three nobody is ever asked to help the project. `enabled: false` stops everything but the watch, because an attacker could write that line. The maintainer's [own AI on the own project](../guides/maintainers.md#your-own-ai-for-your-own-issues) needs no file at all.

## What a maintainer describes once

Projects differ in language, style, tests and what they worry about. The policy holds all of it, so that every volunteer's agent works the same way without asking the maintainer again. Everything here is optional.

| Setting | The maintainer writes | What happens with it |
| --- | --- | --- |
| `tasks.type_labels` | Their own labels for kinds of work | An issue with `kind/bug` is a bug fix. No relabelling |
| `about` | What nobody can see in the code: `purpose`, `risk` (low, normal, high), `threats` or an existing `threat_model`, `stage`, `priorities`, what it `supports`, `standards` it has to meet, what is `not_wanted`, and `examples` to follow | Everybody who plans, writes or reviews gets it, with two exceptions: `examples` go only to the author, and the security reviewer is never told `risk: low`. It changes no other setting and switches no check off. Volunteers cannot change the file with the threat model |
| `instructions` | How work should be done, in their own words, in general, for one kind of work, or for reviews | Every agent that works for the project gets the text. It shapes the work and cannot change what an agent may do |
| `review_checklist` | Statements that must be true for every change | The reviewer in that seat answers each one with yes, no or does not apply, and gives a reason for the last two. A "no" is an objection. An approval that leaves one out does not count. The pull request lists what was set aside and why |
| `cra` | `true` switches on help with the Cyber Resilience Act of the EU | The security review of every change to code also answers seven questions of ours, based on that law (`CRA_STATEMENTS`), like points of the checklist, and only about that change. The answers stay in the pull request, with a sentence that this is no statement that the project complies. Changes to documentation are left out. [The seven questions](../guides/cra-in-reviews.md), and [what else a project may need](../guides/cra.md) |
| `test_plan` | An image and their own commands: tests, linters, type checks, security scanners | The author and an independent person run all of them on the project before and after the change |
| `submission.titles` | How titles look, such as `fix: {title}` | Used for the pull request and the commit |
| `guidelines` | Files they already have, such as CONTRIBUTING.md | Read at the commit that the task is based on |
| `quality.trusted_reviewers` | Accounts they chose, their own included | The last look at every change belongs to one of them, after everything else has passed. `final_checks` asks for two or three of them. They get no ordinary review here unless no volunteer comes, and nobody has the last look at their own work. Work waits until they have time |
| `quality.own_checks_after_days` | A number from `0` (right away) to 13, or `never`. 7 when it is left out | When no volunteer took a check for so many days, the owner of the project, whoever put the label on, and `trusted_reviewers` can do it with their own AI, also for a change that it wrote. The pull request says who checked what, and that none of this is an independent review. [The rules](../../packages/board/README.md#when-no-volunteer-comes) |
| `quality.suggest_restart_after` | A number of reviews from 1 on, or `never`. 2 when it is left out | A change goes back as long as reviewers find something serious. After so many reviews they may also say that it should begin again from the project's own code, or that the project should be asked. [The rules](../../packages/board/README.md#when-a-change-goes-back) |
| `quality.ask_me_after` | A number of versions from 1 on, or `never`. 10 when it is left out | After so many versions of one change it waits for a word from the project, so that one stubborn issue does not use up the help of many people |
| `volunteers.only` | The accounts that may work on the project | Nobody else is offered work there. It gives no other right: their work is reviewed like anybody's. Each of them also has to add the project in their own program, because a name in a file is no consent. Left out, everybody may |
| `plans` | A label for work that is too large for one person | Volunteers may suggest how to split it. The maintainer turns the suggestion into issues. [Large work](../guides/maintainers-reference.md#something-big) |

**Commands** run in the same container as the tests: no network, no privileges, a copy of the project and nothing else. Only `prepare` can reach a network, and there only the public package registries. Before anything runs, the volunteer sees that the project brings its own commands. The image must name a public registry and a digest, so that everybody runs the same one.

A command passes when it exits with 0. What passed before a change must pass after it; what already failed is reported and blames nobody. If the author saw a command pass before the change and the test runner says it failed, a second person has to run them. A bug fix is proven by a command under `tests` that fails with only the new test and passes with the fix.

`timeout_minutes` limits all tests and checks together, once through. They run up to three times: before the change, with its new tests only, and with all of it.

**A file that a command runs is protected**, because a change to it could make the command always succeed. This covers what the text of the command names, such as `./scripts/lint.sh`, `node tools/check.mjs`, `python -m tools.check` or `eslint -c lint/rules.js`. What stands behind `npm run lint` or `make lint` belongs in `changes.protected_paths`; the guided setup suggests it. A test file that a test command names stays open, because contributors are supposed to add to it.

## From one maintainer to thousands

The file stays short, because it holds rules and never a list of work. Requests are made where the work already is.

| | One person, little time | A large project |
| --- | --- | --- |
| Help with an issue | A label on that issue | The same, by anybody in `tasks.approvers` or with the right to label |
| Checks of pull requests | A label on single ones | `checks: {pull_requests: outside}` asks once for all new ones by people who are not members |
| How much arrives | At most one open pull request at a time, which is the default | Up to 50 open and 100 a week |
| When nobody has time | Nothing new starts while the open ones wait | The same |

`submission.max_open_pull_requests` is the limit that matters most. It counts what is open right now, so an absence costs nothing. `checks.max_per_week` limits checks that start without a label. Otherwise somebody could open hundreds of pull requests to use up the time of volunteers.

Nothing is written into the repository to report results. One list shows everything that waits for the maintainer.

## Checking a pull request that already exists

Volunteers can also check work they did not write: a pull request by a contributor, by the maintainer or by any other tool. The maintainer adds a `checks:` section to the policy and puts the label `ai-check-welcome` on the pull request, or asks once for all of a kind with `pull_requests`.

- The board fixes the head commit, turns the change into a candidate and hands out the same seats: correctness, security and a test run. The author of the pull request gets none of them.
- Rules about what volunteers may write do not apply. The report names the files that the project itself protects with `changes.protected_paths`. Hidden text, secrets, weakened tests, new failures and serious findings are reported.
- A pull request that touches a workflow, a dependency file, a build file or instructions for AI tools is not checked. The same holds for more than 20 files, binary files and links to other places. `check` then says why, and names the file.
- The result is a signed report about that one commit, `no_objection` or `objections`. After another push there is no report until the label is put on again.
- Nothing is posted on GitHub. `check` and the GitHub Action show the report when somebody asks for it.

Such a task goes from `eligible` straight to `independent_review` and ends as `checked`. It cannot be released.

## What the gate requires

Every check must pass. A missing fact withholds the result; it never counts as a pass.

1. Size, paths, file types and task scope are inside the policy and the platform's own limits.
2. No known secret formats, invisible characters or blanket suppressions were added, and no skipped tests, in the usual ways of JavaScript, TypeScript, Python, Go, Rust, Java, Kotlin, C#, PHP and Ruby.
3. The implementer signed this exact candidate.
4. Independent correctness and security reviews passed, by different account owners. None of them wrote this version or an earlier one.
   With `independent_reviews: 1` only the security review is needed, and that is allowed only together with a final check.
5. A further person ran the tests in isolation: no new failure, no fewer passing tests, no extra skips.
   With `test_profile: docs-only` nothing is run. With `quality.allow_reviewer_test_overlap` that person may also be a reviewer.
   **From the day in `own_checks` of the task on, people of the project can stand in for points 4 and 5,** several times with one account and also for a change by their own AI. The gate marks each of these (`own` in `reviewers`, the checks `own_checks` and `own_test_run`), and they are never counted as independent. A review by a trusted reviewer then is the last look as well, but never one by the author's own account.
   **Before that day, a trusted reviewer can stand in for one of the two reviews of point 4** when all of this is true: they stand in `own_checks` of the task, `from` is not null, the policy names nobody for the security review, and somebody who is not of the project approved in the other review. It is marked in the same way (`early` in `reviewers`), and it is no last look. The board gives it to them after two days, which the evidence does not show.
6. For a bug fix, a new test fails without the fix and passes with it.
7. If the policy names trusted reviewers, as many of them as `final_checks` says have looked at the same candidate and passed it. If it names who may work on the project, everybody who took part is on that list or is a trusted reviewer.
8. Nobody reported a critical or high finding, and nobody rejected the change. Votes cannot outweigh this, and it does not expire. If the person who objected is later removed from the network, somebody else must repeat that kind of review. The only exception is a flaw that was in the project before the change and that the change does not make worse. It goes to the maintainer in private and to nobody else, so that an old hole neither blocks a good change nor becomes public. The reviewer has to say so, and the place has to fit: a finding stops the change like any other when it names no file, a new or a deleted file, a changed file without a line, or a line that is altered, added or taken out, or up to ten lines away from one. A change can make a check useless without touching it. The reviewer's program decides that, and the service looks at the place once more.
9. Policy, approval, issue text and the touched files are unchanged upstream, and nobody else has an open pull request for the issue.
10. No simulated person, run or sandbox is involved.

## Requests

JSON over HTTPS, signed with the device's Ed25519 key. The signature covers method, host, path, query and body digest, with a nonce and a two-minute clock window. The exact profile is in `packages/protocol/src/http-signature.ts`; routes and limits are in the [board's README](../../packages/board/README.md).

## The public record

Nobody should have to trust whoever runs the board. So once a day it signs one line, and every line holds the fingerprint of the one before. Whoever changes the past has to change every line after it, and everybody who kept a copy sees that. This is built and not switched on yet.

**A line** is a [DSSE](https://github.com/secure-systems-lab/dsse) envelope of the type `application/vnd.invitedhands.record-line+json`, with one Ed25519 signature:

```json
{ "form": 1, "number": 214, "day": "2027-08-01", "before": "sha256:…", "everything": "sha256:…" }
```

- `number` starts at 1 and `day` is a day in UTC. There is a line for every day, also when nothing happened.
- `before` is the digest of the line before, `null` in the first one. The digest is that of the line, without its envelope.
- `form`, `number`, `day` and `before` stay in every later form.
- A project at GitHub publishes the lines, one JSON envelope in each row of `2027.jsonl`. Read them there and not at the board, because GitHub does not tell the board who reads.

**An entry** stands for something that was handed in. `of` is the digest of the whole signed envelope and `nonce` a random number of 32 bytes. Its leaf is the digest of `{ "nonce", "of" }`. When the random number is deleted, nobody can find out any more that the entry was about this person. For a finished change `nonce` is `null` and `of` is the digest of its evidence.

`everything` holds all leaves of the day. Every step is a digest of canonical JSON:

1. The first byte after `sha256:`, divided by four and rounded down, says to which of 64 groups a leaf belongs.
2. Each group is `{ "group", "leaves", "salt" }`, with the leaves in order and each only once. `salt` is a secret of the board for this day and this group, so nobody can see which groups are empty.
3. `everything` is the digest of the list of these 64 digests.

**A receipt** (`application/vnd.invitedhands.receipt+json`) is the promise of the board to whoever handed something in: `{ "form", "of", "nonce", "received_at" }`. With it `POST /v1/record/entry` gives the salt and the leaves of one group and the 64 digests, and that is enough to work out `everything` again. For a finished change everybody gets the same without a receipt: `GET /v1/record/entry?of=sha256:…&day=2027-08-01`, where `of` is the digest of its evidence and `day` the day on which it was decided. The board looks at the 14 days after it as well. Asking never enters anything.

**What a checker says:**

| It finds | It means |
| --- | --- |
| Two different lines with the same number or for the same day, or a line whose `before` is another line than the one with that number, both signed by the board | The board changed the past. These two lines prove it to everybody |
| A line is missing, a day was left out, or a line is ahead of its time | Not clear. It proves nothing, and the checker looks again later |
| After a new key, another line in the place of one that it had already | Either a thief had signed the first one with the old key, or the board wrote the past anew. No program can tell which, so it shows both to a person |
| Lines without a valid signature | Nothing. Anybody can write those |

When the board gets a new key, the old one counts only for the lines that lead to its last one, and the new one only for those after it. The keys come with the program and never from the board.

**What the record does not show:** that a board entered everything it was given, except to those who hold a receipt, and whether a review was any good. If nobody outside keeps a copy, it proves little. The code is in [`record.ts`](../../packages/protocol/src/record.ts), and [the small program that keeps a copy](../../packages/keeper/repository/README.md) uses the same. [`record-format.test.ts`](../../packages/protocol/test/record-format.test.ts) is a second checker, written from this page alone, with [an example](../../packages/protocol/test/frozen/record.json) that never changes.

## What never changes

A repository sets this up once. After the first public release these parts are fixed, and a file that works then keeps working with the same meaning:

- The policy lives in `.github/ai-contributions.yml` and starts with `version: 1`.
- Every setting keeps its name, its meaning and its default. Nothing is removed, and nothing a maintainer restricted becomes looser.
- The label `ai-contribution-welcome` is the default approval for an issue, `ai-check-welcome` the one for a pull request, and the list under "Acceptance criteria" is the goal.
- A verification code stands on its own line, `Verification code: `, and can be checked for as long as the service exists, also after a key change.
- The GitHub Action and the public evidence address keep their inputs and paths within a major version.

None of these contain our name, so they also survive a new one.

**How version 1 grows.** New settings are optional, and leaving one out means what it always meant. Top-level keys that start with `x-` are reserved for other tools and always ignored. We may add protections for everyone, such as another file nobody may touch. If version 1 can no longer express something, version 2 is added next to it and version 1 stays supported.

**What can change.** Everything between our own programs. The board changes at once for everybody and a program days later, so two versions have to get along:

- **The board goes first.** It accepts what older programs send, and a program is published only when the board knows everything that it sends.
- **What a reader may skip is simply added:** a field, a check, a reason. An older program goes on without it. It leaves out of a list what it cannot read. In a signed document it keeps the unknown field where it is, because the signature and the fingerprint count for that too.
- **What nobody may skip gets a new schema identifier.** The board accepts both for at least 90 days.
- **The words of a commit stay as they are.** The check in a project compares every letter, and projects keep one version of it for years. Only the name of the AI may differ, because newer versions know more of them. It has to fit what the author of the change signed, and the check says that it differs.
- **A program is too old when it meets something of that second kind,** or a job with a setting, a role or a kind of work that came later. It says so, sends nothing and gives the job back. So an old program cannot misread a newer, stricter policy.

[`two-versions.test.ts`](../../test/two-versions.test.ts) does the whole way of a change with today's program and a newer board, and the other way round.

[`compatibility.test.ts`](../../packages/protocol/test/compatibility.test.ts) holds frozen policy files. A change that gives any of them another meaning does not pass.

## Building on it

- **Another coding agent:** implement `AgentAdapter` in `packages/companion/src/contracts.ts` and let it pass the checks in `packages/companion/test/runner/conformance.ts`.
- **Another platform:** see [writing an interoperability adapter](../interop/writing-an-adapter.md).
- **Checking evidence yourself:** `invitedhands verify evidence.json` repeats every digest, signature and gate check offline. Add `--board-key` to check who issued the file. The command also lists what no file can prove, such as which model was used.
