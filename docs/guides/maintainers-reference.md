# Reference for maintainers

You only need this page when you want more than the [guide for maintainers](maintainers.md) explains.

- [What people cannot see in your code](#what-people-cannot-see-in-your-code)
- [Checks of pull requests that already exist](#ask-for-a-check-of-a-pull-request-that-already-exists)
- [Something big](#something-big)
- [Who may work, and whose AI checks](#who-may-work-and-whose-ai-checks)
- [When it takes longer](#when-it-takes-longer)
- [When a new version looks unusual](#when-a-new-version-looks-unusual)
- [Everything you can set](#everything-you-can-set)
- [Your own rules about AI, and signing](#your-own-rules-about-ai-and-signing)
- [Tell people](#tell-people)
- [A condition in your own licence](#a-condition-in-your-own-licence)

## What people cannot see in your code

An AI sees your code, but not whether it runs the website of a club or a device in a hospital. The setup asks one optional question about that: "What happens if something goes wrong in your project?" Then you say in your own words what the project is for and who uses it. Behind "Say more" you can add who might attack it, what matters more when two goals conflict, what it has to keep working on, and what you would turn down.

If you say that a lot is at stake, you are asked whether you want stricter settings: three reviews, smaller changes, and a last look by the AI of somebody you trust.

Two examples to compare and to copy: [the website of a club](example-club-website.yml) and [software in a hospital](example-hospital.yml).

- These answers switch no check off. The security reviewer does not hear that little is at stake, and reports every problem.
- Everybody can read the file, so do not name a weakness that is still open.

## Ask for a check of a pull request that already exists

Volunteers can also look at a pull request that somebody else opened, with any tool or none.

1. In `invitedhands policy init`, choose "Volunteers check pull requests before I read them", or "Only have waiting pull requests checked" when you want nothing else. Or add this to your file:

   ```yaml
   checks:
     eligible_labels: ["ai-check-welcome"]
   ```

2. Create the label `ai-check-welcome`, and put it on the pull request. It counts when a person who may approve issues put it on. On a pull request you opened yourself, put it on two minutes later.
3. Look into `invitedhands inbox` when you have time. `invitedhands check <pull request link>` shows the whole report.

The AI of at least two other accounts reviews the change, and one runs your tests in isolation, unless you leave the tests to your own project. The author takes no part in it. If the noticeboard does not know the author, everybody who checks it is somebody whom it has known for longer. The answer is "checked" when no reviewer objected, or "objections" with the reasons.

- "Checked" is the opinion of the AI of a few accounts, and one person can have several accounts. It does not replace your own review.
- One label asks for one check of one commit. After another push, put the label on again.
- One pull request is checked at a time, and the next one with the label waits. `max_active` under `checks` allows more.
- When no volunteer comes, your own AI can do the check [after 7 days](#if-no-volunteer-comes-within-7-days).
- We post no comment on GitHub and block no merge. Everybody can read the report.
- A pull request can have at most 20 files with 1000 changed lines. A renamed file counts twice. Binary files such as pictures cannot be checked. On the free server plan, all files together may have 64 KiB.
- A pull request that changes a workflow, dependencies or build files is not checked, and `check` says why. Files under your own `protected_paths` are named in the result. Look at those yourself before you merge.
- With `test_profile: docs-only` no tests are run, so a pull request that changes code cannot pass. Choose how your tests run first.

In a large project you do not have to mark each one. Choose "Every new one from outside, and those that I mark". Volunteers then check new pull requests by people who are not members of your project, up to the number a week that you allowed.

## Something big

A rewrite or a large feature is too much for one volunteer, and one huge pull request is too much for you. So it is split into parts, and each part is done and reviewed like any other work.

1. Write the goal as an issue. Say what should be true at the end.
2. Run this in the folder of your project, with the number of that issue:

   ```sh
   invitedhands split 40
   ```

3. Choose who suggests the parts and their order:
   - **Your own AI.** This needs [Claude Code](assistants.md#which-one-does-the-work) on your computer. It uses your AI plan, so it asks first.
   - **Volunteers.** The program adds one line to your policy and names the label `ai-plan-welcome`, which you put on the issue. Run the same command later to read their suggestion. Few people can do this, so it may take a while.
4. Read every part. In your browser you can change, add, move and leave out parts. Look at "Already decided" first: once you create the issues, reviewers read it as your own words.
5. Create the issues, in one of three ways:
   - **All at once**, with the login of GitHub's own program `gh`, if you have it. You see the titles, the project and the account, and say yes once. The login is used only for these issues and the labels that they need.
   - **All at once, with a token.** That is a password for a program, for this one time. The program explains how to make one that can only write issues in this one project.
   - **One by one**, in GitHub's own form. With four parts or more that is a lot of clicking.
6. GitHub's list of the parts opens. Tick all of them, or only the first few, and set the label once. That is your approval, and no program does it for you. When as many finished parts wait for you as your policy allows, no new one starts.

`invitedhands split 40 --page` shows the same in your browser. If something stops halfway, run it again. It does not create an issue twice.

Your project should keep working after every part, so that you can stop at any point. Let the last part check the whole: does the result match the goal, and what is no longer needed?

One part always comes last, because its reviewers look at all parts together. It starts by itself when the others are finished. Until then `invitedhands inbox` lists it under "These wait, and you have to do nothing".

You can also do all of this by hand. Add the parts as sub-issues, which is GitHub's name for issues that belong to a larger one. Mark a part as "blocked by" another one if it has to wait, and put the label on the parts, not on the goal.

### An objection to all parts together

Parts can look harmless one by one and be harmful together. If a reviewer finds something like that, `invitedhands inbox` says so. What it is stays private, because some of that code may be merged already. You read it with the same command, on a computer that is [connected](supporters.md#in-the-terminal) with a GitHub account that may approve work in your project.

> **Not finished:** the command has not been tried with the real GitHub.

## Who may work, and whose AI checks

### Whose AI does the security review and the final check

`invitedhands policy init` asks this for both, with the same three answers:

| | Security review | Final check |
| --- | --- | --- |
| **Any volunteer** | One of the reviews that every change gets | There is none |
| **People I choose** | Their names under `security_reviewers` | Their names under `trusted_reviewers` |
| **Only me** | Your name there | Your name there |
| **When** | Early, and again for every version of a change | At the end, when everything else has passed |

```yaml
quality:
  security_reviewers: [octocat, hubot]
  trusted_reviewers: [octocat, hubot]
```

The final check looks for security problems too, and it costs less, so most projects need only one of the two. Whoever is on both lists does both.

While few people take part, somebody could review their own change with several accounts. The final check protects you from that, because you choose who makes it. So `policy init` suggests "Only me" for it, if Claude Code is on your computer. A file without `trusted_reviewers` has no final check, as before.

- **How it is done:** the people whom you name take part with `invitedhands`, like every volunteer, and choose to review changes. They add your project once: `invitedhands projects add owner/name`. Then their AI gets this work with `invitedhands work`. You need not add it yourself if you wrote the file with this program on the same computer: `work` then looks there first. In your own projects it does not count against your weekly limit, up to 25 a week. Your list, `invitedhands inbox`, shows which changes wait for them.
- **What it has to confirm:** your own points for the security review, under `review_checklist`.
- **What it costs you:** work waits until one of them has time, and their AI uses some of their plan for each change. It does not start by itself. They get no other review or test run in your project, unless [no volunteer comes within 7 days](#if-no-volunteer-comes-within-7-days). There is one exception, for you, [in the first weeks](#in-the-first-weeks). Nobody makes the final check of their own work, so name a second person if your own AI writes changes, too.
- **What others see:** the names are public in your file, and the pull request says for whom the check was made.

### Only people whom you name

With `volunteers.only`, the work in your project is offered to them alone. They get no other rights, and their work is reviewed like that of others. None of them counts as new in your project. One change needs several people, usually four, so name some more than that. Tell them yourself, because we send them no message. Each of them adds your project once in their own program.

```yaml
volunteers:
  only: [name-1, name-2, name-3, name-4, name-5]
```

Everybody can read these names. If somebody changes their GitHub name, change it in the file too.

## When it takes longer

### In the first weeks

Each change needs somebody whom the noticeboard has known for a while, and at first there are few. A change waits at most 14 days for one. After two days your own AI can do that review: [connect your computer](supporters.md#connect-this-computer) and run `invitedhands work --project owner/name`. If you are also under `trusted_reviewers`, this works once a volunteer has finished the other review. Your AI then does this review and later the final check, and the pull request says that both were yours. If no volunteer has reviewed the change, your AI can do the open checks [after 7 days](#if-no-volunteer-comes-within-7-days). [What these rules cannot stop](../security/threat-model.md#one-person-with-many-accounts)

### If no volunteer comes within 7 days

You can finish the open checks with your own AI. Your list names them, and `invitedhands finish owner/name <number>` asks once, says how many there are, and does these. The owner of the project can do this, whoever put the label on, and the people under `trusted_reviewers` and `security_reviewers`. If you named people for the security review or the final check, only they can do that one. The pull request or the report then says who checked, and that these are not independent reviews. So your own look at the change matters more. For a pull request that you asked to have checked, the days count from your label, also when nobody has looked at it yet. `own_checks_after_days` under `quality` changes the number of days, from `0` for right away to `never`. For a new version of a change that went back, volunteers have at least two days, unless your number is smaller.

### When reviewers find something serious

The change goes back once all of them have looked, and another volunteer fixes it. Your list says which review it is at, what is solved and what is still open. To read the last version, type `invitedhands answer <owner/name> <issue> --show`. Without `--show` you can step in: explain something, start over, or drop it.

### When volunteers are stuck

Your list asks you, and says first what went wrong. This happens when most of the reviewers say so, which they can from the third review on, and in any case after ten versions. You or somebody under `trusted_reviewers` can

- say that the test is right and it goes on,
- explain in one sentence what you mean,
- split the issue, or start over,
- let your own AI write the next version,
- change a test that does not fit,
- or drop it.

If the same test fails again and again, compare it with the issue before you change it: the test may be right. What you explain is in the pull request later, with your GitHub name, because volunteers rely on it. If you do not answer, the change is put aside after 14 days. To have it tried once more, take the label off and put it on again. It then begins from your own code.

Two numbers under `quality` change this. Both can be `never`. With `ask_me_after: never`, only you end such a change.

```yaml
quality:
  suggest_restart_after: 2 # reviews with something serious, before the reviewers may say so
  ask_me_after: 10 # versions of one change, before it waits for you
```

## When a new version looks unusual

If somebody takes over your account and publishes a version of your npm package, it often looks different from the ones before. With `watch: true` in your policy, your computer looks for that, and so do the computers of people who help or watch your project. They read only public data of GitHub and npm, without a login and without AI.

```sh
invitedhands watch <owner/name>
```

This asks once whether your computer may look by itself, every hour. Otherwise it looks only when you type `invitedhands watch` or open your private page.

A warning says what is different, for example a new script that runs when somebody installs the package. Then it asks "Was this you?". It is at the top of `invitedhands status`, `invitedhands inbox` and your private page. We send no mail.

- **Yes** ends the warning on your computer. Others can still see it for up to a week.
- **No** shows what to do now, in the right order. `invitedhands emergency` shows the same steps at any time.

To switch it off, take the line out of your policy. It goes on for 14 days, and everybody who watches the project is told, because an attacker would switch it off first.

It does not notice packages outside of npm, a bad version that looks like all the others, or changes in your code. So you can have a problem without a warning.

## Everything you can set

All of this is optional. Here is a [complete example](example-policy.yml). Settings that start with `x-` belong to other tools, and we leave them alone.

- **Rules in your own words**, in general, for one kind of work, or for reviewers. The assistant of every volunteer gets them. A few good ones help more than many.
- **A checklist.** Reviewers answer each statement with yes, no or does not apply. A "no" stops the change.
- **Your own test commands**, if volunteers run your tests, in any language, with a container image that has your tools. Linters, type checks and scanners fit here too. They run without a network. Only the commands that fetch packages reach the public websites for packages. `policy init` looks up the exact version of the image, so that everybody uses the same one.
- **One time limit** for all tests and checks together, once through. They run up to three times for one change: before it, with its new tests only, and with all of it. With fast tests more people can help.
- **Titles** of pull requests, such as `fix: {title} (#{issue})`.
- **A message** to people who use your project, under `invitation: message`, and a suggested share of their AI use with `suggested_share_percent`.

### Your test commands

Volunteers cannot change a file that one of your commands names. Test files are an exception, and so are pages of documentation that only a link or spelling check reads. We cannot see from the command which files are behind `npm run lint` or `make lint`, or what such a script loads. Put these files under `protected_paths`. `policy init` suggests them.

For us, a command is right when it ends without an error. Code in a change can end a test program early, and that then looks like success. Reviewers are told to look for this, but no program can rule it out. So look at changes of your tests yourself.

- What the commands under `prepare` change in the files of your project does not reach the later commands. Only the packages they fetch do.
- An image may be a download of at most 6 GB. Above 2 GB, every volunteer is asked first, and 5 GB have to stay free on their disk. With a small image more people can help.
- What `invitedhands policy try` downloads is removed afterwards.

### If your project runs its tests itself

Then only your workflows say whether a change works. So the setup puts the files that they run under `protected_paths`, and volunteers cannot change them. It does not find what such a file loads itself, so add that by hand.

`invitedhands policy check` names files that are missing there, for example after you changed a workflow. It also names workflows that seem to run the change of a stranger with the rights of your project, or on a computer of your own. It cannot find every such workflow. Read [GitHub's advice](https://docs.github.com/en/actions/reference/security/secure-use) about them before you invite people.

### Without the program

You can write the file by hand, starting from the example. Or open [`packages/web/index.html`](../../packages/web/index.html) in a browser. That page asks the same questions and has a button that opens GitHub's editor. GitHub does not document that such a link can fill in the content. If the editor is empty, use Copy.

### How volunteers find your project

The noticeboard looks at GitHub for the labels `ai-contribution-welcome` and `ai-check-welcome`, every few minutes. A new project should be found within half an hour after you put one on. When many are new at the same time, it takes longer. You need no account.

If your labels have other names, if volunteers check every pull request without a label, or if you do not want to wait, tell the noticeboard yourself. `ask` and `inbox` offer it when it is needed. Only the name of your project is sent.

```sh
invitedhands projects register <owner/name>
```

`invitedhands policy preview <owner/name>` shows which of your ten newest issues with a label would qualify, and which of five waiting pull requests: the three newest and the two oldest. It needs no login.

GitHub can list the open pull requests by volunteers. Type `is:pr is:open head:ai-contribution/` into the search field above the pull requests of your project.

## Your own rules about AI, and signing

If there is an `AI_POLICY.md` in your project, no work starts at first, because software cannot tell whether such a text forbids help like this or welcomes it. `policy init` asks you whether it goes together with help in which AI does every step and maybe no person on our side has read the change. If your text asks for a person who read it, the answer is no, and only the preview works. After a yes, the file is listed under `guidelines`, and every volunteer's assistant reads it.

Set `sign_off` under `submission` to `dco` for the Developer Certificate of Origin, or to `cla` for your own contributor licence agreement. Only a person can sign. So you get help only from volunteers who submit by hand, and there will be less of it. The same is true when another file about AI in your project asks a person to confirm something. `invitedhands policy check` tells you.

## Tell people

GitHub allows only funding links in `FUNDING.yml`, so use one line in your README or CONTRIBUTING:

```markdown
We welcome AI-assisted help on issues labelled `ai-contribution-welcome`. What we accept: [.github/ai-contributions.yml](.github/ai-contributions.yml)
```

That line speaks to people who write code. For everybody else who uses your project:

```markdown
Do you pay for Claude? It can [help this project for 15 minutes a week](https://github.com/invitedhands/invitedhands/blob/main/docs/guides/supporters.md).
```

## A condition in your own licence

You may ask for contributions as a condition of using your software. The file can announce that with `mode: license_condition`. Please know:

- The file does not create the condition. Your licence text must contain it, and we do not write licence texts.
- Your project is then probably no longer open source under the [Open Source Definition](https://opensource.org/osd).
- Versions you already released stay under their old licence. Code by other contributors may need their agreement.
- Next to a standard licence such as MIT, which already allows use without contributing, people see your condition as a request.
- People are told once and decide for themselves: contribute, use your alternative, or remove the dependency. We block no installation and report no one.
- A month in which you offer no work is waived.

It is then unclear what the [Cyber Resilience Act](cra.md) of the EU asks of you. Such a licence is probably not open source in the sense of this law, so you could have the duties of a manufacturer. Ask a lawyer before you use it.
