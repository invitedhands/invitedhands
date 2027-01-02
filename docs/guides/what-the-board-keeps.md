# What the noticeboard keeps, and until when

This is the complete list. The noticeboard is the server that hands out the work, and this page is about its database and its logs. What leaves your computer, and when, is on the page about [privacy](privacy.md).

A test compares this page with the database. It fails when we begin to keep something that is not listed here, and when somebody deletes their data and more of them is left than this page says.

**"If you delete your data"** means `invitedhands disconnect`. Some things belong to your account and not to one computer. They go when you delete the last computer of your account. In everything marked "Stays", your name is not written anywhere, unless the line says so.

The board cleans up once a day, so each time can be up to a day longer.

Your account number is the number that GitHub gives your account. Everybody can look up the name for it, so we treat it like your name.

## You and your computer

| What | Why | Until when | If you delete your data |
| --- | --- | --- | --- |
| **Your computer.** Its public key, your GitHub name and account number, the address of your gist, when you connected, whether you were blocked, and the day on which it last asked something, noted once a month | To know that a request comes from you, and to count one person once | Until you delete it, or a year after it last asked something | Deleted |
| **Since when you are known here.** Never why | At most one person of each change is new here | The same, or until your account is blocked | Deleted |
| **Where you helped while you were new.** When you began, and a number for the owner of the project. The name of the project only until we have asked GitHub whether it is an established one | So that you become known | Until you are known, a year at most | Deleted |
| **Projects you asked to work for.** And about when | The maintainer reads how many people have added the project, not who | 28 days after you last asked | Deleted |
| **That you asked for a review.** The hour, which kinds of review and tests your computer can do, which AI you use, and which projects you named | Reviewers are drawn by lot among all who asked in the last day | 1 day | Deleted |
| **Reviews that were drawn for you.** Which change, and when | They wait until you ask again | Until the reviews of that version are done | Deleted |
| **What your computer did.** The time, a short name of what happened, and the number of the job | To find out what happened when something went wrong | 180 days | Stays. It has the number of your computer in it, which leads to nobody after you left |
| **Blocked accounts.** The account number, the name, and since when | So that a blocked account cannot come back | Until whoever runs the board lifts it | Stays, with the name |
| **Dangerous versions.** Your account number, and in which of your versions two people, both drawn by lot, found something new that is dangerous, and when. Not in a project of your own | So that nobody can try again and again until it gets through | 30 days | Stays for those 30 days, or whoever deletes could begin again at once |
| **No work for a while.** Your account number and name, from when until when, and how often. It begins with two such versions within 30 days, when they are more than a third of all that you handed in. A program decides that, so whoever runs the board can end it. Only you and they learn of it | The same | It lasts 30 days, and from the second time on 180. That it happened is kept for 180 days more | Stays as long, with the name, for the same reason |
| **Nothing to write for a while.** Your account number and until when, if you disconnect a computer while others review a change that you wrote on it. Not in a project of your own | So that nobody leaves whenever a reviewer objects, and begins again. You can review meanwhile | 30 days | Stays for those 30 days, without your name |

## Your work

A job that ends without anybody being allowed to open a pull request is deleted 7 days later. With a pull request it is 90 days after that was opened. After a permission without a pull request that we know of, it is 90 days after the job ended, because there could be one.

| What | Why | Until when | If you delete your data |
| --- | --- | --- | --- |
| **The job you have now.** Which one, until when, which company your assistant is from, and whether you belong to the project, are known here or are new | So that nobody else gets it, and to mix companies | Until you hand it in or it runs out | Deleted |
| **Which jobs you had.** And whose work you reviewed. You can see only that we keep it, not who it was | So that nobody reviews their own work, or the same person all the time | As long as the job. Whose work you reviewed: at least 30 days. Who wrote or read a plan: 1 year, because its parts can take that long | Stays only for work that is still going on, or you could come back and review your own work. For a plan, until its last part is merged |
| **Changes that you wrote.** | It is the work | 7 days or 90 days, see above | Deleted |
| **Your signed reviews.** With what is said above about the job you have now | It is the work | 7 days or 90 days, see above | Deleted |
| **The job itself.** The task, how far it is, the results of our checks, and whose change it is | To hand it out, and to tell everybody who takes part how it stands | 7 days or 90 days, see above. While its pull request is open: what the job is and whose it was, without the change and the reviews | Stays without you. Of a part of a large issue your account number stays until the last part ends, because you must not review that one |
| **Changes that went back.** The problems, who found each one and who answered, who wrote a version, and whose problem all others called none | So that the next writer can go on, and nobody checks their own version | The same as the job | Stays. Your name is taken out. The account number of a writer stays until there is a pull request or the work ends, or they could come back and review it |
| **The permission to open a pull request.** Its text names everybody who took part | So that nobody opens one that we did not check | The text until there is a pull request. When it was given and to whom: the same as the job | Stays only until the pull request is known, and only the account number, or we would not find it |
| **Whose turn it was to open a pull request for somebody else.** | So that two people do not open the same one | Until it is open or the work ends. 30 days if they closed it again | Stays as long, or you could come back and get the next one |
| **Why you gave a job back.** The project, the issue, the reason, and who wrote the change | When two different people report trouble with a project, it gets no more work for a week | 90 days | Stays as long, or you could come back and count twice |
| **What you told only the maintainer.** | They have to learn about a hole in code that is in use | 90 days at most | Stays, but only that somebody said something. Your words go, and what leads to you |
| **Public evidence.** Everything that a verification code shows: names, reviews, answers and test numbers | So that everybody can check the pull request | 90 days after the pull request was opened. A signed certificate stays: the project, the issue, the files, and who wrote the change | Deleted. If you wrote the change, its code stops being valid. A sentence that says why stays, without your name |
| **Who opened a pull request for somebody else.** The name and the account number, in that evidence and its certificate | So that everybody can check that it is the one we allowed | The same: 90 days, and then in the certificate | Stays for those 90 days, with the name, because it is the work of somebody else. Then the certificate goes as well |
| **The public record.** A day and a fingerprint for each result, not a name | So that nobody can change the past unnoticed | For ever | Stays. The random number that leads from your review to its fingerprint goes, and then nobody can find it |

## People of a project

These names are public at GitHub. The people need no account here.

| What | Why | Until when | If you delete your data |
| --- | --- | --- | --- |
| **Names in the file of a project.** Its maintainers, trusted people and invited people, with the account number behind each | To give each person only what the project allows | As long as the name stands there. A copy in a job: as long as the job. A copy in public evidence: as long as that | Stays, with the name. Take it out of the file at GitHub |
| **Who put the label on.** | So that each maintainer gets a fair share of the help, whatever the number of their projects | As long as the project is listed, and in each job as long as that | Stays, with the name |
| **Who helped a new project first.** Two numbers that nobody can turn back into accounts without our database | Until two people have finished something there, all new projects together get a small share of the help | Until the project is not new any more | Stays |

## People who never used this

| What | Why | Until when | If you delete your data |
| --- | --- | --- | --- |
| **Who wants to do an issue themselves.** The GitHub name of whoever wrote that under it, and since when | People go first, and no assistant starts there | Until we look at the issue again, 28 days at most | Stays, with the name, as at GitHub |
| **Whose comment ended the work of an assistant.** The account number, the project and the issue | So that nobody ends one after the other | 28 days | Stays as long |
| **Whose pull request is checked.** The name and account number of its author, and when the check began | So that nobody reviews their own pull request, and nobody uses up all the help | As long as the check and its report, 90 days. When it began without a label: 14 days | Stays, with the name, as at GitHub |

## Not about people

| What | Why | Until when | If you delete your data |
| --- | --- | --- | --- |
| **Projects.** The name, the account number of its owner, what its file allows, and its open issues and pull requests | To hand out work | As long as the project is listed | Stays. The name of a project has the name of its owner in it |
| **Issues.** The title, whether somebody can start, and if not, why | To hand out work | Until the next look. For which text of the issue a plan was written: for ever | Stays |
| **Reports about pull requests.** The title, the result, and the first objection | For the list of the maintainer | 90 days | Stays. If you were one of the reviewers, it says that the report does not count any more |
| **Projects that we found by their label.** | So that we do not read the same file every hour | A week | Stays. The name of a project has the name of its owner in it |
| **Files that took too long to read.** A fingerprint | So that one file cannot slow down everybody | 1 hour | Stays |
| **Numbers of requests.** Those of GitHub's messages, and one number of each request that changes something | So that nobody can send the same one twice | 7 days for GitHub's messages, about 2 minutes for the others | Stays for those minutes |
| **Switches and times of the board.** For example whether work is paused, which versions of the program have a hole, and when we last cleaned up | To run the board | For ever | Stays |

## Who can read it

- **Everybody** can read the public evidence, the list of projects, the reports, the plans and the public record.
- **The maintainer** of a project also reads what was meant only for them.
- **You** can read what is held about you: `invitedhands disconnect --export`. It leaves out what would tell you who somebody else is. It also leaves out names that stand in the file of a project, because everybody can read those there.
- **Whoever runs the board** can read everything in this list. So can Cloudflare, the company whose computers it runs on. It stores the data encrypted, but it holds the key.

We sell nothing, and give nothing to anybody else.

## Cloudflare: backups, logs and addresses

- **Where the database is.** In the European Union. Cloudflare promises that it [runs and stores its data only there](https://developers.cloudflare.com/durable-objects/reference/data-location/). That promise is about the database. Each request is answered by the computer of Cloudflare that is nearest to you, wherever that is, and passed on to the database from there.
- **Backups.** Cloudflare keeps earlier states of the database for 30 days, so that a mistake can be undone. We cannot delete a single thing in there. So what is deleted here can be brought back for up to 30 days, but only by whoever runs the board, and then for everybody at once. Our program for that deletes again whoever deleted their data since then. For it, it notes the numbers of these computers and of the accounts that were shut out, in a second database in the same place, until that is done. The documentation of Cloudflare does not say in which country these older states are.
- **Logs.** When something breaks, the board writes one line: which kind of request it was, how long it took, and the kind of the error. It has no name, no address and nothing of what was sent. Cloudflare keeps these lines for 7 days at most. Its own log of every request is switched off.
- **Your IP address.** Cloudflare sees it, like the server of every website, and [says what it does with it](https://www.cloudflare.com/privacypolicy/). The board uses it to slow down whoever asks too much, keeps it only in memory, and never writes it down.

## Public evidence says the hour, not the minute

It has names in it, and nobody has to know when exactly somebody's computer was on. This holds for the times that the board writes: in the evidence, in the certificate and in the public list. Each program writes its own times into what it signs, and the board cannot change them. As long as one of them names a minute, the evidence names the newest of them.

## If you cannot use that computer any more

Connect another computer with the same GitHub account. Then you can delete all of them from there: `invitedhands disconnect --everywhere`. A computer that asks nothing for a year is forgotten by itself. Whoever uses it again reads that it has to be connected once more.
