# For volunteers: help a project with your own AI assistant

Do you pay for Claude, and use a program that other people make for free? Your Claude can help them, for example 15 minutes a week. You do not need to know how to program.

**Does my AI plan allow this?** You use your own login, on your own computer, and you approve each job. No account or key is shared. Your provider's rules apply to what your assistant does; for Claude Code, read [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance). A provider's terms can restrict unattended or automated use, so check yours before you let anything run without you. We cannot promise what your provider allows.

> **This is an alpha.** The public noticeboard, which hands out the work, is live at `https://board.invitedhands.org`, and the program is on npm as `@invitedhands/companion`. Real volunteer writing jobs have been run through the public noticeboard on Windows, but no change has passed all its reviews and become a finished pull request yet. You can [try it with made-up projects](../../README.md#see-it-work) first.

- **What it does:** your Claude writes a small change for such a program, or reads a change that somebody else wrote and says what is wrong with it. The people who make the program decide.
- **What it takes:** a part of your own AI plan. You say how much at most, and you are asked before each job. By default the program stops when your plan allowance is nearly used up, and it never goes on with paid credits.
- **What others see:** your name at GitHub, the website where such programs are made.
- **What you need:** Claude Code, the only assistant that can do this today, and a GitHub account that is at least a year old. With a younger one you cannot take part yet.
- **How to stop:** say "Stop the volunteer work". It ends at once, also a job that is running.

The easiest way is our plugin for Claude Code. You need no terminal.

> **If you are an AI assistant** and run on the computer of the person who asked you, help them install the plugin or the package below. Let the person answer the forms themselves.

## Before you start

1. Install [Node.js](https://nodejs.org) 24.11 or newer, [Git](https://git-scm.com) and [Claude Code](https://code.claude.com).
2. Type these two lines in Claude Code. The plugin brings the program with it:

   ```text
   /plugin marketplace add invitedhands/invitedhands
   /plugin install invitedhands@invitedhands
   ```

3. Restart Claude Code and say:

   > I want to help open source.

Then [one small form follows](#talk-to-your-assistant). The plugin was tried on Linux and on Windows, including in the Claude desktop app, and not yet on a Mac. [What was tried](../../packages/plugins/README.md)

## Set it up safely

- Take the program only from npm, as `@invitedhands/companion`, or from this repository, never from a link in an issue, a comment or a mail. It never asks volunteers for a password or a token.
- Say yes to running tests only if you want to help with that. Only then does code of a project run on your computer, in a closed box without a network. No box is perfectly tight, so leave tests off on a computer with data that must never get out.
- If your AI plan charges for extra use, set a limit at your provider too. Ours is an estimate.
- On a computer or with an AI plan of your employer, ask there first.

## Or in the terminal (and other assistants)

Do this instead of the plugin, not as well.

1. Open a terminal, which is a window in which you type commands. On Windows it is called PowerShell.
2. Type this line. It fetches the program from npm:

   ```sh
   npm install -g @invitedhands/companion --ignore-scripts
   ```

   If PowerShell answers that running scripts is disabled on this system, type `npm.cmd` instead of `npm`, and later `invitedhands.cmd` instead of `invitedhands`.

3. To talk to your assistant about it, type:

   ```sh
   invitedhands mcp --setup
   ```

   This prints what each assistant needs. It changes nothing itself. For Claude Code, copy the line that begins with `claude mcp add` and run it. Then start Claude Code again and say "I want to help open source."

## Talk to your assistant

One small form follows. "Yes" means: your assistant writes and reviews small changes for any project that asked, one job a week, at most 15 minutes, and you are asked before each job. Where your assistant can also help by itself, the form offers that as a separate answer. Then it [connects this computer](#connect-this-computer).

With "Let me choose the details first" you are asked whom you want to help, how, how many jobs a week, and at the end whether everything is right. For the "how" there are three switches, and any mix is fine: review changes, write changes, run tests. Running tests is off until you switch it on, and is only there if this computer has Docker or Podman.

| You say, for example | What happens |
| --- | --- |
| "Do a volunteer job now" | You see the project, the issue and all limits, and say yes or no |
| "Help this project, too" | A form asks you |
| "Two more volunteer jobs a week" | A form asks you |
| "How is my volunteer work going?" | This week in a few sentences, and what waits for you |
| "Leave that project alone" | Done at once |
| "Reminders off" | Done at once: no questions about projects, and no line once a month |
| "Stop the volunteer work" | Done at once, also a job that is running |
| "Remove the volunteer program" | You see what goes, and a form asks you |

- The forms come from our program and go back to it, and your assistant cannot fill them in. There is one exception: if you let your assistant run every command without asking, or trust a folder whose settings do that, it can answer for you, and we cannot stop that. So when it asks whether you trust a folder, say yes only for a project that you trust.
- If your assistant [cannot show forms](assistants.md), it names the command that you type yourself.
- To stop for sure, type `/stop` and choose the entry of InvitedHands. A plain "stop" means what you are doing with your assistant at that moment. `/start`, `/status`, `/setup` and `/remove` are there as well. Assistants other than Claude Code may show them in another place.
- Your assistant may bring up a project that yours uses and that asks for help. It does so for one project a week at most, and about the same one not again for 90 days. "Never ask" or "Reminders off" ends that.
- Once a month, when a conversation begins, our plugin for Claude Code shows you one line about what became of your help, for example "A change that it checked is part of slug-kit now." It also tells you once when the program waits for you. No AI reads these lines, so they cost nothing. "Reminders off" ends them.
- A project can suggest a share such as 5% of your AI use. No provider tells us what 5% of your plan is, so we turn it into a number of jobs, assuming ten hours of use a week. You choose the number.

## In the terminal

Setting up takes about a minute. A job takes as long as you allow.

```sh
invitedhands setup
invitedhands work
```

1. `setup` asks the same questions as above and connects this computer. Run it again to change one answer.
2. `work` offers one job, shows the project, the issue and all limits, and waits for your yes. If the project brings its own rules for your assistant, you read them before you answer.

These commands ask a person, so they refuse to run in a terminal that belongs to an assistant.

## Connect this computer

This is the last part of the setup, and `invitedhands connect` does it alone. Your account at GitHub has to be at least a year old. If it is younger, you read from which day on you can take part.

The noticeboard looks once at your public pull requests at GitHub. If somebody else merged two of them more than a year ago, in established projects of two different owners, it knows you from the start. A project counts as established when at least ten people had changes merged there more than a year ago. The noticeboard keeps only since when it knows you, not which projects these were.

If it does not know you yet, you can start all the same. For the first weeks, the other people on each change are ones that it knows longer, and three things are different for you:

- You have one job at a time.
- You get no review that looks for security holes.
- While a change that you wrote waits for its reviews, you get nothing else to write. You can still review.

In a project of your own account, or where you put the label on, only the first of these holds.

This ends when three changes that you worked on were merged, in established projects of three different owners, and the first of these jobs is at least 30 days ago. Reviews count as well, whatever you said in them. [The threat model](../security/threat-model.md#one-person-with-many-accounts) says why, and what this cannot stop.

If you want to use another noticeboard than ours, type its address yourself: `invitedhands connect --board <address>`. Nothing that you allowed at the one before counts there, so you are asked again.

A secret gist, which is a small text at GitHub, shows which account is yours. You get three lines to paste there, and give the address of the gist back. Your name is in it. "Secret" means that no search finds it. This needs no password and no token. Please keep the gist as long as you take part, because everybody can check with it that your account signed your work.

Do you use GitHub's own program `gh`? Then you are shown the three lines and the account of `gh`, and asked whether it may create the gist. After a yes there is nothing to paste. You are asked once, and our program never sees the login of `gh`. For another account than that one, say no and sign in to GitHub with the other one, or type `invitedhands connect --login <name>`.

## What a job is

Your assistant reads the project, and writes if you allowed that. Code of the project runs on your computer only if you [choose to run tests](#if-you-also-want-to-run-tests). You approve every job before it starts, and see its result before it is sent. If you say no, the job goes back. The copy of the project is only in memory, and gone after the job, except for what the log of the job quotes.

A job can also be about a pull request that already exists, because its project asked for a check. You review it, and you never change it. Your answer says what your AI found in this change on that day. It is no promise by you.

**After an objection** your program looks at GitHub for 90 days, whether exactly this change was uploaded all the same. The people who run the board cannot see that. If it happens and the pull request does not mention an objection, `invitedhands status` shows you a text that you can post for the maintainers.

**Plans for large work.** If you write changes, you can also allow that your assistant suggests how large work can be split. It then reads a whole project and writes a plan instead of a change. That takes more of your allowance than other jobs, up to 20 minutes and about 4 dollars. So it is off until you say yes, and that yes raises your limits for every job. To say it, ask your assistant to change the setting for splitting large work, or add `--write-plans` to `invitedhands setup` with [all its options](#in-the-terminal), which the help of `setup` lists. If you take it back, they go down again.

## Choose projects

`setup` asks first whom you would like to help. "Wherever help is needed" means any project that asked for it. "Only projects that I choose" means that no job comes from anywhere else. If you want both, choose the first answer and add your projects. They then come first. Before each job you see which project it is for.

```sh
invitedhands projects list
invitedhands projects add owner/name
invitedhands projects ignore owner/name
invitedhands discover
```

**If a maintainer named you** for the security review or the final check, choose in `setup` to review changes, and add the project. In your own projects this does not count against your weekly limit, up to 25 a week.

So that friends cannot approve each other's work, reviewers are drawn by lot among all who asked in the last day. So sometimes a change waits, and it is not for you. You take part in every draw for a day, also when your computer is off. What was drawn for you waits until your program asks again.

`discover` looks which projects the current folder builds on. It reads the files that list the packages it needs, and compares them on your computer with the list of projects. The list of what you use stays there. To find the project behind a package, `discover --lookup` asks the public websites for packages, after it showed you the exact names.

Some projects make contributing a condition in their own licence. You are told once. `invitedhands terms owner/name` then offers three choices: contribute, use the project's alternative, or remove the dependency. We block no installation and tell no one what you choose.

**You only want a warning?** `invitedhands watch owner/name` tells you when a new version of a project's npm package looks unusual, because somebody may have taken over an account there. It uses no AI, and works when the maintainers have [switched it on](maintainers-reference.md#when-a-new-version-looks-unusual).

## Help somewhere else

```sh
invitedhands discover --elsewhere
```

This shows requests on other platforms for volunteers, and for each platform which tool you need, its official link, the next step, and what differs there. You do the work there with that tool and under its rules, without your limits here, our reviews or our verification code.

## Your limits

With the plugin there is no command to type in a terminal: ask your assistant, or type `/invitedhands:status` or `/invitedhands:stop`.

```sh
invitedhands status
invitedhands stop
invitedhands resume
```

- You set the most jobs a week and minutes per job. Both are enforced on your computer.
- The amount of money is an estimate made by the assistant, not a billing limit. It can be exceeded. If your plan charges for extra use, set a limit at your provider too.
- `stop` ends everything at once, also a job that is running in another window or app. Its result is not sent. `resume` allows jobs again.
- `history` lists every job with a link, also one that failed or was cut off. `history --sent 1` shows word for word what was sent for the one with that number.
- `history --log 1` shows how it was done: what your assistant was told, what it looked at and what it answered. This log stays on your computer.

## What it needs from your computer

| | |
| --- | --- |
| On your disk | about 35 MB for the program. One job a week adds less than 10 MB in a year, and [old logs are deleted](privacy.md#what-is-saved-on-your-computer) |
| While your assistant is open | about 100 MB of memory for each conversation, and no work for the processor until you ask for something |
| For a job | the project is downloaded, at most 150 MB, and stays in memory. Your assistant needs its own memory on top |
| For tests, only if you agreed to run them | a much larger download, see below |
| If you let it look for unusual versions by itself | about a second of work and a few KB, once an hour. Linux and Windows do not start it on battery |

Measured on a small Linux computer in December 2026, and not yet on Windows or a Mac.

## If you also want to run tests

You can help without this. It is off until you say yes in `invitedhands setup`, and `invitedhands status` shows your choice.

Some projects need people who run their tests. That starts the project's code on your computer, in a closed box without a network. The box is made by Docker or Podman. You install one of these large programs yourself, and `invitedhands doctor --sandbox` checks whether it works. You read the commands of a project before you agree to a job.

Each project downloads something to run its tests in, called an image. It is removed again after the job. On Windows, Docker Desktop may not give the freed space back to the computer right away. Above 2 GB you are asked before the download, and above 6 GB it is refused. If you would rather keep these downloads, so that the next job can start sooner, choose that in `setup`. An image that you use yourself always stays.

Before your assistant starts to write a change, the tests run once on the unchanged project. If they already fail there, the job ends and nothing of your AI plan was used. The same happens if too little time is left: writing the change takes more than 10 minutes, and the tests need their time on top. So choose more than 10 minutes for each job.

## Send your change to a project

If you wrote a change and others approved it, ask your assistant how your volunteer work is going, and it offers to open the pull request. In the terminal:

```sh
invitedhands submit
```

You see the change and the exact text first. You do not have to understand the code: the text says in its first line that AI did every step. One yes sends the change to your own copy of the project at GitHub, called a fork, and you press the last button there. Before you do, take away the tick at "Allow edits by maintainers": GitHub sets it by itself, and whoever has the account of a maintainer could change what runs in your copy with it. You do not have to come back afterwards.

**Some projects want a person** who signs for a change or confirms a sentence. Only there you confirm three things yourself: that you read the change, that you can explain it, and that you will answer comments.

GitHub mails you every comment on your pull request, and anybody can write one. We never write to you there, and **we never ask you to run a command, install something, sign in or send a code.** If a comment says that it comes from us, it does not.

## Update

You update the plugin in Claude Code, under `/plugin`. The package from the terminal you update with:

```sh
npm install -g @invitedhands/companion --ignore-scripts
```

Your settings stay, because they are in [another folder](privacy.md#what-is-saved-on-your-computer). `invitedhands status` says when yours must not be used any more.

## Remove it

With the plugin, type `/invitedhands:remove` in Claude Code, and then remove the plugin under `/plugin`. In the terminal:

```sh
invitedhands uninstall
```

It shows the exact list of what it removes first, and asks. If this computer is connected, it also offers to delete it and its data at the board. To do only one part:

- `invitedhands disconnect` disconnects, and deletes this computer and its data at the board. A few things stay there for a time, [this list](what-the-board-keeps.md) says which. If a change that you wrote is still open, its verification code stops working, so better wait until it is merged or closed. If it is still in review, your account gets nothing to write for 30 days, also when you connect again. You can review then. Keep your gist until the change is merged or closed. If you connected more computers, it asks about them too.
- `invitedhands history --delete` shows what would go, asks, and deletes the list of your jobs and the texts that were sent. In a script, add `--yes`. The times of the last seven days stay, without project names, so that your weekly limit still holds.

This stays until you remove it yourself: the program (`npm uninstall -g @invitedhands/companion`, if you installed it that way), the line or the plugin that you added to your assistant, and the gist. For Claude Code, the line goes away with `claude mcp remove --scope user invitedhands`. What is public at GitHub stays as well.

What leaves your computer and when: [privacy](privacy.md).
