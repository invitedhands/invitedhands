# Security

This is alpha software. Do not use it for unattended work. Do not run it on a computer with data that must never get out. Read the code and try to break it. What we know can go wrong is in the [threat model](docs/security/threat-model.md).

**Reporting a problem.** Please use GitHub's private vulnerability reporting on this repository (Security → Report a vulnerability). Do not open a public issue. If you cannot use GitHub for this, write to security@invitedhands.org instead. Tell us what you did, what happened and what you expected; a failing test is ideal. Please try things out in the practice version on your own computer, and not on our noticeboard or on other people.

**What you can expect.** One person reads the reports, in their free time. You get an answer within 3 days, and within 14 days you hear what we think of it and what we do. If you hear nothing for 14 days, open a public issue that only says that a report is waiting. We agree with you on the day when it becomes public, 90 days after your report at the latest, and name you if you like. We cannot pay for reports.

**Reporting abuse.** If a pull request claims to come from InvitedHands and you did not invite it, or you want your project left alone, report it the same way. We can shut a repository or a person out of our noticeboard at once.

**If we shut you out by mistake,** report it the same way. This also works while you are shut out. We tell you why, and look at it again within 14 days. If we cannot show a reason then, you are let in again. Bad work or another opinion is never a reason.

**When something goes wrong with us,** we pause the noticeboard first and repair afterwards. As soon as we can, normally within a day, we publish what we know as a security advisory in this repository: which versions, what to do, and what we do not know yet. The whole story follows within 14 days. We never ask you in such a notice to log in, to send a key, or to run something from another place. `invitedhands stop` ends all work on your computer at any time.

**What we consider serious:** anything that opens or enables a pull request without consent and a passing gate, runs repository code outside the sandbox, exposes a credential or private file, or lets one person count as several.

What our program may do on a computer: [permissions](docs/security/permissions.md).
