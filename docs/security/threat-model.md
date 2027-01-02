# Threat model

For the whole system. The first part is for everybody. The rest is for people who build or check the program.

## Can helping here harm my computer?

*This describes how it has to be on the day when an AI works for you in the background. That part is built and switched off. What is true today stands at the end of this part.*

**The worry.** "Somebody writes an issue that makes my AI send them everything from my Downloads folder."

The worry is right. Anybody can write an issue, and no AI resists every trick. **So we do not count on the AI. We assume that every trick works on it, and that the project itself may have been hacked. Then we make sure that there is nothing to take.**

Think of a helper in an empty room. Papers of the project come in through one slot. An answer on a printed form goes out through another. A clever letter can talk the helper into anything. But there is no key, no phone and nothing of yours in that room.

| What people fear | Through the AI? | Why |
| --- | --- | --- |
| Somebody gets my photos, documents, downloads or passwords | **No** | The AI cannot open a file of your computer. It can only ask our program for files of the public project, and our program has no others to give |
| Somebody deletes or locks my files | **No** | The AI cannot change a file or start a program. What it writes goes onto the form |
| I catch a virus | **No**, as long as your AI only reads and writes code | Then nothing of the project is ever started. Running a project's *tests* is different: that starts code of strangers. It stays off until you choose it, and it runs in a closed box without internet and without your files |
| Somebody takes over my GitHub account | **No** | The AI never gets your login. Another part of our program uses it for one thing: the pull request with the finished change |
| My AI plan is used up | **Only as much as you allowed** | You choose how many jobs a week, and your own computer counts |
| Strangers learn who I am | **A little** | Your GitHub name is public next to what you do. The AI knows the email address of its own account, because its maker tells it. Our program refuses answers that contain it. A trick could still hide it in other words |

**Three dangers remain, and none of them is the AI:**

1. **Somebody writes to you.** This is the easiest trick of all. The pull request carries your name, so GitHub mails you every comment on it. One could say "please run this command to confirm your contribution". **We never write to you to make you run a command, install something, sign in somewhere or send a code. You never have to do any of that, whoever asks.** You do not have to answer comments at all.
2. **Our own program is attacked.** Like every program that you install, it can do on your computer whatever you can do. A false version of it would get past all of the above. That is the worst case, and so we guard it most: an update takes only a signed version, after seven days, and you can compare each one with the public source. Each one also carries a signature with a key that is not kept at GitHub. Today one person holds everything that is needed to publish one.
3. **A mistake that nobody knows yet,** in our program, in the program of your AI, or in the closed box. Every lock can have one. That is why there are several behind each other, and one switch that stops the work for everybody.

**What can go wrong without harm to your computer:** a bad change goes out under your name. Its first line says that AI did every step and that nobody read it. And a project could ask your AI for something forbidden, which its maker might hold against your account. After the first refusal your computer takes no more work from that project.

**What you can do:** leave tests off. Choose projects that you know. Begin with one job a week. Use your own computer and not your employer's. When something feels wrong, press "stop everything". That never does harm.

**What is true today.** Nothing runs without you: every job asks before it starts, and you see its result before it is sent. With Claude Code, the AI has no tool that reaches a file. It gets three functions of ours: take the job, read the public project, hand in. This was attacked with the real Claude Code and a made-up AI, and nothing came out. Nobody has tried any of this on a real Mac or Windows computer yet.

---

**What was checked.** Every part was read and attacked with tests. GitHub, npm and the AI were made up in them. The sandbox was also attacked in real containers on Linux, with hostile commands and images. What the real Claude Code sends to its maker was recorded without a network. The local page was attacked by a second user on the same computer. These tests are public, below `test/adversarial/`. Nothing was tried on macOS, on Windows or against the real GitHub.

If you find a way around something on this page, please [report it privately](../../SECURITY.md).

## The short version

1. The main protection is that **four different account owners** take part: one implements, two review, one reruns the tests. (Three, if the maintainer allows a reviewer to run the tests, or lets no volunteer run them.)
2. That is worth exactly as much as those people being different and honest, and **we cannot see whether they are.** Anybody can join, and a GitHub account costs nothing. Against one person with many accounts stands [one rule](#one-person-with-many-accounts): at most one person of a change is new, and never the one who looks for safety. It makes the attack dearer and does not end it.
3. The board says who is who. If it is taken over, it can invent four people. The check of a pull request notices that, because it asks GitHub and not the board whose keys signed. Whoever does not run the check does not notice. The board still cannot write to GitHub.
4. Nothing here proves that code is good. It proves who said what about which exact change, and that the change is still the same.
5. **Nobody on our side reads a change** once work runs in the background. The maintainer may be the first, and the pull request says so. That is a risk that we accepted, see [below](#nobody-on-our-side-reads-a-change).
6. Every project is treated as if its maintainer had been hacked, see [below](#every-project-may-have-been-hacked).

## Parts and trust boundaries

```text
   UNTRUSTED                     DONOR'S COMPUTER                          OPERATOR
 ┌─────────────┐   ┌──────────────────────────────────────────┐    ┌───────────────────┐
 │ Repository  │ 1 │ Companion ── device key, limits          │ 4  │ Board       │
 │ Issue text  ├──►│   │                                      │◄──►│  who holds a task │
 │ Packages    │   │   ├─2─► Agent program ───► its provider  │    │  gate, signatures │
 └─────────────┘   │   │     own login, no shell tool         │    │  no write access  │
                   │   │                                      │    └─────────┬─────────┘
                   │   └─3─► Sandbox: runs project code       │              │ reads only
                   │         no network, no login, no files   │              ▼
                   │         packages: only through our proxy │          GitHub API
                   └───────────────┬──────────────────────────┘
                                 5 │ our program, or a click
                                   ▼
                    Donor's fork ──► Pull request ──6──► Maintainer decides
```

| Boundary | Rule |
| --- | --- |
| 1. Public content enters | It is data. It never becomes a command, a path, an address to open or a setting |
| 2. Agent | Has its own login and connection. With Claude Code it gets no tools and no files, only three functions of ours that know the public project, which is kept in memory. Never runs project code |
| 3. Sandbox | Runs project code. Has no login, network or personal files. Before that, packages come in through a proxy that knows only public registries |
| 4. Board | Accepts only signed requests. Recomputes everything it can. Believes no green tick from a client |
| 5. Submission | The donor's own GitHub login, one branch in their own fork. Today the person opens the pull request. In the background a separate part of our program does it |
| 6. Maintainer | Gives nothing to our software: no app, no token, no membership |

## What we protect

In this order: the maintainer's time and consent; the maintainer's code; the donor's computer, logins, files and plan allowance; the honesty of the evidence; the service itself.

## Who might attack

Issue authors and other strangers on GitHub; donors, alone or together; a maintainer; someone with a stolen device; whoever controls the board, our releases or a dependency. An attacker's best prize is code in a popular project, or files and logins from donors' computers.

## Threats

"Remains" is what is left when the control works.

### Content from strangers

| Threat | Control | Enforced in | Remains |
| --- | --- | --- | --- |
| **Malicious issue** | Work needs a policy file on the default branch and a label set by a person; the approved text is fixed by a digest and checked again before release. Agents get what GitHub displays, read from its own HTML; what can hide words is left out or refused | `eligibility.ts`, `gate.ts`, `shown.ts` (tested) | Approvers are compared by name, so whoever changes their GitHub name has to change the file as well. A maintainer who approves without reading |
| **README, AGENTS.md, agent settings** | Known agent files are removed from the agent's folder at every depth; candidates may not change them | companion; `constants.ts` | New file names appear all the time. A README stays and can still persuade |
| **Prompt injection** | Assume that it works. The agent has no shell tool, answers in a fixed format, and its words never decide anything; the gate is ordinary code | companion; `gate.ts` | An injected agent can write bad code or a kind review, and with work in the background nobody on our side reads it. Injection in the repository reaches *every* agent on the task, so reviews are not fully independent of each other. Reviewers should use different models |
| **Package metadata** | Used only to find projects; private entries are skipped; names are looked up only after a yes | companion | The registry learns the names that were looked up |
| **Malicious dependency** | Installed inside a container that reaches only public registries, with lockfile hashes and without install scripts. Tests then run without network | sandbox | The dependency runs during the tests and can falsify their result on every tester's computer in the same way |
| **Build script, repository hook** | Hooks and filters never run: commits are assembled without a checkout. Build steps run only in the sandbox | `fork.ts`; sandbox | A container is not a virtual machine. A kernel flaw lets code escape. Therefore tests run unattended only behind gVisor or a virtual machine |
| **MCP server and plugins** | Ours can show a question, but only the person can answer it: in the host's own dialog or on a local page. An answer in the arguments is ignored, and the address of the page never reaches the model. A plugin adds one fixed sentence. The donated agent starts without any other server. A maintainer can have a finished change of their own AI shown in the chat; it goes there marked as text of strangers, only after their own yes | companion, plugins | Text from projects, or in a change that the person asked to see in the chat, can still persuade the person's assistant. **A model with a shell**, see below |
| **Poisoned tests** | The baseline, the tests alone and the full change are run separately; no fewer passing, no more skipped tests; for a bug fix one test must fail before and pass after | `gate.ts` | Some ways to weaken a test are not recognised. What is only suspected is a note for people and refuses nothing. A test that checks nothing useful still passes, and one that only fails to compile counts as proof. Only a reader notices |
| **Dependency confusion** | A candidate cannot change manifests or lockfiles; only the public registry is allowed | `constants.ts`; sandbox | Code can still import a package that the project already has |
| **Documentation that runs** | Pages are checked for code that Docusaurus, VitePress, Sphinx, mkdocs and similar tools run while they build the site | `site-docs.ts` | Rare ways to put a script or a file on the website. Tools that the check does not know |
| **Exfiltration** | Code that runs has no network. `prepare` reaches only registries. The agent gets few tools and a cleaned environment; known secret formats are refused. Today the person also sees what will be uploaded. With Claude Code the agent has no tool that reaches a file of the person | sandbox, companion; `static-checks.ts` | Claude Code tells its AI the email address of the person. We refuse answers that contain it, also in other spellings. In other words, it could still get out. A program that needs a folder with the project is locked to that folder only by its own rules |

### What a maintainer describes

A policy can carry instructions, a checklist, an image, commands and forms for titles. All of it is written by somebody the volunteer may not know, and commands really run.

| Threat | Control | Enforced in | Remains |
| --- | --- | --- | --- |
| **Hostile commands or image** | They run where the project's test code runs anyway: in a container, on a copy, without network, login or personal files. The image comes from one of seven public registries and is fixed by its digest. The volunteer sees the commands before the yes, but not in the background. `timeout_minutes` limits all of them together | `policy.ts`, sandbox (both tested) | The same as for hostile test code: a kernel flaw, and wasted computer time. An image may still take some gigabytes on the disk, within fixed limits |
| **`prepare` reaches the network** | Only public package registries, through a small proxy with a fixed list of hosts. Neither this computer nor the home network can be reached | sandbox (tested) | Anybody can upload to a registry, so "only registries" protects neither against bad packages nor against code that sends something out. Nothing personal is in that container, but a hostile project can publish from the volunteer's network address |
| **One command changes what the next one runs** | Each command starts from a fresh copy in its own container | sandbox (tested) | What `prepare` leaves is the start for all commands. The project's own files are put back, but not the home folder |
| **Instructions that steer an agent** | They count as data from a stranger. They cannot widen what an agent may do, because its tools are fixed outside the text. They cannot remove a statement from the checklist. The gate never reads what an agent says about itself | companion (tested); `gate.ts` | They can ask for bad or pointless work, and for a kind review. A person who starts a job must be able to read them before the yes. In the background nobody does |
| **Texts under the volunteer's name** | Hidden characters are refused. Titles cannot call people, link or name other issues | `policy.ts` (tested) | – |
| **Contributor changes what a check runs** | Changes to manifests, workflows, settings of tests and linters, and files that a command names are refused | `constants.ts`, `command-files.ts` (tested) | A script behind `npm run lint` or `make`, and files that a protected script loads, cannot be seen from the policy. The maintainer has to list them under `protected_paths` |
| **The project runs its own tests** (`require_independent_test_run: false`) | Two reviews and all automatic checks as before. The pull request says that nobody ran a test | `gate.ts`, `release.ts` (tested) | Setup puts the scripts that the workflows run off limits, and `policy check` names those that are open. Both know the usual shapes only. Some rare workflows that give strangers the rights of the project are not named. Nobody has seen that a new test fails without the fix. Three accounts together are enough instead of four |
| **Code ends the test program early** | An exit code is all that a command of its own gives us. Two people read the change, and are told what to look for | `prompt-words.ts` | It cannot be prevented. Only a reader notices |
| **Volunteer hides something behind the checklist or the commands** | Every command and every statement needs an answer, in order. A "no" is an objection. Setting a statement aside needs a reason, which the maintainer sees. If two runs disagree, a third person runs the commands | `gate.ts` (tested) | That a command really ran is a signed claim, nothing more |

### The guided setup

A maintainer lets their own assistant read the project and suggest the settings. The project can contain text by strangers, and the result decides what all later checks are worth.

| Threat | Control | Enforced in | Remains |
| --- | --- | --- | --- |
| **The project gives orders to the assistant** | It starts only after a yes, reads a copy without secrets, links and settings of agent programs, and can only read and search. Its answer has a fixed form and is checked by ordinary code | `maintainer/copy.ts`, `draft/check.ts` (tested) | It can still suggest something bad. Its provider sees the project, also when that is private; the question before the start says so |
| **A suggestion is weaker than the maintainer thinks** | Settings that let more through become a question. Who approves and who reviews is always asked for | `draft/check.ts`, `draft/literal.ts` (tested) | A quote is ticked beforehand only when it stands in a page where projects write their rules and says the same. A bad rule there is still a bad rule |
| **A test that cannot fail** | Commands that succeed whatever happens, such as `npm test \|\| true`, are refused. "Try my tests" runs the rest once in the real container | `draft/outcome.ts` (tested), `maintainer/try.ts` | A command that only lists tests or skips them. Trying shows that a command runs, not that it notices a mistake |
| **A false image** | Seven registries, no redirects, digest computed again | `draft/image.ts` (tested) | The digest fixes an image, but says nothing about who made it |
| **The setup writes somewhere else** | The policy, and a form for issues after a question of its own. No links, a comparison before saving | `maintainer/save.ts` (tested) | – |

### Pull requests that already exist

Volunteers can check work they did not write, when the maintainer puts a label on it.

| Threat | Control | Enforced in | Remains |
| --- | --- | --- | --- |
| **The change attacks the people who check it** | The same sandbox and the same rules for text as for other work | sandbox, companion | As for a malicious issue. The author is a stranger who chose the code *and* the text |
| **A stranger makes volunteers work** | Only the policy or a label by the maintainer asks for a check. Without a label: no drafts, one check at a time and two a week for each author, and a weekly number for the project | `eligibility.ts`, board (both tested) | Several accounts of one person can use up that weekly number. Pull requests with a label go first and do not count |
| **"No objection" is read as "safe"** | The report names one commit, says what was looked at and lists changed workflows and other protected files | `check.ts` | A workflow file deserves the maintainer's own eyes in every case |
| **One person objects to everything** | An objection warns and never blocks; the maintainer decides | `check.ts`, Action | A false warning costs an honest contributor trust. Count objections that others contradict |
| **The change is altered after the check** | The report is bound to the commit. After another push there is none | `gate.ts`, `check.ts` | – |

### Large work in parts

A maintainer can split an issue into parts and set their order. Later, volunteers may suggest how to split it.

| Threat | Control | Enforced in | Remains |
| --- | --- | --- | --- |
| **A stranger blocks or orders the work** | GitHub lets only people with the triage role add blockers and parts | GitHub | The author of a linked issue can close it early, and so hand out what depends on it. Opening it again no longer ends work that has begun. Not known: blockers from other people's repositories |
| **A harmful plan that looks harmless in pieces** (*partly built*) | Two others check the plan, and only the maintainer turns it into issues. Every part has the full checks. The last part needs a security review of everything that the parts changed, and the pull request of every other part says that this has not happened yet | `plan.ts`, `gate.ts`, `goals.ts` (tested) | By then everything else is merged, so that review can warn and not prevent. If the last part never comes, nobody looks at the whole. Volunteers are not asked for plans before that is solved |
| **Text of a stranger under the maintainer's name** | Only plain sentences and code are allowed, so nothing can call people, link, refer or hide words. The maintainer reads every part in full before the yes, and the program compares it with GitHub afterwards | `plan.ts`, `post-plan.ts` (tested) | Honest-looking words, above all the list "Already decided", which reads like the maintainer's own |
| **Theft or misuse of the maintainer's login** | With `gh`: we never see the login, and a gate before it lets only the issues of this one plan through, after the yes. With a token: only the kind that can be limited to one project. It is typed in for one use, kept in memory, sent only to `api.github.com` and dropped at the end. On the local page only where the system says who is calling, so today on Linux | `gh-gate.ts`, `personal-token.ts`, `issue-tracker.ts` (tested) | The gate is our own program: a false version of it could do whatever the login of `gh` may. We cannot see what a token may do, so the person has to choose its rights. A model with a shell can read one that stands in the environment |
| **Our software approves work** | It never sets that label. The person does it on GitHub | `post-plan.ts` (tested) | The setup on GitHub is compared twice. Who changes it afterwards decides that themselves |
| **The author of a plan checks the parts** | Whoever wrote or read the plan gets no seat for any of its parts, and whoever built a part no seat for the security of the whole | `assignment.ts` (tested) | Who leaves is remembered for this until the last part is merged, a year at most |

### People in the network

| Threat | Control | Enforced in | Remains |
| --- | --- | --- | --- |
| **Malicious contributor** | Two reviews, a separate test run, path and size limits. A serious objection sends the change back. Projects that require a person (DCO, CLA, some AI policies) get one | `gate.ts`, `static-checks.ts` | A subtle flaw that honest reviewers miss |
| **Malicious reviewer** | Approval alone is not enough. Attacks on the text are neutralised | `gate.ts`, `release.ts` | They can also block, see below |
| **Forged attestation** | Signature by an enrolled key over candidate, task, policy, baseline and role. The board decides the role | `attestation.ts`, `gate.ts` (tested) | A signature shows which device said it, never that it is true |
| **Stolen enrolment or device key** | The key stays on the device; it can be revoked; it gives no access to GitHub or a provider | board, companion | Until it is revoked, the attacker speaks for that person |
| **Replay** | A request is bound to host, method, path and body and valid for two minutes, with a one-time number. A release is valid for ten minutes and once. A claim that notes something about a pull request counts as sent, also when it gets no job. Only the writer, or whoever holds the permission and has not given their turn back, can report the pull request | `http-signature.ts`, `release.ts`, board (tested) | – |
| **A login that changes hands** | People are told apart by account number. A name in a policy and the owner of a project mean the account that had it. Everything noted about a project is dropped when another one has its name | `named.ts`, `projects.ts` (tested) | Who put a label on is known by login only, unless the policy names them too |
| **Access to other people's tasks** | Every request is tied to a device and its lease; reviewers do not see each other's verdicts first | board | Evidence is public on purpose, but only after the release |
| **Unwanted pull requests, spam** | One pull request per approved issue, weekly limits, consent checked again at the last moment, off switches for everything, one project or one person | `gate.ts`; board | **A donor can always open other pull requests by hand.** We can only show that those are not ours |
| **False use of our name or format** | The certificate ties project, author and exact file contents to a signature | `certificate.ts`, `check.ts` | "Genuine" never means "safe" |

### The service and our software

| Threat | Control | Enforced in | Remains |
| --- | --- | --- | --- |
| **Compromise of an app or OAuth login** | We have neither. The board's GitHub token has no permissions | design | An attacker who has it can use up its request limit |
| **Denial of service** | Limits on size, rate and leases; everything expires; nothing is released when unsure | `constants.ts`; board | One object serves everyone, and the free plan has a daily limit. An attack stops the service, but it releases nothing |
| **Abuse of a donor's plan** | Limits on jobs and time are enforced on the donor's computer. A job that the provider refused goes to nobody else, and that project is off this computer | companion, `given-back.ts` | The money limit is an estimate. A maintainer can approve useless work, or work that the provider forbids: the first volunteer still meets it |
| **Compromised installer or update** | Two runtime dependencies, exact versions, no install scripts. An update by itself needs a signature that GitHub does not have, and waits seven days | repository settings; `program/lines.ts`, `update.ts` | The worst case. See [what has to be true of releases](#if-our-service-or-our-program-is-hacked) |
| **Requests to internal addresses** | Fixed hosts; redirects are not followed when reading. Downloads for the tests go through a network from which only the proxy can be reached | `graphql.ts`, `check.ts`, `fork.ts`; sandbox (tested) | – |
| **A project brings its own programs** | Programs are started by their full path and never through a shell. On Windows, where the current folder comes first, that search is switched off, and programs and shortcuts are left out of the folders for agents and people | `platform/programs.ts`, `platform/environment.ts`, `agent-files.ts` (tested on Linux) | Not tried on a real Windows computer |

## Every project may have been hacked

Whoever takes over a maintainer's account controls everything in the first column. This is what each of it reaches at a volunteer. "Nothing" means that I looked for a way and found none.

| In the attacker's hands | On the computer | In the GitHub account | In the AI plan | In the person's head |
| --- | --- | --- | --- | --- |
| **Policy file**: instructions, `about`, guidelines, checklist | Nothing. It is text for the AI | Title and sentences of the pull request, with checked letters | Long jobs, up to the person's limits | A link for "another way to use it", and sentences to confirm. Both are marked as words of the project |
| **Issues and labels** | Nothing | A bad change under the volunteer's name | Useless or forbidden jobs, one volunteer each | The title of the issue, marked as a quote. **A comment "I'm on it"** keeps volunteers away for four weeks at most, or until the maintainer puts the label on again |
| **Answers to volunteers** who ask what an issue means. An account under `trusted_reviewers` is enough | Nothing. It is text for the AI | A bad change that every reviewer was told is fine. The pull request quotes these words, with the account that said them | Nothing | – |
| **The code** | Nothing while it is only read | Its workflows, once a branch with them lies in the volunteer's copy and Actions are on there | Long files | – |
| **Commands and image for tests** | Runs code in the closed box. The image itself is fetched and unpacked *outside* of it, by Docker | Nothing | Nothing. Computer time, up to `timeout_minutes` | – |
| **Comments** | Nothing | Nothing | Nothing | **The easiest attack.** Our program says it to whoever connects, in `status` and when a change is sent, and each pull request and the guide for volunteers say it too |
| **Releases of the project** | Nothing. We never install one | – | – | Whoever uses the project gets them like every other user |
| **What we read from GitHub** | Nothing. Data, compared by digest | – | – | Names and titles, without invisible characters |

**Tests.** What runs in the closed box has no network, no login and no files of the person, so a flaw in the wall itself would have to be found first. While somebody is there and starts each job, an ordinary container is enough. In the background it is not, so no tests run there. Before that changes, they need gVisor or a virtual machine, and only our own images, because Docker unpacks an image before any wall stands. Waiting some days after a change of the commands would bring almost nothing, because the commands run the project's code, and that changes with every commit.

**The volunteer's copy at GitHub.** In a fork, workflows [do not run until somebody switches them on](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflows-in-forked-repositories). After that, a pushed branch brings its own workflow files, and they run in the person's account, with the secrets of that copy. There is a second way in: "Allow edits by maintainers" is ticked by default, and in a copy with workflows it [can reveal secrets and give access to other branches](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/working-with-forks/allowing-changes-to-a-pull-request-branch-created-from-a-fork). So in the background every pull request is opened with [`maintainer_can_modify: false`](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request), Actions are [switched off](https://docs.github.com/en/rest/actions/permissions#set-github-actions-permissions-for-a-repository) in a copy that our program made, and nothing is pushed into an older one where they are on. Whoever sends a change by hand reads why the tick has to go.

**Messages to the person.** The easiest attack, and no program can stop it, because GitHub sends the mail. What helps is one sentence, said early and often: *we never write to you to make you run, install, sign in or send a code.* Our program says it in setup, in the list of jobs and after sending, and each pull request ends with it.

**Links and texts of strangers.** They are shown as a quote without invisible characters or control codes, and never as a link.

**Forbidden jobs.** Nothing stops such a job before the AI sees it, and nothing can do that reliably: a list of bad words is easy to avoid. The first refusal closes the issue and ends this project on that computer. The second one, from another person, stops the project for everybody until the operator has looked. Only people who have finished a job before count for that.

**The way back.** The operator can stop one project. Then all its open jobs end, and no result is accepted any more. Each computer asks every five minutes whether its job still counts. Pull requests that are out already stay open, because they belong to the volunteers.

**What a hacked maintainer gains at all.** They can put bad code into their own project without us. From us they get something else: a clean name. A weakness that comes from an honest volunteer's account, with two reviews, looks better than their own commit. That is why the first line of a pull request may never claim more than is true.

### When the maintainer lets their own AI work

This part (`do`) is on. An attacker who has only the maintainer's GitHub account can write issues for this AI and put labels on them. They cannot get anything out of the computer, because the AI has no commands and no network, and nothing goes up without a yes at the computer to the whole change.

They can also rewrite the project, so that the AI builds on it. The maintainer's computer remembers the main branch and its last commit, and asks "Was this you?" when that history is gone or another branch is the main one. It does not notice commits that are only added, or anything from before the first use.

### The block `about`

It gives a hacked maintainer little that `instructions` does not give already, with three exceptions, and each has its lock:

- **`risk: low` is turned into words of ours,** and an AI follows us more readily than a quoted stranger. So the security reviewer never gets the value `low`. The field can make a review stricter, and never weaker.
- **`not_wanted` can silence a finding,** for example "reports about missing input checks". One sentence of ours stands after it: "This is about what to build. Report every problem all the same."
- **`examples` teach.** A file with a quiet weakness, named as the example to follow, makes every later change copy it. Only whoever writes a change gets the examples. Reviewers do not.

The threat model file that it names is off limits for volunteers. The pull request says which risk the maintainer had written down.

## If our service or our program is hacked

With many users this is the greatest prize, because one break-in would reach everybody.

**Our service.** Today it can do the following to a volunteer's computer, and each point needs a lock before work runs without a person:

| It can | What stops it today | Lock for the background |
| --- | --- | --- |
| Send work with settings, instructions, commands and an image that the project never published | Each computer works out the settings again from the project's own files and compares. It also compares the text of the issue, its labels and the commit with GitHub before the start, and gives a job back that differs. When GitHub does not answer, the person is told so and decides | The same, and nothing starts when GitHub does not answer |
| Print its own words in our program, for example "your version is not safe, run this" | It can only send codes. The sentences are part of the program | The same |
| Use up the plan | The limits on the person's computer | The same |
| Have a change sent that this computer never wrote | The person sees the change before it is sent | The program sends only what it wrote itself, and keeps the digest. After one more yes it also opens finished changes that somebody else wrote. Then GitHub has to show who wrote and who checked it, and the commit and the pull request name the writer. It reads issue, label and policy from GitHub itself, and decides with the same gate. The words of the pull request have to be signed by this computer |
| Let every computer open its change in one project at the same time, one for each issue with the label | A person opens each one | Before it opens anything, each computer reads the limits of the project and counts at GitHub: how many of our pull requests are open there, and how many came in the last seven days. At a limit it opens nothing and tries again a day later. Two computers in the same second may both pass |
| Say that others approved | The preview shows who did | Every statement is signed by the other person's device. The check of the pull request asks GitHub whose keys these are. It also reads the rules of the project and the files there. |

It cannot open files, start programs, sign for somebody else's device or write to GitHub.

**A release of our program** can do everything that the person can do. No lock on that computer helps. What has to be true of our releases:

1. **An update installs itself only if it is signed.** The program takes only a version that was signed with a key that GitHub does not have, and makes it on this computer from the public source. It never starts "the newest version" of anything, and plugins name an exact version.
2. **No stored key can publish.** A person publishes each version by hand and confirms it at npm with a second factor, which is not on the computer with our signing key. Once the package exists, npm is told to [refuse tokens](https://docs.npmjs.com/requiring-2fa-for-package-publishing-and-settings-modification), and no workflow may publish there. So a stolen GitHub account gives no way to npm. The price: npm shows no proof of origin for our package. Point 4 takes its place.
3. **A stolen GitHub account is not enough.** Each version needs a signature with a key that GitHub does not have. A second key on paper is for the day when the first one is lost or stolen. Both belong to one person, so this keeps out an attacker and not yet that person. Later, reviews from outside do.
4. **Everybody can check** that a package was built from the public source. Our own updates do it before they install.
5. **A new version waits seven days,** counted by each computer from the moment when it saw it, so that others notice a bad one first. An urgent repair waits as well.
6. **A hole is closed by ending the old version.** One signed line does that, and within about an hour no volunteer work starts with it any more. Warnings go on. Our service can neither sign such a line nor a version.
7. As few foreign packages as possible, with exact versions and without install scripts. Today there are two.

Built today: 1, 3, 5, 6 and 7. The two keys exist, and version 0.1.0 is signed and published on npm. One person still holds both signing keys. 2 is the rule from that first version on. One person publishes with their own login, so it keeps out an attacker and not that person. For 4 there is a command with which everybody can compare a package with the source.

**What a signature does not cover:** the first installation, and an update that the person or their assistant program installs by hand. Both come from GitHub or npm as they are. Whoever holds our GitHub account can also keep the list of versions back, as long as our board does not give it out as well. The program says so after three days without an answer, and starts no volunteer work after thirty.

## Nobody on our side reads a change

**This is a risk that we accepted, and not one that we solved.** A check by the volunteer, who may never have seen the project, would often be a click without a look. The maintainer should know that instead: the first line of the pull request says that AI did every step and that nobody read it. That is a fair trade as long as the maintainer really is told. This section says what it costs.

**What is lost.** A person is the only one here who is not fooled by a text for an AI. One persuasive text in the project reaches the author and both reviewers in the same way, and all three may run the same model.

**What takes its place, and what each part is worth:**

| Instead of a person | Catches | Does not catch |
| --- | --- | --- |
| Ordinary code that refuses: sensitive files, hidden text, known secrets, removed tests | Everything that follows from a rule. No text can persuade it | A weakness in ordinary code |
| Two reviewers of different owners, different models where possible | Mistakes, and tricks that work on one model only | A trick that works on both. "Where possible" may often mean never, so the pull request should say when both used the same kind of model |
| Somebody whom the maintainer trusts has the last look | What two strangers missed or let through together | Anything, in a project that names nobody |
| Ordinary code that says what a change newly does: runs text as code, starts a program, opens a connection, reads what can be secret, uses files outside the project, adds a package. Both reviewers and the maintainer read it, next to the place | A reviewer who overlooked it, and a text that says it is harmless | Languages other than JavaScript, TypeScript and Python. Whoever wants to hide it from this check can, and an empty note proves nothing |
| Small changes | Hiding something in a mass of lines | One wrong line |
| The first line of the pull request | – | A maintainer who merges because it looks good |

**What remains.** A trick that fools both assistants reaches the maintainer. Whoever wants to build in a weakness can practise at home for free, because our prompts are public. Expect that one will get through some day.

**Three more things would help and ask no person. None of them is built yet:**

1. **One of the two reviewers gets the change without comments and long texts.** A trick for an AI needs words, and most of them stand there.
2. **New accounts begin with small changes.** A weakness in 20 lines is easier to see than in 400.
3. **A third reviewer** when a change newly does something from the table above.

## Holes that are not public yet

Everything that volunteers do is public, and nobody knows who they are. So a hole that people can use today must never become work for them, and no text of ours may show where it is. This holds for every project, and most of all with `cra` switched on, because that invites maintainers to work on security.

| Where it could get out | What stands against it |
| --- | --- |
| A maintainer writes an issue about it | An issue with a word such as "vulnerability", a CVE number or a label `security` is refused. Other words are not noticed, so the guide says it too. The issue itself is public in any case |
| A reviewer finds one next to the change, and approves | An approval is public. A finding about a file that the change does not touch is taken out and goes to the maintainer. When that happens, the summary is a sentence of ours |
| A reviewer finds one and objects | Only accounts that have rights in the project today read it, for every kind of work. The author, and everybody else where the result is public, learn only that there is an objection. **Who knows of the hole as well:** the volunteer who found it, the provider of their AI, and whoever runs the board |
| A threat model, or the block `about` | Both are public files. The guide says that no open hole may stand there. When the maintainer's own AI finds one while drafting, it belongs on the screen and not in the file |
| The address for reports is changed | `SECURITY.md` and files like it are closed to volunteers |

**No text of ours says that a project complies.** We print answers and count them, and next to each number stands that it is no such statement. We report nothing to an authority, remind nobody of a deadline, and never say whether a report is due. Somebody who relies on us there would miss the only thing that counts.

## Reviewers who approve everything

**Nobody gets a secret test, and no finished change is reviewed a second time.** We do not set traps for people who help for free. So somebody who approves everything, with or without an AI, is not noticed by itself. It takes another reviewer who objects to the same change, and even then it needs about 140 reviews until that is more than bad luck. The signed activity shows an AI that was lazy or was tricked, and not a person who lies.

What has to carry this are the rules that need several people for each change, and one more: somebody whom the maintainer names can have the last look. **A rule that is not built yet would close part of the gap:** a third reviewer when ordinary code sees that a change newly does something, for example starts a program.

## Who can do what

| Attacker | Can | Cannot |
| --- | --- | --- |
| **One malicious donor** | Propose bad code. Write into their own review that a person did it. The pull request repeats that only as their own word, and in its first line only for reviewers whom the maintainer named. Waste others' time and plan allowance. After two versions that came back, they wait a day before the next one. As a reviewer, send a change back. Open pull requests by hand | Qualify a change alone, or push one through by votes while somebody known objects to it |
| **Two colluding donors** (implementer and one reviewer) | Remove one of three independent looks. With `allow_reviewer_test_overlap`, two of three: then **one honest reviewer** is all that is left | Qualify a change without at least one honest person approving it. At most one of them gets a seat by choosing, but **they can still try until they meet**, see "Friends who want to meet" below |
| **Three colluding donors, or one person with three accounts,** of which at most one is new. An honest test run does not stop them | Qualify anything that passes the automatic checks, with perfect evidence | Hide it: the accounts are public. They also cannot merge. With new accounts alone they get nothing through, as long as the known reviewers look properly |
| **Malicious maintainer** | Approve pointless or harmful work; write text, commands and images that attack donors' agents and sandboxes; keep donors' computers busy; publish packages from a donor's network address; use donors as free labour; set licence terms. After two days they can also do the one review that waits for somebody known, unless they wrote the change and once somebody who is not of the project did the other one; and **after the days in `own_checks_after_days`** (7, if the policy says nothing else) they can finish all checks themselves, also for their own change. The pull request says so, and does not count them as independent | Start a job in a project that the donor did not agree to, lower the platform's minimum checks, or reach a donor's login. See [every project may have been hacked](#every-project-may-have-been-hacked) |
| **Attacker with a stolen device key** | Vote, take tasks and request releases as that person until it is revoked. If they were already a donor, this gives them a second voice | Push to GitHub, use the agent's plan, or change statements that were already signed |
| **Compromised board** | Invent people and devices, choose all reviewers, sign certificates for people whom it made up (our check asks GitHub about them and says no, and whoever does not run it sees only a code), withhold work and objections, send donors to hostile projects, see who does what and from which IP address | Forge a statement by a device it does not control, or write anything to GitHub. Today a real donor must still read the change and click. In the background only the locks [above](#if-our-service-or-our-program-is-hacked) stand there |
| **Compromised release of our software** | Everything the donor's user account can: read SSH keys, browser data and agent logins, push to their repositories, sign as them. In the Action: say "genuine" to everything | Nothing on that computer stops it. Only pinned versions, review and provenance *before* installing help |

**A malicious reviewer who blocks.** A serious objection sends a change back, however many approve it. That is deliberate: a false alarm costs work, while an ignored alarm costs trust. A serious flaw that was in the project before the change is no objection to it: the maintainer hears of it, and the change goes on. The reviewer has to say so, and the place has to fit.

**One account cannot end the work.** Whoever is there writes the next version. The next reviewers first say what they find themselves, and only then read what others objected to. Each of them says whether it is solved, still there, or was never right. One "still there" is an objection again. When all of them say "never right", whoever raised it does not review that change any more. So one account costs a round, and many accounts can cost many. From the third review on, the reviewers can suggest to start over or to ask the project, and after ten versions the project is asked in any case. The policy can change both numbers.

**An objection does not count in three cases:** its author is new here and a known reviewer looked at the same and disagreed, its author was blocked, or its author has left. Each time somebody else has to do the same review again, and the pull request says what happened. A serious point that later reviewers called "never right" stands there too. Whoever runs the board must never push an objection aside without another review.

**Whoever wrote a version never judges the change:** no review, no test run and no last look, also after a new start. The exceptions are the project itself: after two days, if somebody who is not of the project did the other review, the owner or whoever put the label on can do the one review that needs somebody known, unless they wrote this version; and after the days above the project can finish the checks that are still open, also for a change that it wrote. It never gets the last look at its own change, and with `own_checks_after_days: never` neither exception opens.

**Whoever keeps being caught gets no work for a while.** Reviewers overlook something now and then, so without this one account could keep trying until a bad version gets through. A version counts when two different reviewers found something new about safety in it, chance had decided both reviews, and at least one of them is somebody whose objection counts by itself. Where nobody is drawn, as in the first weeks, this stops nobody. Two such versions within 30 days, when they are more than a third of what that account wrote, mean no new work for 30 days, and 180 days the second time; a project that later says an objection was never right takes the version back out. The person reads that a program decided it, and whoever runs the board can end it.

**Friends who want to meet.** Reviewers are drawn by lot, among all who asked for a review in the last day and could have this one. It does not matter how often they ask, when, for which projects or with how many computers. The review waits for whoever was drawn, and after twelve hours one more person is drawn. New people take part as well, at most one for every three whom we know, and always up to three. Nobody gets two seats of one change. This held against asking all day, asking for something else each time, a crowd of new accounts, and using up the other reviewers with many small changes.

**Drawing again.** Each new version of a change is another draw, and so is each new change. So friends can wait until chance brings them together, and the more of all reviewers they are, the sooner it does. Counted with 20 other reviewers, half of them known: whoever has five accounts gets both reviews in about 2 of 100 versions, and with ten accounts in about 8.

Three limits stay. With fewer than three project owners, as in the first weeks, nobody is drawn and chance protects nothing. With fewer than three people who could do a review, the first of them can count on it, and after 48 hours the others can as well, except that a second new person never gets a seat. And the board does not know who knows whom, so three friends of one person look like three strangers. **In all three cases only the rule about new people is left, and the maintainer who reads the change.** Nobody of ours knows the volunteers, and each pull request says so.

**A model with a shell.** Our promise is that only the person can say yes. We keep it against a model that uses our tools: it cannot answer through them. We cannot keep it against a model that may run any command on that computer, because every program of that user looks the same to us. Such a model can remove the marks of its terminal, or start our server itself and play the other side of the dialog. What it can win is limited: a job inside the person's own limits, in a sandbox, and at most a branch in their fork. Whoever lets an assistant run every command without asking has given it this power over all their programs. The same holds for a folder that the person trusts: its settings can answer our forms for them. The guide for volunteers says that. The privacy guide should say both in one sentence.

**Several people on one computer.** Our folders and the device key are closed to other users. Arguments of running programs are not, and the browser gets the link to the local page that way. On Linux the page therefore asks the system who is calling, and refuses everybody else before the link is used up. This held against a really different user. macOS hides the link in a private file; I have only read that. On Windows only the one-time link protects the page, so there and on macOS it does not take a token. A relay that the person runs themselves counts as the person.

**What would limit a compromised board.** The check of a pull request asks GitHub itself whose keys signed, so the board alone cannot invent reviewers there. The proof is a gist of each person. No search finds it, and everybody who has its address can read it. Two things are missing: a public record that only grows, so that nobody can change later what was said ([it comes next](../roadmap.md#trust-no-one-trust-the-method)), and an operator's key that lies apart from the server.

## One person with many accounts

Anybody can join from the first day, and nobody of ours picks people or says yes to them. The GitHub account has to be at least a year old. So we do not know the people who work on a change, and cannot see whether they really are different ones. **The rules below are built and tested, against made-up accounts on our own computer. No stranger has tried to get around them yet.**

- **Known** is whoever had pull requests merged by somebody else, more than a year ago, in established projects of two different owners. A project is established when at least ten people had pull requests merged there more than a year ago, and it has a star that old. Known is also whoever had three changes merged through us, for three different owners, since at least 30 days. Everybody else is new. In a project itself its owner, whoever put the label on and the people whom its policy names are known as well.
- **At most one person of a change is new,** and never the one who looks for safety. Everybody who wrote a version counts as one person together, who is new as soon as one of them is. There is no exception, neither after 48 hours nor in a small network. Without a known person a change waits, and ends after 14 days.
- **What this stops:** a crowd of accounts made for the purpose. They can waste time, and even that is limited.
- **What it does not stop:** somebody who has two accounts with real work behind them and a new one. Such accounts can be bought or stolen. While fewer than three project owners take part, as in the first weeks, nothing is drawn, and it works at once. Whoever prepares projects and accounts a year ahead gets past all of it.
- **What nobody has measured:** how much an honest AI reviewer overlooks. If it is one hidden weakness in five, somebody with a single account gets through as well, only by trying again: by our calculation in about half of all cases with twenty bad versions. More accounts make it faster. Somebody can also ask the same AI at home first, and hand in only what it accepts. Then what counts is whether a second reviewer finds what the first one overlooked, and nobody has measured that either. Reviewers with different AI programs, and a maintainer who reads the change, help against it.
- **What helps most:** one name in `trusted_reviewers`, for example the maintainer's own. Accounts can be bought, and this trust cannot. Then only what that person's own AI overlooks gets through. A third review (`independent_reviews: 3`) helps as well, and each change takes longer.
- **That somebody is known is the word of the board alone.** Our check of a pull request asks GitHub whose keys signed, and not what these people did before. A hacked board can call anybody known. The accounts are public, so a maintainer can look for themselves.
- **What is left then** is the maintainer who reads the change like any change from a stranger, and whoever they named for the last look.

## The verification code: what it proves

| It proves | It does not prove |
| --- | --- |
| This board approved exactly these file contents for this project and this author | That the code is good or safe |
| The files are unchanged since | That it stays so. A later push needs a new check |
| The words of the commit are ours, and the name of its author has no signs that programs obey | That the title or description of the pull request is unchanged, or that the merge result is the same if the target branch has moved |

A maintainer should check the exact commit they are about to merge, and start from an address they already know, never from the link in the pull request.

### The recipe digest and a dishonest client

The recipe digest names the published standard setup: prompts, tool permissions, answer formats, sandbox profile. **The client reports it itself.** The approved values are public. A dishonest client copies one, runs something else or nothing at all, and signs. No test on our side can see the difference.

- **It is useful for** honest mistakes, outdated versions and results that cannot be compared. It also makes a lie a clear, signed lie.
- **It is not** a proof of which prompt, model or sandbox was used. No text for maintainers may suggest that. Proof would need special hardware on every donor's computer, which we neither have nor want.

What protects against a dishonest client is that others, chosen by chance, look at the same change and run the same tests.

## Assumptions

- GitHub reports events, edits and accounts correctly, and Cloudflare runs what we deploy.
- Ed25519 and SHA-256 hold. Git's SHA-1 blob ids are good enough for text files that others have read.
- The donor's operating system, agent program and container software are not already compromised.
- Of the known people who work on a change, at least one is honest and looks properly. Nobody of ours knows them.

## What has to be true first

**Before the first day:** the [rules against one person with many accounts](#one-person-with-many-accounts) are built and were attacked, and it is written down for what an account is blocked and who decides that. That three good accounts of one person can still get a change as far as a pull request, and one account with patience as well, is a risk that we accepted.

**Before work runs in the background:** the sandbox and the program tried on real macOS and Windows computers, and a real trial. In an AI app without a real lock on its tools, it waits until there is one.

**Before volunteers may change dependencies, workflows, build files or instructions for AI programs:** rules of their own. Today all of these are refused.
