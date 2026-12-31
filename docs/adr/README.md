# Decision records

Each record says what we chose, why, what it costs, and what would change our mind.

## 1. A small serverless board, not GitHub-only and not peer-to-peer

**Status:** accepted, 2026-12-28. **Chosen:** option B.

| | A. GitHub only | B. Small board | C. Peer-to-peer |
| --- | --- | --- | --- |
| One lease per issue | Races: labels and comments are not compare-and-set | One transaction | Needs consensus |
| Blind review assignment | Impossible in public comments | Yes | Hard |
| Noise for maintainers | Comments and labels as a queue | None | None |
| Revoking a person | Manual | One row | Hard |
| Cost | $0 | $0 on Workers Free at the start, expected but not yet measured there | $0 |
| Running it | Workflows | One Worker, one Durable Object | Every client |

Blind assignment decides it. Our one real difference from similar projects is that a *different* person verifies a change *before* the maintainer sees it. That needs a neutral party to pick reviewers and hold verdicts back.

**Durable Object over D1.** A lease needs a read and a write in one transaction. D1 offers batches, not interactive transactions. The Durable Object's synchronous SQL also lets the same store code run on `node:sqlite`, so anyone can self-host with Node and one file.

**Costs.** One more thing to trust and operate. The board can withhold work or refuse a release, but it cannot forge reviewers' signatures, and evidence bundles can be checked offline without it.

**Would change our mind:** GitHub offering atomic, private assignment.

## 2. TypeScript on Node 24, two runtime dependencies

The policy, gate and digests must behave identically in the CLI, the board and the browser wizard. One language makes that one implementation. The wizard is the exception: browsers refuse modules on a page opened from disk, so it has a copy in plain JavaScript, and a test compares the two. Node 24 runs the sources directly and includes SQLite, Ed25519 and a test runner, so runtime dependencies are only `zod` and `yaml`. A Go or Rust runner would give a single signed binary; we would reconsider if installing Node proves to be a real obstacle.

## 3. Candidates are structured hunks, not text diffs

A text diff is parsed by us and applied by another tool, and the two can disagree about renames, modes or odd headers. A candidate lists files with exact removed and added lines and the Git blob ids before and after. Modes, links, submodules, renames and binaries cannot be expressed. The same function applies it everywhere. The cost is a format of our own; `renderDiff` produces an ordinary diff for people.

## 4. Standard envelopes for evidence and requests

Reviews and test runs are [in-toto Statements](https://github.com/in-toto/attestation) in [DSSE](https://github.com/dsse-lf/dsse) envelopes, signed with Ed25519 through WebCrypto. Requests use one fixed profile of HTTP Message Signatures (RFC 9421) and `Content-Digest` (RFC 9530). What stands inside is our own: one format for the work, reviews and test runs, because no existing one records role, assignment and findings together, and one each for the release, the verification code and the reports. A signature proves which device said something, never that it is true.

## 5. Independence means different account owners

Two devices, two models or two providers belonging to one person are one voice. The gate needs an implementer, a correctness reviewer, a security reviewer and a test runner with different owners by default. Everybody can join who proves control of a GitHub account that is at least a year old. At most one person of a change is new, and never the security reviewer ([the open door](../security/threat-model.md#one-person-with-many-accounts)). This limits cheap fake identities. It does not stop a few people who collude, or one who buys accounts with real work behind them. Simulated identities and runs are marked, and the gate refuses to release anything that rests on one.

## 6. The volunteer opens the pull request from their own fork

A pull request comes from the volunteer's own account and names the AI that wrote it. We push one branch to the volunteer's fork with their own Git login. Then the program opens the pull request with the GitHub login that is already on that computer, if the volunteer agreed to it once during setup. Otherwise it opens a prefilled page, and the volunteer clicks **Create pull request**.

**Why.** GitHub offers no narrow token that can open a pull request in someone else's repository: fine-grained tokens cannot, app tokens need the app installed upstream, and a classic token covers every public repository the person can write to. This way no login of the project ever touches our software. An account of our own would hide who took part.

**What it costs.** We cannot *prevent* a volunteer from opening other pull requests by hand. We can only make sure that ours carry evidence that others lack.

## 7. Consent is a policy file plus an approval by a person

A label alone proves little: issue templates apply labels for whoever opens the issue, and bots and agents apply them too. Approval counts only when the policy is on the default branch, a person who may approve applied the label, and nobody changed the title or text since, not even that person. A label that an outside author put on within two minutes of opening the issue does not count, because that is what a template does. When GitHub's answer is incomplete, the issue is not approved.

## 8. A maintainer may require contribution through their own licence

**Status:** accepted, 2026-12-28. A policy can announce that a project's licence makes contributing a condition of use. The licence creates the duty; the file only announces it. The user accepts it, uses the maintainer's alternative, or removes the dependency. Our software informs. It does not block installs, start work, raise budgets or report anyone.

- The unit is completed jobs per month, never tokens or money. Months without available work are waived.
- A project with such a licence is probably not open source under the [Open Source Definition](https://opensource.org/osd), and versions already released under another licence keep that licence. Maintainers need their own legal advice; we do not supply licence text.
- When the repository still carries a standard licence such as MIT, we show the condition as a request, because that licence already permits use without it.

**Next step:** monthly receipts signed by the board, so that a person can prove what they contributed. The board already keeps the counts this needs.

## 9. Other platforms are sources of requests, not of trust

We read other platforms' policies and queues and show where they ask for help. Work here needs our own file in the project: a policy or request for another platform gives a lead, not permission. One open format, `AGENTS-CONTRIBUTING.md`, invites everybody, but it asks for steps that we do not do yet, so a finished change could never arrive there. Until then we hand out no work for it. The strictest rule from any format wins, and an AI ban overrides our own policy file. We never imitate another platform's client. Services that donate credits or share account access are out of scope.

## 10. AI does every step in the background, and the maintainer is the first person to read

**Status:** accepted, 2026-12-28, and not switched on yet. A volunteer says yes once, with projects and a weekly number, and is not asked again. Nobody on our side reads a change. The pull request says that in its first line.

**Why.** Most people who would give a share of their AI plan cannot judge somebody else's code. Asking them to confirm that they read it would produce clicks and a false statement to the maintainer. An honest "nobody has read this" is worth more.

**What it costs.** Many published AI policies ask for a person who understands the change. We never work around that: such a project gets no background help. A project that uses our file has asked for work that AI did. And two assistants can fall for the same trick. The [threat model](../security/threat-model.md) says what we do about it, and what remains.

**What makes it bearable.** Nobody looks, so a trick in an issue must not be able to reach anything. The assistant has no tool of its own, and our functions know only the public project. That is a lock, while a request to the AI is not. Code of a project never runs without a person at the computer, unless a virtual machine or gVisor separates it.

**Not settled.** Whether every provider allows a personal plan to be used this way on a schedule.

## 11. Volunteers talk to their own assistant, and there is no website for them

**Status:** accepted, 2026-12-29, built. Nobody has had a real conversation with it yet. Everything a volunteer does works in the AI assistant that they use anyway, or with commands. Maintainers keep a form in the browser, because they fill it in once and see their whole file at a glance.

**Why.** A volunteer gives something without getting anything. Each additional place to look at is a reason to stop. One program speaks MCP, an open standard, so we do not maintain an extension for every editor.

**What it costs.** The assistant reads texts of strangers, and somebody can trick it. So it can always make things less, and never more. Whatever makes it more needs the person's own answer in a window that the assistant cannot press. A program without such windows can only show how things stand.

**Would change our mind:** if people do not find their way in a conversation.

## 12. Signatures and a public record instead of a blockchain

**Status:** accepted, 2026-12-28. Every review is signed on the computer where it was made. The check of a pull request asks GitHub which account a key belongs to, and applies the release rules itself, so it does not have to believe the noticeboard. A [record with one signed line a day](../protocol/README.md#the-public-record) is built and starts with the public noticeboard.

**Why.** Whoever runs the noticeboard must not be able to cheat unnoticed, and that includes us. A blockchain solves one problem more: many may write, and nobody is in charge. That costs coins, fees or many computers, and what somebody wrote can never be removed, which does not fit the right to be forgotten.

**What it costs.** Cheating is not impossible. It gets found out, as long as somebody outside keeps a copy of the record.

**Would change our mind:** several independent boards that have to agree on one order.
