# Board

The small server between volunteers. It hands out work, keeps reviews independent, runs the release gate and signs the result. It never runs code, never calls a model, never writes to GitHub and never sees a provider login.

It has not been deployed yet. All tests use a made-up GitHub.

## Run it on your computer

You need Node 24. All commands start in the repository root.

```sh
# Two keys: one for the server, one for you as the operator. Keep both files private. Git leaves out `*.key.json`.
node packages/board/src/keygen.ts board.key.json
node packages/board/src/keygen.ts operator.key.json

BOARD_KEY_FILE=board.key.json \
BOARD_OPERATOR_KEY='<public key that keygen printed for the operator>' \
BOARD_DATABASE=board.sqlite \
BOARD_SIMULATED=true \
GITHUB_TOKEN='<read-only token>' \
node packages/board/src/node.ts
```

With `BOARD_SIMULATED=true` nobody has to prove an account, and nothing can ever be submitted to a project. Give such a board a key of its own that nobody trusts, because its certificates look like real ones otherwise. Without the setting, results are real, each computer needs a proof of its account, and no pull request opens until the operator says so (`kill_switch work=true releases=true`).

**The proof** is a gist with exactly three lines: what it is for, the id of the computer and the address of this service. It can be a secret one, so that no search finds it. We read it once, when the computer is connected, and keep the number of the account, the id of the gist and its version. All three stand next to each statement in the evidence. So anybody can check at GitHub who signed, without believing us, for as long as the gist is there. Whoever deletes it later loses nothing here, but the check of an open pull request then cannot confirm them.

**Nobody has to be invited.** Whoever shows the gist and has an account that is at least a year old is in at once. A younger account hears from which day on it can come back, and nobody can make an exception. What stands against an account is only said after a right proof, so nobody finds out by trying names.

**Who is new here, and what that means.** When a computer connects, we ask GitHub once whether others merged pull requests of this account more than a year ago, in established projects of two other owners. Then the person is known. Otherwise they are new, until three changes that they worked on here were merged (of several people who wrote versions, only the last one counts), in established projects of three owners, and the first of these jobs is 30 days old. **At most one person of a change is new, and never the one who looks for safety.** Without somebody known a change waits, and the rule never gets weaker. So accounts that somebody opened for this purpose cannot approve each other's work. Accounts with a real past can: they can be bought or stolen, and nobody can see that. All rules and what they do not stop: [one person with many accounts](../../docs/security/threat-model.md#one-person-with-many-accounts).

**What connecting costs us.** We look at 20 proofs from one address and 200 altogether in ten minutes, and whoever connects gives theirs back. What one account did before is asked at most five times in that time. When strangers have used up the 200, an address without a wrong try still gets one look, 100 of them altogether. Somebody with hundreds of addresses can use up those as well. Then nobody new gets in until they stop, and all other work goes on.

There is no admin password. Operator requests are signed with the operator's key:

```sh
node packages/board/src/admin.ts http://127.0.0.1:8787 operator.key.json metrics
node packages/board/src/admin.ts http://127.0.0.1:8787 operator.key.json kill_switch work=true releases=false
```

| Action | Fields | Effect |
| --- | --- | --- |
| `kill_switch` | `work`, `releases` | `false` pauses new work, submissions or both, and `true` lets them go on |
| `revoke_owner` | `login` | Revokes all devices of the account and blocks it. This holds for the number of the account, so a new name does not help, and also for somebody who has never connected |
| `unblock_owner` | `login` | Lets a blocked account connect again, with a new device. Old devices stay revoked. It also ends the time without work of an account in which [reviewers kept finding something dangerous](#jobs-that-nobody-gets-again) |
| `revoke_device` | `device_id` | Revokes one device |
| `block_repository` | `repository`, `blocked` | Stops all work for a repository |
| `projects_to_look_at` | | Projects that stopped by themselves or from which work comes back often; see [below](#jobs-that-nobody-gets-again) |
| `go_back` | `to`, `blind` | Sets the whole database back, see [below](#going-back-to-an-older-state). `to` is a time such as `2026-12-29T14:00:00Z`, or `undo` |
| `metrics` | | Counts, without names. `waiting_for_known` says how many changes only somebody known can go on with, and `waiting_for_known_hours` for how long the first of them has waited. `minutes_since_upkeep` and `minutes_since_look_around` say when the two timers last ended well: up to an hour is right, and the second one stays away when GitHub refuses the key. Next to the counts, `data_in` is where Cloudflare says that the database is: `eu`, `us`, or null for no certain place |

## Configuration

| Name | Meaning |
| --- | --- |
| `BOARD_KEY_FILE` | Node only: signs releases and certificates. Required |
| `BOARD_PUBLIC_KEY`, `BOARD_PRIVATE_KEY` | Cloudflare only, the second as a secret: the same key. Required |
| `GITHUB_TOKEN` | On Cloudflare a secret. Reads public data. Give it no permissions. Required |
| `BOARD_DATABASE` | Node only. SQLite file. Required |
| `BOARD_ORIGIN` | The exact public address. Clients sign it |
| `BOARD_OPERATOR_KEY` | Public key. Empty turns the operator route off |
| `BOARD_RECIPES` | Digests of the published standard setups, separated by commas. Empty means that no work counts |
| `BOARD_SIMULATED` | `true` or `false`. Any other word stops the start |
| `GITHUB_WEBHOOK_SECRET` | On Cloudflare a secret. Empty turns webhooks off |
| `BOARD_MAX_PULL_REQUEST_KIB` | The changed files of a pull request to check may have this many KiB together, the larger version of each. Empty means 1024, the most we read. `wrangler.jsonc` sets 64 for the free plan |
| `BOARD_FIND_PROJECTS` | `true` looks for projects by their label, see [below](#found-by-the-label). Empty means that only those take part that somebody registers. Never on a simulated board |
| `BOARD_FIND_PROJECTS_LOCALLY` | A board whose address is on this computer never looks for projects, also with the setting above. `true` lets it |
| `BOARD_RECORD_REPOSITORY` | The project at GitHub that publishes the record, as `owner/name`, see [below](#the-public-record). Empty means that there is none: no receipts, no lines |
| `BOARD_DATA_IN` | Cloudflare only. Where the database runs and is stored: `eu` when it is empty, `us`, or `anywhere`. Choose before the first start: with another value the board begins again with an empty database, and the old one stays where it was. See [where the data is](#where-the-data-is). A board on your own computer has it there |
| `BOARD_HOST`, `BOARD_PORT` | Node only. Default `127.0.0.1` and `8787` |
| `BOARD_ADDRESS_HEADER` | Node only. Header with the client address. Set it only behind a proxy that always overwrites it |

## Routes

"Device" means signed by an enrolled device (RFC 9421), "operator" signed by the operator. The shapes are in [`protocol/src/api`](../protocol/src/api).

| Route | Who | Purpose |
| --- | --- | --- |
| `GET /v1/info` | anyone | Public key, switches, approved setups |
| `GET /v1/repositories` | anyone | Projects that take part |
| `GET /v1/repos/:owner/:name/results` | anyone | What waits for the maintainer of one project; see [below](#the-list-for-the-maintainer) |
| `POST /v1/repositories` | anyone, or device | Registers a project that allows this work, and says at once whether issues are waiting. See [below](#adding-a-project-without-an-account) |
| `POST /v1/devices` | new key | Enrols a device, or moves it to a new login |
| `GET`, `DELETE /v1/devices/me` | device | Exports or deletes everything held about it |
| `DELETE /v1/devices` | device | The same for all computers of its account, because nobody can ask with a key that is lost |
| `POST /v1/claims` | device | Asks for work |
| `POST /v1/leases/:id/renew`, `/release` | device | Keeps or gives back work |
| `POST /v1/leases/:id/candidate` | device | Uploads a change |
| `POST /v1/leases/:id/attestation` | device | Uploads a signed review |
| `GET /v1/tasks/:id` | device | Status, for people who worked on it |
| `POST /v1/tasks/:id/release` | device | Permission to open one pull request, valid for 10 minutes. A person has to confirm it only where the project asks for one; elsewhere such a statement is ignored |
| `POST /v1/tasks/:id/submitted` | device | Reports the pull request |
| `POST /v1/tasks/:id/not-sent` | device | Whoever may open the pull request does not do it, or GitHub did not let them. From the writer it means that nobody else gets the change |
| `POST /v1/openings` | device | Gives out a finished change whose writer did not open the pull request. See [below](#when-the-writer-does-not-open-the-pull-request) |
| `GET /v1/evidence/:digest` | anyone, once the release was asked for; before that only the author's device, and the one that has its turn to open the pull request | Everything behind a verification code. Other websites may read it. Add `?repository=owner/name`: a copy of a project can have a result with the same code |
| `GET /v1/checks/:owner/:name/:number/:commit` | anyone | The report about one commit of a pull request, with everything behind it. 404 when there is none, 410 when it was withdrawn. Other websites may read it too |
| `GET /v1/repos/:owner/:name/previews/:issue` | anyone | One finished change for a project that only wants previews, without names, code and signatures. See [below](#the-list-for-the-maintainer) |
| `GET /v1/repos/:owner/:name/plans/:issue` | anyone | What volunteers suggest for splitting an issue, or how far they are; see [below](#plans-for-large-work). 404 when nobody asked, 410 when the plan does not count any more or nobody managed to write one. `outdated` says that the issue has another text now. Other websites may read it too |
| `GET /v1/repos/:owner/:name/private` | device | Everything that reviewers left for the maintainer of this project alone, with the number it belongs to, whether it stops something, and when it was read first. For a project with a list of people also how many of them have added it, only as a number (with one name on the list it says who), and which names in the policy do not count. At most 100 at a time: the oldest unread ones first, and `more` says how many unread ones are left. Asking again brings those. It works as well while the project is stopped or blocked here. Only for an account that may approve work in the project; see [below](#flaws-in-code-that-is-merged-already). 404 for everybody else, and when there is nothing |
| `POST /v1/repos/:owner/:name/answers` | device of somebody with a say in the project | What the project says about a change that went back: it goes on, with an explanation or without, starts over, or is dropped. See [below](#when-a-change-goes-back) |
| `GET /v1/repos/:owner/:name/changes/:number` | the same | The last version of such a change in full, with what reviewers said about safety |
| `GET /v1/versions` | anyone | The signed lines about versions of our own program: which one is new, and which one must not work any more. Read at GitHub once an hour. A line that counted once stays here, also when somebody takes it out at GitHub, so whoever steals our account there cannot hide that a version has a hole. The board cannot make up a line either, because each computer checks the signature. Empty until there are keys for them. Asking once a day is enough |
| `POST /v1/versions` | anyone | Brings such a line, for the day on which we cannot reach our account at GitHub any more. Only a line with one of our signatures is kept, so nobody has to say who they are |
| `GET /v1/record?after=214` | anyone | The signed lines of the [public record](#the-public-record) after this number, 100 at most. Without a number the newest ones. Whoever wants to check the record reads it at GitHub and not here |
| `POST /v1/record/entry` | device, also a blocked one | Takes a receipt and gives the proof that its entry stands in the line of that day |
| `GET /v1/record/entry?of=sha256:…&day=2027-03-14` | anyone | The same proof for a finished change. `of` is the `evidence_digest` in its certificate, and `day` the day (UTC) on which it was decided. We look at that day and the 14 after it, because it goes in only with the permission to open the pull request. 404 when it is in none of them. `proof` is null while its day has no line yet. Asking never enters anything |
| `POST /v1/admin` | operator | See above |
| `POST /v1/webhooks/github` | GitHub | Triggers a new look at GitHub. An event is never believed |

## Rules worth knowing

- **A computer that works by itself** says so with `alone` in the claim. Where a person has to sign for each change (`sign_off`, or a sentence of the project to confirm), it gets no writing job, only reviews and plans. The same goes for the next version of a change there: whoever sits at a computer writes it, and this one gets other work.
- **Everybody who asks has the same chance.** Whoever helps without naming a project gets work of a person drawn by chance, and then one of that person's jobs. It does not matter how many projects, issues or pull requests somebody has. The person is whoever put the label on, because organizations cost nothing. We learn it at the first look at an issue or a labelled pull request; until then the owner of the project counts. When it turns out that this person has other projects here, somebody else is first.
- **New projects share one job in five** while others wait, however many there are. A project stops being new after 30 days, when two accounts have finished something there and somebody has put one of its labels on once. People on the project's own list and its owner do not count for that, and merged pull requests do not either.
- **An upper limit for each owner and day.** An organization in which many people ask would still get most of the work. So once its projects have 10 jobs today and more than a fifth of all of them, people who named no project start nothing new there while others wait. Reviews of what has begun go on, and whoever names a project there is not held back. This is counted in memory: a board that stops running for lack of visitors begins to count anew, and then nobody waits.
- **Where the licence asks for help** (`license_condition`), only those who name the project get its work, for writing and for reviews. That is between the project and the people who use it. The project stays in the public list, with its condition.
- **What this does not see:** pull requests that are checked without a label have nobody who asked, so several organizations of one person count as several people there. That is why a project where nobody ever put a label on stays among the new ones. The limit for each author holds there too.
- **Offers, not choices.** Nobody chooses which change they review. Three giving-backs or expired reviews in a day end new review offers until the next day.
- **A person is a GitHub account number.** A new login does not make a second person. When a login turns out to belong to another account, the devices that used it are revoked.
- **Only the test run needs a computer that can run the tests.** Writing and reviewing need nothing. An author who ran no tests is normal, and their statement says so.
- **Then the tests come first.** When the author ran none, only the test run is handed out. The two reviews open when the whole gate accepts it, so a change that fails its tests wastes nobody's review. It costs the time that two reviewers need, once for each version of the change. Without anybody who can run the tests nothing can be finished in either order; then the reviews are saved. The status of the task says what it waits for. This does not hold for checks of existing pull requests, which usually have the results of the project's own tests.
- **A project without tests needs nobody to run them.** With `docs-only`, which is what a policy gets that says nothing about tests, an author and two reviewers are enough. The evidence says that nothing was run. A change with one file that is not documentation fails.
- **A project can leave the tests to itself** with `quality.require_independent_test_run: false`. Then there is no seat for a test run, also in checks of existing pull requests, and an author and two reviewers are enough. The list of projects has `test_profile: null` for it.
- **Reviewers are drawn by lot,** or friends could approve each other's changes. For each open seat the board draws one person among all who asked for a review in the last 24 hours and could have this one. It does not matter whether they named the project, how often they asked, with how many computers, or whether their computer is on now. The review waits for whoever was drawn, and they get it the next time their program asks. After 12 hours one more person is drawn, and then whoever of them comes first gets it. When somebody cannot have it any more, or gave back too many reviews that day, the next one is drawn at once. Nobody is drawn for two seats of one change. For three people that we know at most one new account takes part, and always up to three, so a thousand new accounts help nobody. Played with this code, 20 volunteers who ask once a day and nobody who attacks, a change had its reviews after 17 hours in the median. [What somebody with many accounts gets](../../docs/security/threat-model.md#one-person-with-many-accounts) was played as well.
- **With fewer than three people to draw from** friends could have every seat in a minute. So then one seat of a change is given at once, and the others wait for more people, two days at most. In a project without a seat for the test run all of them wait, because there one friend would be enough. The same goes where only one volunteer reviews a change, because somebody trusted looks last; the tests may still be run at once.
- **Two reviewers with different AIs, when both kinds are there.** Whoever says that they use another company's AI than the first reviewer is led to that change first. It never makes anybody wait: with one kind of AI around, both reviewers have the same. This counts only among the reviews that were drawn for the same person. We go by `provider` in the claim, which nobody checks.
- **People in `quality.trusted_reviewers` have the last look** at every change and get no other review there; see [The final check](#the-final-check).
- **A project can be for some people only** with `volunteers.only`; see [Projects by invitation](#projects-by-invitation).
- **Not the same author again, where nobody is drawn.** Whoever reviewed somebody's work gets no other work by them for 30 days, unless nobody else comes for two days. The board does not say why, because reviews are blind. In a draw this rule would help the wrong ones: whoever writes many small, good changes would use up all honest reviewers, while their own other accounts give each review back. There the lot decides who meets whom.
- **A project can use the policy without volunteers,** for example only for its own checks. Then it is not in the public list and never drawn, and we look at it once a day at most. If somebody puts our label on an issue there, the maintainer reads that the policy does not ask for work on issues.
- **A name in a policy means an account.** GitHub gives a name away again when somebody has left it. So we remember the number of the account behind each name under `volunteers.only` and `trusted_reviewers` on the day when we first read it there, and look again once a week. Whoever takes the name over later gets nothing, and neither does somebody who takes a name that nobody had. The maintainer reads which names do not count, in the private answer for the project. To let the new account in, take the name out of the file, and put it back after the next look.
- **People go first.** Whoever writes under an issue that they want to do it themselves ("I'm on it") keeps volunteers away from it, for as long as [`claims.ts`](../protocol/src/claims.ts) says: seven days without another word, 28 at most, and never against a label that the maintainer puts on later. One person can hold two issues of a project like this, the oldest ones; otherwise one comment under each would stop everything. A change that somebody's assistant is writing at that moment ends, and they read why. It does not count against them. Once a change was handed in, it goes on. Because anybody can write such a comment and take it away again, one account ends one such change in 28 days, in all projects together, and an issue loses one. After that a change that has begun is finished, and a comment only keeps new volunteers away. Whoever has the job or asks for it can write the comment as well, and it says nothing against them.
- **While somebody writes a change, we look at GitHub every 20 minutes,** whether the issue is still open and approved and nobody wants to do it themselves. This costs one request and one row each time.
- **The first 100 open issues with a label are read,** the oldest first, all in one request. Those that nobody works on go before those with an assigned person or an open pull request, so a new issue never waits behind older ones that are taken. Beyond 100, the next one comes in when an older one is closed or loses its label.
- **An issue that waits for another one** is not offered while an issue that blocks it is open, or while one of its parts is unfinished. Work that has begun goes on. Nobody has to register the project again: whoever names the issue gets it as soon as GitHub shows that it is free. For everybody else it can take 10 minutes longer, because we remember for that long that it was not available.
- **An issue that cannot be read in the time a request has** stops nobody else. It is noted before it is read, left alone for an hour if the request ends there, and then tried again. Whoever names it is told the reason. An event from GitHub about it ends the wait. An issue that turns out not to be available costs two written rows.
- **Small projects do not starve.** A seat that has been open for 48 hours goes to anybody, however few people there are. While fewer than three owners take part in the whole network, nobody is drawn, and whoever asks first gets the review.
- **The evidence says how it was,** for example "2 of 3 reviews were assigned by chance, 1 went to somebody who could count on it, because fewer than three people could have it". With one or two project owners it says "too few projects take part for assignment by chance".
- **Two test runs that disagree need a third person.** If a volunteer says that a test failed before the change, although the author saw it pass, another person gets a test seat.
- **A statement that cannot be read any more never counts.** An approval is asked for again, from somebody else. If it was an objection or the author's own statement, the task stops. The evidence says how many could not be read.
- **Objections stay.** If a reviewer who objected is revoked or leaves, one more review of the same kind is needed, and the maintainer reads that an objection was set aside and why: in the pull request, in the evidence and in the list.
- **Reviews without an answer are counted.** A change can be written so that nobody who is careful comes to an end. From three reviews of it on that were given back or ran out of time, the evidence and the list of the maintainer say how many there were. It ends nothing, or a few accounts could end the work of others.
- **A finished result that loses a reviewer gets a new review.** If somebody is revoked, or leaves, after the result qualified, only that review is made again, by somebody who had nothing to do with the change yet. The old evidence does not count any more. Once the permission to open a pull request was given, there is no second try: the task is cancelled and its issue is free again, because a pull request can be on its way. Somebody who was revoked before counts for nothing in it any more, so nothing ends when they delete their data.
- **One bad change does not close an issue.** After a change that breaks the rules, one other account may try. Then the maintainer has to approve the issue again.
- **Preview mode has no public code.** Only the device that made the change can read the result, with a signed request.
- **Limits:** 3 devices, 2 jobs at a time and 12 claims a day for each account; 120 requests a minute; 40 requests to GitHub in 10 minutes. A first look at a pull request counts as many as it takes, usually 4 or 5 and at most 10; a later look counts 3. Work on issues counts 1 for each claim, although a claim can read up to three issues. Without an account: 120 requests a minute for each address. Addresses are kept only in memory. For requests they count for a minute, for new projects and the proof of an account for ten minutes. The next maintenance forgets them, so after 25 minutes at the latest. On Cloudflare the requests are counted in a copy of the Worker that the maintenance may not reach. There an address goes with the next request, or when Cloudflare ends that copy.
- **Leases** last 60 minutes for a change and 45 for a review, and at most 3 hours with renewals. A task ends 14 days after its last step: a version that somebody handed in, or a round of reviews that sent it back.
- **A stopped project is stopped everywhere within five minutes.** A computer that works asks every five minutes and before each step whether the job is still its own, with `renew`. The answer is 410 as soon as the operator has stopped the project. It reads 3 rows whatever is going on, and writes one when a third of the time is used up. [What that costs](#cloudflare) with thousands of volunteers is below.
- **The maintainer decides first.** `submission.max_open_pull_requests` in the policy, 1 by default, limits what may wait for a decision: our open pull requests, those that may be opened right now, and finished results. At the limit no new work starts there and no further pull request is allowed; work that already runs may finish. A merged or closed pull request makes room at once with a webhook. Without one we ask GitHub when somebody looks for work there, at most every 10 minutes, and less often the longer the pull request has been open: every 6 hours at last. The reason that people read says so.
- **Weekly limit.** It counts as well. No new work starts when the pull requests of the last 7 days and the finished results already reach the limit in the policy.
- **One busy project does not get everybody.** Volunteers who name no project are spread over projects first and over issues second.

## What the service says

Whoever takes over the service must not be able to print words under the name of the program, such as "Your version is not safe. Run: …". So the service sends codes, and the sentences come with the program: [`sentences.ts`](../protocol/src/sentences.ts).

- **Three places:** `error.says`, `reasons` in the answer to somebody who asks for work, and `refused[].reason` in the list for the maintainer. Each is `{"says": "pull_request_open", "with": {"number": 7}}`, and most have no `with`.
- **A gap takes a number or one of our own endings, never text.** For a code that it does not know, and for a gap that does not fit, the program shows one fixed sentence.
- **`error.message` is for people who ask by hand,** for example with `curl`. It has the sentence and sometimes a detail. Programs must not show it.
- **Why nobody can take something** has one table, [`refused.ts`](../protocol/src/refused.ts): a code for each reason, with what the maintainer and a volunteer read. A new reason without a line there does not compile. The longer sentence next to the code can quote strangers, so it only goes into the evidence.
- **Words of others are still in** the title of an issue, the result of a check, the objections and notes of reviewers, and the sentences that a project wants confirmed. A program has to mark them as words of others.

## Adding a project without an account

A maintainer can add their own project without joining, with a request that has no signature. The policy file on the default branch is the permission, so we need to know nothing about the person, and anybody may ask. It gives nobody more than the file already allows.

- **Limits:** 5 new looks at GitHub in 10 minutes for each address and 30 for everybody without an account together. People with a device have their own limit, which these requests cannot use up. A project that was read in the last 10 minutes is answered from memory and counts nothing.
- **A refusal is remembered for 2 minutes.** Until then everybody without an account gets the same answer, and GitHub is not asked.
- **Missing and private projects get the same answer.**
- **The address is never stored.** It is counted in memory for the 10 minutes of the limit and forgotten by the next maintenance, so after 25 minutes at the latest.
- **A wrong or incomplete signature is refused,** not treated as none.

### Found by the label

With `BOARD_FIND_PROJECTS` the board also looks for projects itself, so a maintainer only has to add the policy file and put the label on an issue or a pull request. Every five minutes it asks GitHub's search for open issues with `ai-contribution-welcome` or open pull requests with `ai-check-welcome`, and reads **one** project of the answer. It takes part if it could also be registered. Whoever does not want to wait registers it.

- **A label without the policy file means nothing.** The search says whether the file is there, and the look reads it as always. A project with labels of its own names is not found and has to be registered.
- **Made-up projects do not push the others out.** Anybody can put the label into thousands of them. One search asks for what changed last, the next one walks through all of them from the oldest to the newest. Of what nobody has read yet, the projects of the oldest account or organization get one half of the places, and chance decides about the other half, with the same chance for each owner. An owner gets 3 looks in a week, however many projects are there.
- **It gives nobody more than registering does.** A project that was found is a new one, with the share of the work that all new ones have together.
- **What does not take part is read again after a week,** after a day if GitHub did not answer, and with the next search if the policy file has changed in the meantime.
- **The price:** at most 288 searches and 288 looks a day, together about 900 requests to GitHub, and at most 2,600 written rows. A run takes about 4 ms, and about 6 ms with the largest policy file; every tenth of those was over the 10 ms of the free plan here. If one is cut off, the next run goes on with another project.
- GitHub's search and the time that it needs to know a new label were not tried for real, only with made-up answers.

## The final check

With `quality.trusted_reviewers` in the policy, one of these people looks at a change after everything else has passed. `quality.final_checks` can ask for two or three of them.

- **It comes last,** so nobody looks at something that fails anyway. If another review is needed again, for example because its author was blocked, the final check waits for that one.
- **Nobody has the last look at their own work.** If the author is the only one on the list, there is no final check. Then the change needs at least two ordinary reviews.
- **These people get no other review of a change in the project,** except the security review if they are [named for that](#the-security-review-by-people-you-name) as well, and no test run, for as long as volunteers [come first](#when-no-volunteer-comes). They can write changes, and write or read plans.
- **With `independent_reviews: 1`** there is one ordinary review, for security. The final check covers whether the change is right.
- **They get it only when they name the project** in `repositories`. Anybody can write a name into a policy, and must not be able to send work to that person.
- **They read more than the other reviewers:** what the author says about the change, and the test run that counted (`to_check`). No names.
- **An objection counts like any other.** The change [goes back](#when-a-change-goes-back), and then all checks start again.
- **Giving it back costs nothing.** They can take it again, also after it expired. With several waiting they get another one first.
- **Everybody can see why nothing moves.** The status of the task has the check `final_check`, and the list for the maintainer says at once that this issue waits for somebody on their own list. Volunteers find nothing there, and `reviews_wanted` does not count it.
- **It can wait until the task ends,** 14 days after the work began. Until then it counts towards `max_active`.
- **If somebody on the list renames the account,** change the policy at once: under the new name nobody finds them on the list. We learn the new name when the person adds a device again, and from then on their final checks of undecided work do not count, and the seat opens again. The old name is free on GitHub, but whoever takes it does not count: we remember the number of the account that had the name when we first read it.
- **If nobody on the list comes,** change the list. That ends the tasks that are running in this project, as every change of the policy does, and their issues are free again.

## The security review by people you name

With `quality.security_reviewers` in the policy, only the AI of these people does the security review, of changes and of checks of pull requests. Without it any volunteer whom we know can.

- **They get it from the first moment,** next to the other reviews, for every version again. They have to name the project in `repositories`, as for the final check.
- **They get no other review and no test run there,** so that they are free for this one. Whoever is under `trusted_reviewers` too has the final check at the end as well.
- **An objection of anybody else counts as always.** Only the approval has to come from them.
- **Giving it back costs nothing.** They can take it again, also after it expired.
- **Never their own work,** also not one part of a goal that they built. After the [days for volunteers](#when-no-volunteer-comes) they may, and then the pull request says so. The other people of the project cannot take it even then, because the maintainer chose who does it.
- **Everybody can see why nothing moves.** The status of the task has the check `security_review`, and the entry in [`open_checks`](#the-list-for-the-maintainer) has `named: true`. In the public list it counts in `final_checks_wanted`, like the final check, and not in `reviews_wanted`.
- **`named: true` in a claim** asks only for what somebody was named for: this review and the final check. The program does that when the week of its person is done.
- **A plan ignores the setting,** because the maintainer reads all of it.
- **Another list ends the running work,** as every change of the policy does. So nobody who gets into the file can put their own reviewers into work that has begun.
- **Names count as in the final check:** by the account that had the name when we first read it.

**Without names, somebody known takes the security review first** as long as somebody new could still do the other one. Otherwise the change would wait for a second person whom we know.

## When a change goes back

Reviewers often find something. Then volunteers go on with the change until it is right, and nobody is tied to it. `src/rounds.ts` has the rules, without a database.

- **Everybody looks before it goes back.** So the next version repairs everything at once. It goes back when the last review is there, or 48 hours after the first objection. It does not wait when tests or an automatic check failed, or when something should not reach anybody else.
- **Only something serious sends it back:** a serious finding, a failed test, a "no" on the checklist, or a problem from before that is not solved. Small remarks go along to the next writer, or stand in the pull request under "Worth a look".
- **Whoever is there writes the next version.** The public list counts it as work that waits, also after a new start and after an answer of the project, or no computer would come for it. They get the last version and everything that was found, without names. Whoever wrote a version, also one that was given up, never reviews this change. Somebody whose versions came back twice lets others go first for a day.
- **It is always about the code that the project has now.** The last version is brought along when none of its files changed there. When one did, the work ends and the issue is free again.
- **The next reviewers look for themselves first.** Then they say about each problem from before whether it is solved, not solved, or never was one. An approval that leaves one out is refused. One "not solved" keeps it open. When all others say that it never was a problem, and they are at least two, whoever named it does not review this change again, and the pull request says so. A problem about safety is settled only by a security review.
- **One round asks about 20 problems at most.** When there are more, the places go in turn to everybody who found something, safety first, so nobody can hide the problem of somebody else behind many of their own. As long as others are left, the change goes back once more with them, also when everybody approves it.
- **What they write next to it can describe a flaw that everybody can use today.** So an approval that names another file there is refused. Of an objection, the words of the security review that name one go only to the maintainer, and so does such a reason to ask the project.
- **After `quality.suggest_restart_after` reviews** (2 when the policy does not say, or `never`), reviewers who object also say how to go on: repair it, start over from the project's own code, or ask the project. That takes more than half of them and two accounts. With one reviewer, two different ones in a row have to want it. A new start takes along the reason and the open problems, and none of the small remarks.
- **The project is asked** when reviewers want that, or after `quality.ask_me_after` versions (10, or `never`). Until somebody answers, volunteers do nothing. After 14 days it ends and stays on the list for as long as the label does.
- **Who may answer:** the owner, whoever may approve work there, and `trusted_reviewers`. We ask GitHub each time, except about the last ones, because the policy names them. An answer approves nothing. "The test is right" goes along to everybody after it, and that question is not asked again. After any answer it takes as many reviews as at the beginning before reviewers can ask once more.
- **They can write the next version themselves,** also while volunteers wait. That is an answer, too.
- **A later version that breaks the rules of the project** never takes the place of the one before it. It counts as a version, and the next writer reads what was wrong with it.
- **When a writer is blocked or leaves, or a version did harm,** the next one begins from the project's own code, and nothing of the old one is kept. When a change that never went back loses its only writer, the work ends and the issue is free.
- **Label off, label on:** the work ends and begins again from the project's own code, without the old version. The same happens by itself after the policy changed, and after the text of the issue changed and the label was put on again. We look every six hours. Whoever only corrected a test chooses "I changed something at GitHub, go on". "Start over" as an answer keeps the last version for the maintainer.
- **A plan** goes back like a change, and after two corrections it is reported with the objections. Nobody asks about it, because the maintainer reads all of it.

The evidence and the pull request say how many versions went back, who wrote a part of this one, which serious problems all others called none, and what somebody said in the name of the project, with the account. Each statement holds fingerprints of the words that its reviewer was shown (`told`), so nobody can put other words there afterwards. A statement that leaves some of them out is refused, except for words that the project said while the job was already running. Then the pull request and our check at GitHub say that so many reviews were made without them.

**What we do not see:** that somebody corrected a test at GitHub, because nobody tells us its file. Whoever did that says "go on".

## When the writer does not open the pull request

Their computer can be off for a week. So whoever wrote the last version has one day for it. After that a computer whose person allowed it asks with `POST /v1/openings`, and gets one finished change for 30 minutes. The rest is the same as for the writer.

- **Who:** only accounts that have helped here before. Nobody who wrote or reviewed a version, or gave a job of this change back.
- **Somebody known who is not of the project looked at it.** At least the correctness or the security review of this version is by such an account; whoever the policy names for the security review does not count. Otherwise somebody could write a change, do all checks for their own project, and get it into the account of a stranger. A change that only the project itself has checked waits for its writer.
- **Only silence passes a change on.** When the writer says no, or GitHub does not let them open it, nobody else gets it. Otherwise this would be a way around a project that blocked somebody.
- **One change at a time for each account,** and whoever lets it pass does not get the same one again. Five people get a try. A turn that is given back before there was a permission is none of the five. Meanwhile the writer waits, and after that they can open it, too.
- **Not where a person has to sign or confirm something,** because nobody can do that for the work of somebody else.
- **The rules of the project about one person count for whoever opens it,** because it is their name at GitHub. It makes nobody known here.
- **Before every permission we look for a pull request** by the writer and by everybody who had a turn. A closed one is an answer of the project, and then nobody opens it again. When whoever opened it for the writer closed it, is nobody of the project, and nobody of the project wrote a word there, it is no answer: the next one can open it, and this account opens nothing for others for 30 days. When GitHub does not say who closed it, it counts as the project. Without an answer of GitHub there is no permission.
- **Everybody can read who did what.** The first paragraph of the pull request and a line in the commit name the writer, and the certificate says in `opened_by` who may open it. It is signed again for each permission, so a pull request of somebody whose turn is over does not fit any more.

## When no volunteer comes

Volunteers come first. After `quality.own_checks_after_days` (7 when the policy does not say, 0 for at once, `never`) people of the project can take every check that is still open, also several of one change. They ask with `finish` in the claim and name the project.

- **Who:** the owner of a personal project, whoever put the label on, and `trusted_reviewers`. GitHub is asked whether the first two still have rights there, when they get a check and again when the permission for the pull request is written.
- **The days begin with the work on the issue,** and the day stands in the job from then on (`own_checks` in the task), so whoever applies the rules again comes to the same answer. Volunteers can still take a check after it, and the end after 14 days stays.
- **For a pull request that was there already, they begin with the label,** or without one when volunteers could take it first. We read it only when somebody asks for work, and for days that may be nobody. So `finish` has it read as well, for whoever asks. With `look` it hands nothing out, so that the program can say what is missing and from when on before it asks for a yes. Among those without a label only people of the project choose which one is read. `max_active` counts here too.
- **Each version waits at least two days,** or the days of the policy when they are fewer. Otherwise a correction that comes late would never be seen by a volunteer. Only the board counts these two days; the pull request says how long this version waited.
- **Also for a change that their own AI wrote.** Two things never go to its author: the last look, and the decision about an objection. If nobody else is there, the objection stays open, and the maintainer reads it.
- **It counts as the last look** when a trusted person did a review of exactly this version. A test run alone does not, and neither does a look for security holes while nobody has seen whether the change is right. It is one of `final_checks` and not all of them.
- **It never reads like the work of strangers.** The pull request and the evidence name the account, count accounts and not checks, and say that none of it is an independent review. "No volunteer came" stands there only when nobody did. Whoever took a check and did not finish it is counted, because that can be a warning.
- **After two days the owner can do one review,** or whoever put the label on, also when they are under `trusted_reviewers`: the one that only somebody known can do, once somebody who is not of the project has finished the other one. The final check still comes after it, also from the same account. The pull request and the report say in one sentence that one account did both, and how many independent accounts reviewed the change. The gate checks all of this but the two days.
- **It makes nobody known** and counts in no total. It is outside of the weekly limit, and one account gets at most 60 such checks a day.
- **An objection stops the change** as always. When somebody objected and is gone, a check by whoever wrote the change does not fill that place.
- **Before that time they are volunteers like everybody else,** with the same rules. The evidence and the pull request still say that the check comes from the project.
- **The list for the maintainer** has these changes in [`open_checks`](#the-list-for-the-maintainer), with what is missing and from when on it is theirs.
- **Not for plans:** a maintainer can write the parts themselves.

**What our check at GitHub confirms by itself,** without believing the board: that each of these accounts is the owner, on the list in the policy, or put the label on by the same rules as here, and that the days were over when the pull request was opened. If not, the result is `unconfirmed`.

**What nobody outside can see:**

- That no volunteer came, and how long the last version waited, is only the word of the board.
- Whether somebody still has rights is asked through the list of people who can be assigned to an issue. In an organization that includes [members who may only read](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/assigning-issues-and-pull-requests-to-other-github-users). Somebody who put the label on, and whose rights were only reduced after that, still passes. Somebody who was removed does not.

## Projects by invitation

With `volunteers.only` in the policy, only these people and those in `quality.trusted_reviewers` write, review and test in the project. That holds for checks of pull requests and for plans, too. It does not matter who wrote a pull request that already exists.

- **Nobody else gets a seat.** Whoever names the project is told that this account is not on its list. Whoever names none is never led there. In the list of projects it has `by_invitation: true`.
- **People on the list have to name the project,** for the same reason as above.
- **The rules against friends do not apply,** because the maintainer chose these people: neither chance, nor the two days, nor the 30 days without the same author. They still never review their own work, and nobody has two seats of one change, whatever computer they use. They are not told who the author is, but with few people on the list they can guess.
- **The evidence says so:** "3 went to somebody the maintainer named".
- **The names come from the policy at the commit that the task is based on,** never from a volunteer. If the policy changes, the running tasks end.
- **A list that is too short finishes nothing.** An ordinary change needs an author, two reviewers and somebody who runs the tests, each of them another person.

## Checking pull requests that already exist

A project switches this on with `checks:` in its policy; see the [protocol](../../docs/protocol/README.md#checking-a-pull-request-that-already-exists). Only this file decides about it. So a project can ask for checks without accepting pull requests from volunteers, and also when another file, such as `AI_POLICY.md`, closes it to agents.

- **One label, one check.** Putting the label on starts one check of the newest commit. After another push the label has to be put on again.
- **Or no label at all.** With `pull_requests: outside` or `all` in the policy, each new pull request is checked once, for the commit it has when the check starts. After another push only the label asks again. Bots and drafts always need the label.
- **Those with a label go first,** then the ones that have waited longest. Without a label, a pull request has to be untouched for an hour and at most 30 days old. If GitHub's time of the last change misses a push, the hour starts when we see the new commit.
- **A stranger with many pull requests cannot use up the volunteers.** Without a label, a project gets at most `max_per_week` checks in 7 days, and an author gets one at a time and two in 7 days, in all projects together. We compare account numbers.
- **Bound to one commit.** Before every seat and before the report we look again: still open, same commits, same target branch, the maintainer still asks for it, policy unchanged. Otherwise the check is cancelled without a report.
- **The author cannot make it disappear** with another description, or by turning the pull request into a draft. Once a check has begun, both are ignored, and the reviewers keep the description from its start. A push, another target branch or closing it does end the check.
- **The author gets no seat,** on any device. We know the author by account number, so a new login changes nothing. In simulated mode only the login counts.
- **Too large to be checked here** is said before any file is read. The setting is above.
- **What cannot be checked is remembered** with the reason. The report route names it. A volunteer who asked for this project only learns that there is something that they cannot change. We look again after an hour, or as soon as GitHub reports a change.
- **Two stops use up a label.** If a check is stopped twice, somebody has to put the label on again.
- **Both results are final.** A newer report about the same commit replaces the older one. If one of its reviewers is revoked or leaves, the report is withdrawn.
- **Never released.** The release routes refuse this work, and nothing is written on GitHub.
- **Limits:** `max_active` checks for each project at the same time, and at most two pull requests are read for one claim. We see the 20 open pull requests with the label that changed last. Of those without a label we keep the 20 that have waited longest and find the others later. `checks_wanted` in the list of projects does not consider the limit for each author, so it can be too high.

## Plans for large work

A project switches this on with `plans:` in its policy. A maintainer puts the label on a large issue, and volunteers suggest how to split it. [For maintainers](../../docs/guides/maintainers-reference.md#something-big) it looks like this. A plan travels as a change that adds one file, `plan.json`, so reservations, hidden authorship, reviews and evidence work as for every other change. It never becomes a pull request and ends in a signed report, and no program ever puts the label on its parts.

- **An issue with this label is never handed out as ordinary work,** even if it has the other label too. If the label does not count, for example because a program put it on, nothing happens, and whoever names the issue is told why.
- **One person writes it, two read it.** Only people whose claim says `plans: true` are asked to write one. They need no tests on their computer, and one plan comes before ordinary work for them. Nothing is run, so there is no seat for tests, and the project's checklist does not apply.
- **An objection sends it back,** once both have read it, and whoever is there writes the next plan. They get the earlier one. After the second correction it is reported with the objections. They warn the maintainer and stop nothing.
- **It ends in a signed report** and never in a pull request. So `tasks.max_active`, the weekly limit and the limit for open pull requests do not count here, only `plans.max_active`. Rules of other platforms about people and AI providers apply, those about changes do not. Nor does it matter whether somebody is working on the whole issue: the maintainer asked for the plan.
- **Whoever wrote or read a plan reviews none of its parts,** not even by running tests. That includes people who gave it back. They may do a part. A part is an issue that GitHub shows below the large one when its work starts.
- **A plan has no final check,** because the maintainer reads all of it. Two people read it, whatever number the policy says.
- **A plan has at most 64 KiB,** which is about 20 long parts or 50 short ones. Larger goals are planned in two halves.
- **A new label replaces the old plan** as soon as somebody begins with the new one.
- **If two people fail to write one,** the label has to be taken off and put on again. If somebody who took part is revoked or leaves, the plan does not count any more, and a new label is needed too.
- **A new label can take 10 minutes to be seen.** Asking for the plan makes us read the list of the project again, at most that often, and for everybody together 12 times in 10 minutes.
- **The answer says when the issue has changed** since the plan was written. We compare it with GitHub when somebody asks for the plan, at most every 10 minutes. The project itself always changes, so that alone does not count: the report names the commit.

### The last part

Each part can look harmless while the whole is not. So every part of a goal with a plan by volunteers knows its place, and somebody looks at all of them before the last one is merged. Work that a maintainer split by hand is not affected.

- **One part always comes last.** A part can start while another one is open that nobody has begun, or when all others are finished. An assigned person or an open pull request counts as begun. A merged pull request of ours counts as finished, also when its issue is still open.
- **The last part names every file that the others changed.** The names come from the merged pull requests on GitHub, because somebody can add a file after our checks. At most 600 are named and the rest is counted. A part that was closed without a pull request adds nothing. This costs one request to GitHub for the parts and one for each 25 pull requests. When GitHub cannot be read, only this part waits.
- **Nobody who built a part does its security review.** That means everybody who opened one of those pull requests and everybody who built one here, by account. They can still do the other reviews and, if the maintainer trusts them, the final check.
- **The security reviewer says which files they did not read.** Without that list the review is refused. If they left out more than half, somebody else gets the seat.
- **An objection to the whole reaches the maintainer at once,** whatever becomes of the last part, because the others are merged by then. See [below](#flaws-in-code-that-is-merged-already).
- **What we cannot see:** a part that was merged from a pull request that did not close its issue and is not ours. And if all other parts are finished elsewhere or closed while one is in work, that one was not begun as the last, and nobody looks at the whole. Before its pull request is sent, the board reads the other parts again, and then the text says so. What happens to them after that is not looked at.

## Flaws in code that is merged already

Everybody could use such a flaw until the maintainer has fixed it. A reviewer can come across one in any kind of work. `src/merged.ts` has the whole rule.

- **What counts as one:** a finding about a file that the change does not touch, or about no file. For ordinary work it also has to be about security, by its category or because the security reviewer says it. "The other caller breaks" is something the author has to read. In a report about an existing pull request it does not matter who says it or what kind of flaw it is, because everybody reads that report. For the last part of a goal everything outside of the change counts. A plan names files of the project all the time, so there only the category counts.
- **It never comes with an approval,** because approvals are public. The statement is refused with that explanation, also the author's own. The reviewer puts it into `for_maintainer` next to the statement, or objects when the change must not go on.
- **`for_maintainer` holds up to 20 remarks that stop nothing.** A remark about a place that the change touches is refused, because it belongs into the review itself: a new or deleted file, a changed file without a line, and up to ten lines around everything that was added, altered or taken out. `touches` in `packages/interop` decides that, here and in the reviewer's program. Next to an approval, a serious remark has to name its file. Only the maintainer can see that there is one: the evidence, the status and the lists do not mention it.
- **When somebody objects, only people with a say in the project read it.** The author learns that there is something, and reads everything about their own files. The reason for a point of the checklist reaches them when it names nothing but files of the change. A reviewer can also reject something and tell the reason only to the maintainer. Then the author reads that there is one.
- **A public report leaves the whole statement out,** because nobody can take a word out of something signed. It still says "objections" and that one is not shown, and the maintainer gets everything that this reviewer said. This concerns checks of existing pull requests, and plans.
- **People with a say** are the owner of a personal project, and everybody who has rights there today and is named in `tasks.approvers` or, without names there, put one of the policy's labels on. We compare account numbers, because a login that was given up can be registered again. GitHub is asked each time (2 requests). Everybody else gets the same answer as when there is nothing.
- **They find it with `GET /v1/repos/:owner/:name/private`,** which lists everything for the project and says what was read before, 100 at a time. A stop hides nothing: they can read them while the project is stopped by the reports of volunteers or blocked by the operator. The public list has a line only for objections to a goal, without a word of what they are about. They go away when the last part is merged, and everything after 90 days. If the reviewer leaves or is revoked, their words are deleted and one sentence says that somebody had something to say.
- **The notes belong to a project and not to its name.** Whoever renames their account at GitHub gives the old name away, and a stranger can make a project there. So we remember GitHub's own id of the project. Another one under the same name gets none of the notes, and as soon as we see it, they are deleted and open work ends.
- **What we cannot see:** a finding for a file of the change whose words describe merged code, and a flaw in lines of that file that the change did not touch.

## Jobs that nobody gets again

A volunteer's program can say why it gives a job back, with one of four fixed reasons. `src/given-back.ts` has the rules.

- **`provider_refused` and `suspicious_project`** can be about the last version or about the issue. When there is a version, the next one begins without it, and nobody gets its words. Without one the work ends for this approval, because another try could cost the next volunteer their account. The maintainer reads that an assistant could not work on it, that this can be a mistake, and how to ask once more. Nobody is blamed.
- **`whole_unreadable` ends the last part of a goal** when a security reviewer cannot read enough of all parts. The maintainer reads that nobody can finish it here. The change that was written for it is lost.
- **`tests_do_not_work` means that the project's tests fail before anything was changed.** After one report the maintainer reads it, and others can still try the job. When two people have said so who have both finished a job, it ends. Reports from two computers of one person count once. When the author of the change signed that the tests gave a result, a report about the test run counts nothing. This never counts toward stopping a project, and a tested change or a finished test run clears it.
- **Two people stop a project, for a week.** Both must have finished a job in the last weeks, otherwise two new accounts could do it. A job in a project of their own, or in one that only takes people from a list, does not count, because anybody can set that up. Nobody gets work there and work in progress ends. The project comes back after a week, or when the operator has looked. The same people cannot stop it again. Neither of the two may have written what the other could not work on, and two reports about changes by the same author count as one. Refused checks of pull requests, corrections and whole goals never count, because somebody else's words can be the cause.
- **One person can end one job in each project,** and at most three in 30 days. After that a job is only given back, and somebody else gets it.
- **After two jobs that somebody gave back, they get no more from the same person's projects that day.** The cause can be the project, for example tests that never work. Other projects go on.
- **Whoever gives back jobs of three people in a row gets one a day** until they finish one. Several jobs from projects of one person count as one. It does not matter why, and a job that ran out of time or a change that the automatic checks refuse counts as well. An issue is over when two people gave it back, so otherwise two accounts could end every issue of a project in minutes.
- **Whoever keeps handing in something dangerous gets no work for a while.** Reviewers overlook something now and then, so otherwise one person could try until it gets through. A version counts when two different people found something new in it that is about safety, chance had decided for both that they look at it, and at least one of them is somebody whose objection counts by itself. Somebody who can choose a review could bring a friend and take the work from somebody honest. So in the first weeks, when there are too few people for a draw, this stops nobody. With two such versions within 30 days, and more than a third of all that the account handed in, there is no new job for 30 days, and from the second time on for 180: nothing to write, to review or to open for others. What somebody has already they can finish. When all who look later say that it never was a problem, it does not count any more. Work in a project of their own counts for neither side and goes on. A program decides this and can be wrong, so the person reads why and until when, nobody else learns it, `metrics` counts them, and `unblock_owner` ends it. The rows are in [`kept-out.ts`](src/store/kept-out.ts). **What it does not stop:** somebody with many accounts, who loses only one at a time.
- **Whoever disconnects while others review a change of theirs gets nothing to write for 30 days.** A version counts only when everybody has looked, and until then the board tells its author nowhere that somebody objects. But the public list of open checks says when one more review is needed, or nobody would come for it, so an author can guess it, leave and begin again. Hiding that would cost more than it brings. So leaving costs the same whether anybody objects or not. They can review meanwhile, and in projects of their own nothing changes. It holds for every computer that takes a change in review with it, also when the account has another one, and for whoever wrote an earlier version of it. `unblock_owner` ends it. **What it does not stop:** whoever opened the issue as well can close it or change its text, and then the work ends for everybody. For the next try they need a new approval by the maintainer.
- **The operator** gets the list with `projects_to_look_at`: stopped projects first, then those with reports, then those where at least five people gave work back in 30 days. `block_repository` with `blocked: false` starts the project again and takes the reports from the list. One that started again by itself stays on it.
- **What stays possible:** two accounts that each finish a job first can stop a project for one week, and end single jobs with `tests_do_not_work`. Every new account can end one job in a project with `provider_refused`.

## The list for the maintainer

`GET /v1/repos/{owner}/{name}/results` lists every result about a pull request that is still open: `verified`, then `no_objection`, `objections`, `in_progress` and `outdated`, inside each the oldest first. A page has 100 entries; `next` is the `cursor` for the following one.

**Everything in it is public,** and nobody has to sign in: the number, title and commit of the pull request, the result, the time, the first objection, what the automatic checks only suspect, and the address of the evidence. How many of our pull requests are open, and the limit, are there too. Names of volunteers are only in the evidence. A finished change for a project that only wants previews comes in `previews` and not among the results.

- **Serious security objections are not quoted.** The list says only "a serious security objection; read the report", or "an objection that only the maintainer can read" when it may be about merged code. The evidence is public too, so the first keeps the text out of lists and notifications, not secret.
- **Titles, reasons of results and notes were written by strangers** or contain names of their files. They are cut to one line of 300 characters. Show them as text.
- **After another push, or with another target branch,** the entry moves to `outdated` and says that the result is about something else.
- **It can be 10 minutes old.** We compare each page with GitHub at most that often, and all strangers together cause at most 60 requests in 10 minutes. If GitHub cannot be read, the last known list is shown.
- **Previews have a page of their own,** `preview_url` in `previews`: the change, what the author and the reviewers said, and what the automatic checks suspect. It names nobody, because nobody asked the author whether it may be sent. It has no signature, and the code of the change leads to nothing, so it cannot pass for a pull request of ours. It stays until the job is 14 days old, or until the files or the policy change.
- **`tests_run` says whether a volunteer ran the tests:** `true`, `false`, or `null` when there is nothing to run or the result is about something else by now.
- **What somebody has begun is in `under_way`,** on the first page: the numbers of the issues, without who or since when. Such an issue leaves the list when its pull request is open, or when the work is given up.
- **What a reviewer's program noticed is in `notes`,** also when the reviewer said nothing about it.
- **What nobody can take comes in `refused`,** on the first page: issues and pull requests that the maintainer asked for, each with a [code](#what-the-service-says) for one sentence about what they can do. What they have to change comes first, then what passes by itself, with the time of the next look. An entry goes when somebody takes the work, when GitHub no longer lists it, or when the next look finds it corrected. With a webhook it goes at once when something happens to the issue. `refused` has 100 entries at most and `previews` 20, and `left_out` says how many more there are of each.
- **A refusal is only known once a volunteer has asked for that work,** because nobody reads issues in advance. A claim reads up to three of them. The same one is left alone for ten minutes afterwards, a pull request for an hour. In a project without volunteers the list therefore stays empty.
- **Changes that went back are in `went_back`,** on the first page, those that wait for the project first: which review it is at, what is solved, and why the project is asked. The words of the problems are of strangers. About safety, and of problems that name a file outside of the change, it only says how many there are.
- **What has begun and waits for somebody is in `open_checks`,** on the first page, the longest wait first, 100 at most: a change or a pull request with a free check that nobody has taken. `missing` names the checks, `since` is when they became free, and `yours_from` is the hour from which people of the project can [do them themselves](#when-no-volunteer-comes), or `null` for never. With `named: true` the security review is only for [people whom the policy names](#the-security-review-by-people-you-name). A change that only misses the last look is in `refused`, because that waits for somebody on the maintainer's own list.
- **Results leave the list** when the pull request is merged or closed, and after 90 days, when the evidence is deleted.

## Rules of other platforms

A project may have written its rules in another format, or its issue may be taken on another platform. [`packages/interop`](../../docs/interop/README.md) reads both, and the board follows it:

- **The strictest file wins.** The policy, its digest and the origin of a task always come from all files together. A ban in any of them stops the work, also after it started.
- **A file that cannot be read stops the work.**
- **Rules about people** (vouch lists, AI providers, limits for each person) are checked before somebody starts and before a pull request. The provider is what the device says about itself.
- **Taken elsewhere:** the public lists are read at most every ten minutes, and again right before a pull request. Anybody can write a comment that looks like a claim there, so such a claim delays a finished result and never deletes it.
- **Sentences to confirm.** Some rules ask the submitting person to confirm a sentence, and then only a person can submit. The status of a finished result shows it to its author, and the release request has to repeat it word for word. More than 20 sentences, or one with more than 500 characters, stop the work before it starts.
- **Rules written for people,** such as an `AI_POLICY.md` in prose, stop the work, because software cannot tell whether they allow it. The project is then listed as not accepting work, and only preview mode goes on. The maintainer can change that: naming exactly this file under `guidelines` in our policy file says that both hold together. Volunteers' agents then read the text, and nobody has to confirm anything.
- **Only `AGENTS-CONTRIBUTING.md`:** no work. That file invites others, and only our own policy file gives permission.

## What it stores, and for how long

The complete list, with the reason for each, how long it stays and what goes when somebody deletes their data, is on the page [What the noticeboard keeps](../../docs/guides/what-the-board-keeps.md). It is written for the people it is about.

[`kept.ts`](test/kept.ts) ties each column of the database to a line of that page. A new column without one fails a test. Whenever a test deletes somebody's data, the whole database is searched for their account, name, gist and computer, also inside signed texts, and what is found has to stand on the page as something that stays.

For whoever runs a board:

- **Deleting does not reach Cloudflare's backups.** It can bring back each state of the last 30 days, and we know of no way to take a single person out of that. So `go_back` deletes again whoever left since then. Never bring a state back in another way.
- **A person asks you to delete something and cannot do it themselves.** `DELETE /v1/devices` deletes all computers of an account, and any computer that is connected with that account can send it. You have no key for it, and need none.
- **Logs hold failures only:** the route, the status, the time it took and the class of the error. Never a body, an address or a name.

## The public record

Nobody should have to trust whoever runs this board. So it can sign one line a day, and each line holds the fingerprint of the one before: whoever changes the past has to change everything after it. The format, and what it does not show, is in [`record.ts`](../protocol/src/record.ts). **It is off** until `BOARD_RECORD_REPOSITORY` names the project that publishes the lines.

- **Receipts.** Whoever hands in a change or a review gets one, signed, with the time. It is written in the same step as the entry. Asking again brings the same one.
- **The line of a day** comes an hour after midnight UTC, also for a day on which nothing happened. After the board was off it writes the missing days, three in each run. Nothing goes into a day that has its line, even when a clock is wrong.
- **Finished changes** go in as soon as everybody can read about them: a change with the permission to open the pull request, a check or a plan with its report. Their fingerprint is public, so anybody can ask whether they are in the record, with `GET /v1/record/entry`. After a backup was played back, one that was lost stays lost, because nobody has a receipt for it.
- **An old key.** A receipt that leads to its entry is ours, whoever signed it, because only we knew the number in it. Only for an entry that has to be made anew does the signature of today's key count.
- **The board cannot write at GitHub.** A workflow over there fetches the lines. Before each line the board reads what stands there, without a login. If it cannot, it signs nothing and asks again after half an hour.
- **After a backup was played back** it takes its lines back from GitHub, six in each run, and goes on after the last one. It cannot prove entries of those days any more. Whoever shows a receipt for one gets an entry of today and a second receipt, once. The first receipt stays with them and shows that the entry came late: a board that cheats could do the same. `go_back` refuses as long as the workflow has not fetched the newest line. Otherwise the board could sign that day twice, and it would look as if it had cheated.
- **It stops** when GitHub shows another line of ours with the same number, or when lines are missing between ours and those. The log says `two_lines` or `unclear`. Lines that somebody else signed count for nothing.
- **Reviews name the newest line that their computer has seen.** An old one is fine. One that never existed is refused, because later it would look as if the board had taken it away. A line that is not here is looked up at GitHub first.
- **Losing the key and the database together ends the record.** The board does not begin a second one as long as lines stand there that it cannot read.

Measured in workerd at the end of a year, on the same busy computer: reading the file of the year takes about 3 ms, a line for 3,000 entries up to 5 ms, and six lines that come back 5 ms.

## Open points

- **Few people are known in the first weeks.** Changes wait for them, and `metrics` shows how many and for how long.
- **Nobody can see whether two accounts are two people.** Each pull request says so.
- **In a small network only knowing people helps.** With one or two projects, chance cannot keep friends apart.

## Cloudflare

One Worker in front of one SQLite Durable Object; see [`wrangler.jsonc`](wrangler.jsonc). It deliberately holds no account, route or public address. A small program adds them:

```sh
node tools/our-board.mjs new ../my-board somebody.workers.dev   # your free address, or one on your own domain
node tools/our-board.mjs up ../my-board                         # signs in, puts it on the internet, signs out
node tools/our-board.mjs look ../my-board                       # does it answer, do its timers run
node tools/our-board.mjs stop ../my-board                       # hands out nothing and opens nothing; "go" goes on
node tools/our-board.mjs ask ../my-board revoke_owner login=somebody   # each action of the table above
node tools/our-board.mjs back ../my-board 2026-12-29 14:00      # everything it knows as it was then, see below
node tools/our-board.mjs delete ../my-board                     # with everything it knows
```

`new` makes a board for trying, with a name of its own at Cloudflare. With `--real` people prove their accounts and results count, and no pull request opens before you type `go`. `up` asks for a GitHub key that can only read, and shows the link to make one. Later it brings a newer version up. The key with which the board signs goes to Cloudflare and is kept nowhere else, not even on your computer. So whoever has your folder can stop the board, but cannot sign as it. A board that was deleted begins again with a new key, and programs that work with it have to learn that key.

### Going back to an older state

For the day on which the database is broken. Cloudflare keeps [each state of the last 30 days](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/), and `back` brings one of them back.

- **What is lost:** everything since then. Whoever connected since then has to connect again. A pull request that opened since then stays open, but the board has no evidence for it any more, so our check at GitHub cannot confirm it again.
- **What is not lost:** who left, and who has to stay out. Before it goes back, the board notes in a second, empty database which computers were deleted or disconnected, and which accounts and projects were blocked. In the older state all of that happens once more, and then the notes are deleted. It also holds when you go back too far first and then to a later time.
- **What you have to do once more:** unblock. An account or a project that was blocked at that time is blocked again, also when you had unblocked it since then. The board does not do that by itself, because the list of the blocked can be what is broken.
- **Afterwards the board hands out nothing** and lets no pull request open. Look first, then type `go`. Before every permission it asks GitHub whether that pull request is open already, so none opens twice.
- **When it stops halfway,** the same command once more finishes it, and `look` says so until then. In the time between, whoever had left is there again.
- **`undo`** leads back to the moment before, within 30 days. Whoever left in between is deleted there too.
- **When the database cannot even say who left,** the board refuses and names what it cannot read. `ask <folder> go_back to=<time> blind=true` goes back all the same. Then people are there again who had deleted their data, without a key, and nobody can delete them. So first try a time shortly before the fault.
- **When a new version of the program broke it,** put a repaired one up first. Otherwise the older state breaks in the same way.
- **On your own computer** the database is a file. Stop the board and put an older copy in its place. Then nothing is done again.

Cloudflare's own older states were never tried, because that needs an account. The tests make their own: against the rules, and in Cloudflare's runtime with its real way to start again.

### Where the data is

The database of a board stays in the European Union, and nobody has to choose that. Cloudflare promises that it [only runs and stores its data there](https://developers.cloudflare.com/durable-objects/reference/data-location/). The promise does not cover everything:

- **Requests** are answered by the computer of Cloudflare that is nearest to the visitor, wherever that is. It reads what was sent, asks the database and keeps nothing.
- **The number of the database,** which says nothing about anybody, can be written down elsewhere, for bills and for finding mistakes.
- **The older states of 30 days and the lines about failures:** the documentation does not say where they are.

Whoever runs a board elsewhere adds `--data-in us` or `--data-in anywhere` to `new`. It cannot change later. `look` shows where the database is, as Cloudflare says it. The documentation names no plan that cannot do this, and we could not try it without an account. If Cloudflare refuses, the board does not start, and `up` says what to do.

Cloudflare's own program gets a home of its own while it runs. So it leaves no login behind, does not touch one that you have, and does not offer to change the settings of the AI assistants on your computer.

The free plan allows 10 ms of CPU for a request and 100,000 written rows a day. Measured on our 2-core arm64 computer on 28 December 2026: median milliseconds once the program has warmed up, Worker and Durable Object apart. A review has at most 20 findings, and the largest change was measured with 20 long ones in each.

| Request | 120-line change: Worker / object | Largest change, 256 KiB: Worker / object | Rows written |
| --- | --- | --- | --- |
| Empty claim | 0.6 / 1.1 | 0.6 / 1.2 | 0 |
| Register a project | 2.2 / 0.2 | 2.3 / 0.2 | 6 |
| Claim a new task | 2.2 / 0.9 | 2.5 / 1.0 | 9 |
| Upload a change | 1.7 / 0.5 | 9.5 / 1.3 | 8 |
| Claim a review | 1.1 / 3.0 | 1.7 / 4.3 | 5 |
| Review | 1.3 / 0.4 | 1.7 / 0.5 | 7 |
| Last review | 1.5 / 0.7 | 1.8 / 1.3 | 11, with the decision |
| Decision and certificate, usually in the same request | 3.4 / 0.8 | 6.3 / 2.1 | |
| Release | 4.3 / 0.6 | 6.3 / 1.3 | 4 |

The largest policy file, 16 KiB with 20 commands and 40 points for the reviewers, writes the same rows, and two more when it is read for the first time. It adds 1 to 3 ms to registering, uploading, deciding and releasing. Together with the largest change, the upload takes about 13 ms and may be cut off on the free plan. This is a known limit: both together are rare.

A plan for large work with 12 parts (26 KiB) takes about 8 ms to upload and 9 ms for the last review with the signed report, Worker and object together, measured while other programs were busy. The largest one, 63 KiB with 23 long parts, takes 16 and 15 ms in Node, with the work of the volunteer's own computer in it, so it can come close to the limit of the free plan. For the last part of a goal, a list of 600 files adds about 1 ms to the claim and 6 ms to the decision.

Checking a pull request costs the same for each review. Only the first claim differs, because it reads the pull request from GitHub. Other programs were busy during these measurements:

| Request | Worker / object | Rows written |
| --- | --- | --- |
| First claim, small: 4 KiB | 5.5 / 3.0 | 15 |
| First claim, medium: 22 KiB of changes in 50 KiB of files | 11.5 / 3.4 | 15 |
| First claim, ordinary: 73 KiB of changes in 155 KiB of files | 15.3 / 3.5 | 15 |
| First claim, largest change: 245 KiB | 18.5 / 4.1 | 15 |
| First claim, small edits in 1 MiB of files | 34 / 3.3 | 15 |
| Next seat | 0.9–1.4 / 2.8–3.4 | 5 |
| Next seat, when GitHub is read again | 2.2–3.0 / 3.3–4.7 | 5 |
| Review | 1.6–2.3 / 0.5–0.7 | 7 |
| Last review, decision and report | 8.4–9.6 / 1.6–3.1 | 15 |
| Read a report | 0.3–0.8 / 0.2–0.8 | 0 |

Node adds work to every file that Cloudflare's runtime does not have. So the expensive part of the first claim, reading the pull request and turning it into a task, was measured in that runtime as well, on the same computer: 3 ms for the small one, 5 ms medium, 9 to 11 ms ordinary, 13 to 15 ms for the largest change and 26 to 30 ms for 1 MiB of files.

This part grows evenly with the size of the files. With a fifth of the lines changed it took 4.6 ms for 31 KiB, 6.1 for 62, 7.5 for 93, 9.0 for 124 and 10.6 for 155, while other programs were busy. The rest of the claim adds about 2 ms. The time is spread over many steps: comparing the versions takes about 15 percent, receiving GitHub's answers 10, our fixed checks 9, Git's file ids 8 and the policy 6. So no single change makes an ordinary pull request fit, and the size is limited instead:

| Files together | First claim, estimated |
| --- | --- |
| 64 KiB, the limit in `wrangler.jsonc` | 8 ms |
| 100 KiB | 10 ms |
| 155 KiB, the ordinary one | 12.5 ms |

**The 64 KiB are provisional.** They rest on measurements on our own computer. Cloudflare's documentation says that a Worker which goes over its limit now and then has some room, and only one that does it all the time is ended, but it names no number. So the limit has to be measured on Cloudflare itself before the public start.

**The description costs as well,** because we work out what GitHub shows of it. Reading a small pull request in Cloudflare's runtime, while other programs were busy:

| Description | Time |
| --- | --- |
| Ordinary, 1.8 KB | 3.8 ms |
| The longest we accept, 20,000 characters, with lists and links | 6.6 ms |
| The same length, all code | 7.0 ms |
| The same length, 5000 list items of one letter | 11.7 ms |

A claim more than ten minutes after the last look and the decision read it again and cost the same again. Issues are read the same way.

The work could move into a Durable Object. We did not do that, because it would rest on a limit that is not confirmed: Cloudflare's documentation names 30 seconds for each request to an object, and also says that objects have the same limits as every Worker.

**With many projects** a request costs about the same, because it looks at a random part of what waits. The free plan allows 5 million read rows a day. Measured in Cloudflare's runtime with 50 changes in progress and 1000 finished checks in one project; milliseconds are for the Worker and the object together, and vary by a few from run to run. The rows are from 29 December 2026. The milliseconds are from the day before, when the computer was quiet and chances were not equal yet; side by side on a busy computer both versions took about as long:

| Request | 20 projects, 200 open tasks: rows read / ms | 200 projects, 2000 open tasks: rows read / ms | Rows written |
| --- | --- | --- | --- |
| Claim any review | 736 / 14 | 840 / 10 | 33 |
| Claim any new change | 794 / 15 | 951 / 14 | 11 |
| Claim in the busiest project | 1412 / 10 | 1272 / 8 | 57 |
| Claim that finds nothing | 596 / 7 | 1226 / 5 | 28 |
| Results of the project with 1000, first or tenth page | 593 / 4 | 608 / 2 | 0 |
| The same page, compared with GitHub | 1677 / 20 | 1709 / 10 | 9 |
| List of all projects, made anew | 1630 / 8 | 15,850 / 46 | 0 |
| List of all projects, used again | 0 / 2 | 0 / 0 | 0 |

- **A claim for a review draws for up to ten changes,** also when it gets nothing itself. That writes about six rows for each of them, and for one change it happens every twelve hours while nobody comes. So 1000 changes that wait all day cost about 12,000 rows, an eighth of what the free plan allows. A change that nobody can have is looked at after an hour and then less and less often, and at once when somebody new asks.
- **The question whether a job goes on** reads 3 rows and mostly writes none. A job asks it about ten times: every five minutes, and before each step. So 1000 volunteers with one job a day cost 10,000 requests, 30,000 rows read and about 4000 written: 10, 0.6 and 4 percent of the free plan. Around the clock, 340 computers that work at the same time would use up its 100,000 requests a day.
- **Only the list of all projects grows with the total.** It stays complete, because clients find their own projects in it without telling us which. The larger it is, the longer the same text is used again: at 200 projects for about a quarter of an hour. This keeps it below 1.5 million rows a day. Making it anew at that size takes 46 ms, Worker and object together. We have not measured how much of that is the Worker, which has the limit of 10 ms, so it may be cut off on the free plan.
- **The most a claim read** was 2539 rows, with 26 written: 200 projects without anything to review, each with 20 pull requests by authors who had used up their two checks. It notes projects that have nothing, so the next claims skip them until something changes or the list of the project is read again.

**What fits the free plan**

- Ordinary changes, in every request.
- The largest change of a volunteer, but only just: the upload is close to the limit. Under the largest policy it is over it.
- Checks of pull requests up to 64 KiB of files, counting the larger version of each changed file, with an ordinary description. That is eight files of 8 KiB, for example.

**What does not fit**

- **Checks of larger pull requests.** Everything about them is computed in one request. Above 64 KiB of files they are refused with their size, also when only one line of a large file changes. If the limit ends a smaller one, it is put aside for an hour with the reason "reading it did not finish, probably because it is too large", and other work goes on. Both reasons say that the author can split it into smaller pull requests. A paid plan or a server of your own can check them.
- **Texts that are made to be slow.** Descriptions of thousands of tiny list items or deeply nested lists take 12 ms or more; the slowest that we could make took 24 in Node. Honest ones of the longest length take 7. If one ends the request, that pull request or issue is put aside for an hour with the reason, and other work goes on.
- **The first request after a quiet time.** It takes 10 to 50 ms, and 60 to 100 ms if it reads a pull request. A request that was cut off can be sent again.
- **A project with many policy files.** The first reading of five more files adds about 4 ms. After that they are remembered until a file changes.
- **Policy files that are made to be slow.** The slowest file of 16 KiB that we could make takes 0.14 seconds, and one of them in every place where we look for rules 0.6 seconds. Honest files of that size take a few milliseconds. Such a file stops the claim that meets it, and then nobody reads the same text for an hour: other projects go on, a corrected file is read at once, and work that is under way waits instead of being cancelled. For this, texts of more than 2 KiB together are noted before they are read, which writes two rows. Shorter ones are read without a note and took about 19 ms at most. That is more than the 10 ms of the free plan, so a short file made for this purpose could still end a request. On your own server a text is put aside in the same way when it took more than a second, which none of ours did.

Cloudflare's own computers have not been measured.

## Tests

```sh
npm test -w packages/board                 # rules, against the made-up GitHub
npm run test:workerd -w packages/board     # the real Worker in Cloudflare's runtime, on this computer
npm run measure -w packages/board          # CPU, largest change; add "-- ordinary", or "-- 128 20" for KiB and findings. "policy" before either takes the largest policy
npm run measure:policy -w packages/board   # CPU, policy files that are made to be slow
npm run measure:pull -w packages/board     # CPU, checks of pull requests
npm run measure:workerd -w packages/board  # written rows, and CPU for reading pull requests, Linux only; "-- pulls" for the second alone
npm run measure:scale -w packages/board    # rows and CPU with many projects, Linux only
npm run measure:accounts -w packages/board # one person with many accounts, and how long honest changes wait; a minute for each week that is played
```
