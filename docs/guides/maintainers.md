# For maintainers: say what AI-assisted help your project accepts

You describe in one file what help you want. After that you put a label on an issue, volunteers' AI assistants write the change, and the assistants of other volunteers check it. Maybe no person has read it before you do.

A file for another tool, such as `AGENTS-CONTRIBUTING.md`, does not invite our volunteers. If you have one, its limits count here as well.

> **Status:** alpha. The public noticeboard is live at `https://board.invitedhands.org`. To try everything locally first, [practise with a made-up project](../../README.md#see-it-work). If somebody runs a noticeboard of their own for you, add `--board <url>` with its address to `inbox`, `split`, `check` and `projects register`. `check` then needs `--board-key <key>` too. Other commands, such as `ask` and `policy init`, do not take it.

## Start here

**Some pull requests cannot be checked:** those that change dependencies, the build or workflows, and those with more than 20 files or 1000 lines. `invitedhands policy preview` shows what is ready, but does not look at which files a pull request changes. `invitedhands check <pull request link>` does.

[Install the program](supporters.md#or-in-the-terminal-and-other-assistants), and go to the folder of your own project: `cd path/to/your/project`. If you type `invitedhands` alone, you see all commands. Yours are listed under "My project".

**Start with a pull request that is already waiting.** Run `invitedhands policy init`, choose "Only have waiting pull requests checked" at the first question, save, and put the file on GitHub. Then create the label `ai-check-welcome` on GitHub (under Issues, then Labels) and put it on the pull request. The report is in your list when volunteers are finished. [What such a check says](maintainers-reference.md#ask-for-a-check-of-a-pull-request-that-already-exists)

**For changes that volunteers write for you:**

1. Run `invitedhands policy init` and answer the questions. If you press Enter, you get the recommended answer.
2. Read the summary and save. This writes one file, `.github/ai-contributions.yml`. We call it your policy.
3. Put that file on GitHub. In GitHub Desktop, press "Commit", then "Push origin". In a terminal, paste the lines that the program shows.
4. Run `invitedhands ask` and say in one sentence what you want. GitHub's form for a new issue opens with the text.
5. Create the issue. Two minutes later, put the label on it that the program names. The label is [your approval](#what-counts-as-your-approval). The first time you have to create it, with the short description that the program shows.
6. Look at [your list](#see-what-waits-for-you) when you have time. It says what is finished, and which issues need something from you first.
7. At the start you only get previews, which you read in that list. When you want pull requests, run `invitedhands policy init` again and choose "Answer the first questions again". At "Should finished work really be sent to you?" choose "Yes, send it". Save, and put the file on GitHub again.

You then get pull requests like from any other contributor: merge them or close them.

To stop, take the label off or delete the file. Only the warning about unusual versions goes on for 14 days after that.

If you prefer buttons, `invitedhands open` shows the same on a private page in your browser. You can also [write the file without the program](maintainers-reference.md#without-the-program), or talk to your assistant with the [plugin for Claude Code](../../packages/plugins/README.md).

## The questions

The first one is "What would you like?". You can choose one or several:

| Wish | What you get |
| --- | --- |
| Only have waiting pull requests checked | A report about each pull request on which you put the label `ai-check-welcome`, whoever made it. Nobody writes changes for you |
| Only protect my project | The warning described below. Volunteers do no work in your project |
| Volunteers work on issues that I mark | A finished change for an issue, checked by other people's AI |
| Volunteers check pull requests before I read them | A report about a pull request, whoever made it |
| Volunteers suggest how to split large work | A list of small parts. You decide about each one |
| A warning when a new version looks unusual (recommended) | If somebody takes over your account and publishes a version of your npm package, it often looks different from the ones before. Your computer and those of volunteers look for that. Switching it off [takes 14 days](maintainers-reference.md#when-a-new-version-looks-unusual) |
| Help with the EU Cyber Resilience Act | [Two questions](cra.md) show whether that law is likely to matter for you. It needs no file |

The other questions depend on your wishes:

| Question | Recommended answer |
| --- | --- |
| What kind of work? | Documentation, writing tests and fixing bugs |
| Which pull requests? | Those that you mark |
| Who should run your tests? Not asked if you only want help with documentation | A volunteer. If you want only checks, and your tests run on pull requests already: your project |
| Should finished work really be sent to you? | Only a preview first |
| How much may reach you? Asked only if work is sent to you | One at a time. While one waits for you, nothing new starts |
| Whose AI makes the final check? Asked only if work is sent to you | Only me, if Claude Code is on your computer. Your AI then looks at each finished change, when you type `invitedhands work`, after you ran `invitedhands setup` once. Without Claude Code: any volunteer, and nothing comes after the usual reviews |
| Whose AI does the security review? Asked only if work is sent to you | Any volunteer |

If we find no tests in your project, we recommend only documentation, because code is hard to check without tests.

The program finds your test commands by itself. You can also let your own AI read the project and suggest rules and a checklist. That uses your own AI plan, so it asks first. You accept or reject each suggestion.

### Who runs your tests?

| | A volunteer (recommended) | Your project, on every pull request |
| --- | --- | --- |
| **When** | Before you see the change. If a test fails, you do not get it | After the pull request is open. You may get a change that fails your tests |
| **You set** | How your tests run. Often the program finds that out | Something that runs them on pull requests, such as a file in `.github/workflows` |
| **People for one change** | Four accounts: one writes it, two review it, one runs your tests | Three accounts: one writes it, two review it |
| **Good to know** | Volunteers have to switch this on for their computer, so it can take longer | For new contributors, GitHub waits for your click before it runs your tests |

You can change this at any time. In the file, the second one is `require_independent_test_run: false` under `quality`. [What to know about your workflows then](maintainers-reference.md#if-your-project-runs-its-tests-itself)

If volunteers run your tests, try the commands before you publish the file. This runs them once in a container, the way a volunteer would, and needs Docker or Podman:

```sh
invitedhands policy try
```

## Ask for something

```sh
invitedhands ask <owner/name>
```

You say in one sentence what you want, for example a new feature. Then your own AI writes the issue, if you allow it to use your AI plan, or you write it yourself. You are asked what must be true at the end, and you read the result before anything happens. If it is probably too big for one change, the program says so. Then you can [split it](maintainers-reference.md#something-big).

GitHub's own form opens with the text, and you create the issue there. If you accept more than one kind of work, add the label for the kind, such as `bug` or `documentation`. The program tells you which.

You can also write the issue by hand. Add a list under the heading `Acceptance criteria`, like in this [example issue](example-issue.md). Or let `policy init` add a form for new issues to your project, which asks the same questions on GitHub ([example](example-issue-form.yml)).

**Never do this for a security hole that is still open.** Everybody can read an issue. The program stops an issue that sounds like one, but it knows only the usual words. Use a [private report at GitHub](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/creating-a-repository-security-advisory) instead.

### People go first

If a person wants to do an issue, volunteers' AI leaves it alone:

- when you assign somebody, or when an open pull request belongs to the issue,
- when somebody comments that they want to do it, such as "I'm on it". That holds for a week after their last comment, and for four weeks at most. An AI that is still writing its first draft then stops within a few minutes.

One person can hold two issues of your project with a comment. To give an issue to somebody for longer, assign them. If volunteers should do it all the same, take the label off and put it on again.

## See what waits for you

Your list is a page of the noticeboard: `list.html#owner/name` behind its address. You need no account for it. In a terminal, this shows the same and a little more:

```sh
invitedhands inbox <owner/name>
```

It starts with a summary, such as "3 are ready for you, 2 reports with objections are there, 4 are being checked." Then comes one line for each pull request, with a link to it. "Worth a look" names what a program noticed. It is not an objection. We send you no messages, so look when you have time.

Everybody can read this list. Titles and reasons in it were written by other people or their AI. In the terminal they are behind a `|`, and on the page in a box with a line at its left side. Do not type a command from such a box.

- **A report:** "Read the report" on the page of the program, or `invitedhands check <pull request link>`, shows what the reviewers found, with the file and the line, and who they were.
- **A preview:** "Read it" on the page of the program, "Show it" on the public list, or `invitedhands inbox <owner/name> --preview <issue>`, shows the change and what the reviewers said. Previews are not sent as pull requests later. Once you answer "Yes, send it" in your policy, their issues are offered again.
- **You put a label on and nothing happens:** the list says why. "Nobody can start on these before you do something" comes with the reason. With the command, your own computer looks too, so it can tell you before any volunteer has come. For a pull request that nobody has begun to check, it says since when the label is on, and from which day your own AI can do it.
- **A pull request is missing:** `invitedhands check <pull request link>` says why.
- **Private notes:** a reviewer may come across a security hole in code that is merged already. Such a note is not in the public list. The command shows it at the top, if this computer is [connected](supporters.md#in-the-terminal) with a GitHub account that may approve work in your project. Please do not copy it into a public issue before the hole is fixed.

An assistant that is [connected](assistants.md) can answer "what waits for me in my project?" from the same list.

## Your own AI for your own issues

This needs no volunteer, no policy file and no noticeboard. You need Claude Code and this program ([how to install it](supporters.md#set-it-up-safely)).

```sh
invitedhands do 12 15 18     # work on these issues
invitedhands do --labelled   # on every open issue that you approved for volunteers
invitedhands do --check 45   # only read this pull request, and say what is wrong with it
```

Your assistant works through them one after the other, on your own plan. There is no limit from us. It has the same locks as a volunteer's: it reads a copy of the project and cannot run anything. A fresh run then reads the change once more. You read each change on your computer, and only after your yes it becomes a pull request in your project. You merge it at GitHub yourself.

When you work through your assistant, a change opens in a read-only page in your browser, and your assistant never reads it. If you would rather see it in the chat, pick that when you are asked, or type `invitedhands read-in-chat on`. Your assistant reads it then, and text inside a change could try to steer what it says about it. You still approve each change in a form. A very long change only opens in the browser.

The pull request says in its first line that nobody else has checked it. If you want that, let volunteers do it: put the label `ai-check-welcome` on it.

## What you get

If you allow pull requests, one comes at a time and at most one new one a week, unless you allow more. Each of them

- comes from the GitHub account of a volunteer and from their own copy of your project,
- was reviewed by the AI of at least two other accounts. Another one ran your tests, unless you let a reviewer run them or leave them to your project,
- says which AI wrote it, who checked it, and how many of these accounts are new to the noticeboard. That is one at most, and never the security reviewer,
- has a verification code, with which you can [check](#check-a-pull-request) that it was not changed afterwards.

A change can take a while. Volunteers may be busy, or reviewers may find something serious, and then another volunteer fixes it. You have nothing to do in that time. After 7 days you can finish the open checks with your own AI, and if volunteers are stuck, your list asks you how to go on. [What happens when it takes longer](maintainers-reference.md#when-it-takes-longer)

## What counts as your approval

- Your label on an open issue, put on by a person. Labels from bots and issue templates do not count.
- With `approvers` in your policy, only labels by the people you list. This is useful when many people can label issues.
- Any later edit of the issue ends the approval, even your own. Take the label off and put it on again to approve the new text.
- You can approve an issue you wrote yourself. Wait two minutes after you opened it, because issue templates put labels on at that moment for anybody. In a project of your own account, your label counts right away.
- Issues that look security-sensitive, are assigned to somebody, or already have a pull request are left alone. So are issues with text that GitHub does not show.

Volunteers can never change workflows, dependencies, build files, licences and instructions for AI agents, as far as we know their names. Add files of your own under `protected_paths`. It works like `.gitignore`: `migrations` and `*.sql` apply in every folder, and a folder covers everything in it. Do not end a line with a slash.

## Check a pull request

```sh
invitedhands check <pull request link> --board <url> --board-key <key>
```

This compares the pull request as it is now with what was reviewed. "Genuine" means that it has not changed since then. It does not mean that it is free of mistakes. After another commit, even one you asked for, the answer is "altered", because that commit was not reviewed.

Take the address and the key of the board from the people who run it, **never from the pull request**, because a false pull request can link to a false checker. If this computer is connected to the board, leave both out. The same check exists as a [GitHub Action](../../packages/action/README.md).

If you want to check every signature yourself, save what the "check it" link in the pull request shows as `evidence.json`. This works offline, so it cannot ask GitHub whose keys these are:

```sh
invitedhands verify evidence.json --board-key <key>
```

## More, less or stop

Run `invitedhands policy init` again and answer the first questions again. It starts from the file you have.

| How much may reach you | Open at the same time | New in a week |
| --- | --- | --- |
| One at a time | 1 | 1 |
| A few | 3 | 5 |
| A lot, we are a team | 10 | 25 |

When the limit of open pull requests is reached, nothing new starts. So you can go on holiday without changing anything.

To stop one issue, take the label off. To stop everything, set `enabled: false` or delete the file. If you saved a workflow of ours, such as the Action that checks pull requests, delete that too. Open pull requests stay open until you close them.

`invitedhands policy check` tells you when a file or command that your policy names is gone. A file that works today keeps working with the same meaning. [What never changes](../protocol/README.md#what-never-changes)

## Everything else

The [reference for maintainers](maintainers-reference.md) has the rest: checks of pull requests that already exist, large work in parts, choosing whose AI does the security review and the final check, your own rules and test commands, what happens when it takes longer, and the condition in a licence.
