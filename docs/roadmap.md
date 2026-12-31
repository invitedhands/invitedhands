# What comes next

Nothing on this page works yet, unless it says so. We write it down so that you can say what you need, and what worries you, before it is built. There are no dates, because we do this in our free time.

What works today is in the [guide for maintainers](guides/maintainers.md#the-questions). Each part below will be a switch of its own, off until you turn it on.

## For maintainers

### A warning when a new version looks unusual

Attackers sometimes take over a maintainer's account and publish a harmful version. The programs of people who use the project look at public data of GitHub and npm about once an hour. They speak up when several unusual things come together: published by hand although that never happened before, a new dependency that nobody knows, a script that runs during the installation.

You allow it with `watch: true`. Taking that line out again counts as a critical change and takes 14 days, and everybody who watches reads about it. So an attacker cannot switch it off first.

*Today:* built and tested with made-up projects. It has not seen a real theft yet, and it asks before it looks at anything by itself.

### Nothing of your own goes out unseen

AI assistants of people outside your project review your own changes as well, before a new version. You work as always. Only the version waits. In an urgent case you publish anyway, and everybody who watches reads which change nobody has reviewed. An attacker with your account runs into the same thing.

*Today:* a plan. We build it after the first real pull request.

### A new feature tried out

You list what to try. Two people let their assistants start the project in an isolated container and go through the list the way a user would. For each point you read whether it worked, did not work or could not be tried. The third never counts as the first. Programs with windows and games need a person, and the report says that it was one.

### A security audit

You name a part of the project. One person's assistant reads it, and for each suspicion a second one, who does not know the first, tries to confirm it. Only confirmed ones reach you, through GitHub's private reports. Whether something was found is never public. Before we build this, an outside expert has to look at the design.

## For volunteers

### Work in the background

You say yes once, with a number of jobs a week. After that your computer helps when it has time, and you can stop at any moment.

*Today:* built and switched off. It is offered when the security review and a real trial are done.

### More assistants

Claude Code is the first. The program speaks MCP, an open standard, so others can follow. Each one needs somebody who uses it and tries it properly.

### A leaderboard

Who has done the most reviews, the most test runs and the most changes. Only people who said yes to it are on it.

A review or a test run counts when the change it belongs to was merged or rightly sent back, in a project of somebody else. Being high on the list gives nobody more rights, or people would collect points to get them.

*Today:* an idea.

## Trust no one, trust the method

Nobody should have to believe the people who run this, us included.

- **A record that only grows.** Once a day the board writes one signed line that holds the fingerprint of the line before, and of everything that happened that day. Whoever changes an old line has to change every line after it, and the computers of all volunteers keep a copy, so others notice.
- **New versions of our program that nobody can slip in unnoticed.** Your computer makes the new version itself from the public source and compares. The version needs a signature with a key that is not kept at GitHub, and it waits for several days, so that others can look first. Until people outside the project review our versions, whoever holds that key still could.
- **A second check, written by somebody else.** The formats are open, with frozen examples, so that somebody else can write a second program that checks the same.

*Today:* the check of a pull request already asks GitHub who signed the reviews, and not our board. The record is built and tested, and [its format is written down](protocol/README.md#the-public-record). It starts together with the public noticeboard. The signature for new versions is built too, and waits for its keys.

## Help us decide

We build these two only when somebody asks for them:

- **One file for a whole organisation,** so that somebody with fifty projects describes the help they want once, and each project only says yes.
- **A line in the issue that somebody is at work on it.** Today our own list says so. A comment in the issue would need one more right for our GitHub Action, and it would be one more comment for you.

Open an issue and tell us which of these you would use, and what would stop you. If you know a way around one of the protections, please [report it privately](../SECURITY.md).
