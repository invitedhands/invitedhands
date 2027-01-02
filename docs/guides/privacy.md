# What leaves your computer

In short:

- When you do a job, the task and the project's code go to the provider of your AI assistant, under your own account.
- When you agree to send the result, it goes to the noticeboard. If your work is used, your GitHub name and what you did become public.
- You approve every job before it starts, and see its result before it is sent. With `finish`, in your own project, one yes covers both.
- If you allow your computer to look for unusual versions by itself, it asks GitHub and npm about once an hour.
- There is no tracking and no crash report.

The [table](#which-command-sends-what) lists every request. What the noticeboard then keeps, why, and until when is on [a page of its own](what-the-board-keeps.md). The [most important of it](#what-the-noticeboard-keeps) is below.

Three words that come up often:

- The **noticeboard**, or board for short, is the server that hands out the work.
- Your **assistant** is the AI program that does the work on your computer, such as Claude Code or Codex. What it reads goes to the company behind it, called its provider here. An assistant that may run every command without asking, or a folder that you told it to trust, can also say yes here in your name.
- An **image** is a download in which a project's tests can run. Docker or Podman gets it from a public website, called a registry. You only need this if you choose to run tests.

Every server you contact sees your IP address, as with any website. Requests carry the name of this program or `node`, the same for everybody.

## Who runs the noticeboard

The Invited Hands team runs the public noticeboard of this project (`https://board.invitedhands.org`). You can write to the team at contact@invitedhands.org. Somebody else can run a noticeboard of their own, and then they are responsible for it.

## Which command sends what

| Command | Goes to | What is sent |
| --- | --- | --- |
| `setup` until you connect, `stop`, `resume`, `history`, `reminders`, `read-in-chat`, `assistants` | nobody | nothing |
| `status` | the board, once you are connected | the questions whether it still knows your computer and what became of the changes that you wrote or checked, signed by your computer |
| | api.github.com, if a change of yours is in your copy of a project | the name of the project and your GitHub name, to find your pull request. No token |
| | api.github.com, for 90 days after you objected to a change | the name of the project, at most once a day, to see whether that change was uploaded all the same. No token and nothing about you. `work` does the same |
| `doctor` | the board, if you allowed that | a question whether it works, without anything about you. Once you are connected, also whether it still knows your computer, signed by your computer. With `--offline`, nothing |
| `doctor --sandbox` | Docker Hub, registry.npmjs.org | only for people who run tests: the download of a small image, if it is not here yet, and one connection that measures whether tests can reach only what they should. Nothing about you or your projects |
| `schedule`, `schedule on`, `schedule off` | nobody | nothing. This version cannot start jobs by itself yet |
| `discover` | the board, if you set one up | a request for the whole list of projects. The comparison happens on your computer, so the board does not learn what you use |
| `discover --elsewhere` | api.github.com | a request for the public list of requests on Antipode, after you agree, at most once in ten minutes. Nothing about you or your projects, and no token |
| `discover --lookup` | registry.npmjs.org, pypi.org | the package names shown to you, one request each, after you agree. No versions, no files |
| `projects list`, `terms` | the board | a request for the whole list |
| `projects register` | the board | the name of that repository. If you are connected, signed by your computer. Otherwise without anything about you |
| | api.github.com | only if the board finds no policy: a look at the names of the files in your project, to say whether yours has another name. No token |
| `connect`, also at the end of `setup` | the board | your GitHub name, the public key of this computer and the address of your gist, a small text at GitHub that shows that the name is yours. The board then asks GitHub how old your account is, and looks once at its public pull requests, to see whether changes of yours were merged in other projects before. It keeps only since when it knows you, not which projects these were |
| | api.github.com | the address of your gist, to see whether its text is right before the board is asked. No token |
| `connect`, if GitHub's own program `gh` is on your computer | api.github.com | through `gh`: a question which name it is signed in with. Only after your yes to the exact text, the three lines of the gist. `gh` adds its own login, and we never see it |
| `work`, before you say yes | the board | the kinds of help you chose, that you can make a final check if you review changes for projects you chose, that your week is full and you only want checks that your own projects give to you, up to 20 names of projects you chose, and first of those whose file you saved on this computer when it names people for a check, which company your assistant is from, and which kinds of tests this computer can run, if you chose to run tests |
| | the board, if there is no job for you and no reason for that | a request for the whole list of projects, to say whether they wait for another kind of help than you chose. Without anything about you |
| | api.github.com | the offered project and issue, to compare what the board says about them with GitHub. No token |
| | Docker Hub, registry.npmjs.org | the same as with `doctor --sandbox`, only if you chose to run tests |
| `work`, after you say yes | github.com | a download of the public project |
| | your assistant's provider | the task, the issue text and project code. This is under your own account and your provider's terms. Claude Code adds by itself what it always sends: numbers for your account, your computer and the conversation, and with a plan also the mail address of your Claude account. We refuse an answer that contains that address. It starts in an empty folder, without your own folders and settings for AI |
| | Docker Hub, npm or PyPI | downloads for the tests of that project, only if you chose to run tests |
| `work`, after you agree to send the result | the board | the result exactly as you can view it first: verdict, summary, findings, test numbers, the names of the assistant and its model, start and end time, how much of the job your assistant saw, how many other files it opened, how often it searched and had to correct its answer, the fingerprint of the log that stays with you, and your change if you wrote one |
| `submit` | the board | a request to open the pull request, and later its number. Your three statements only where the project wants a person |
| | api.github.com | your GitHub name and the name of the project, to find your copy of it and your pull request. No token |
| | github.com | one branch in your own copy of the project (a fork). Its commit carries your GitHub name and the address that GitHub gives everybody for this, which leads to no mailbox. If you sign, it carries the name and the email address that you choose. Git signs in for you, as it always does |
| `policy init`, `policy check`, `verify` | nobody | nothing, unless you choose one of the next two |
| `policy init`, when a project that only wanted previews now wants pull requests | the board | the name of your project, to say how many finished previews end with that |
| `policy init`, if you let your AI read the project | your assistant's provider | the files it reads, from a copy of what Git knows. If your project is not public, that includes private code. This is under your own account and your provider's terms, and you agree first |
| `policy init`, if you look up the exact version of an image | the public registry of that image | the name of the image |
| `ask` | github.com | nothing by itself. It opens GitHub's form for a new issue in your browser. The link contains your text, so GitHub gets it when the form opens. Until then, other users of the same computer can see the link in the list of running programs |
| | the board, if your computer knows one | a request for the whole list of projects, to see whether yours is on it. The name of your project only after you agree to add it |
| | api.github.com, if you choose "Look now" at the end | the same as with `inbox` |
| `ask`, if you let your AI write it down | your assistant's provider | your sentence, and the files it reads from a copy of your project. This is under your own account and your provider's terms, and you agree first |
| `split`, to read the goal | api.github.com | the name of the project and the number of the issue. No token |
| | the board | the same, to ask whether volunteers suggested a plan. No account and nothing about you |
| `split`, if you let your AI suggest the parts | your assistant's provider | the text of the issue, and the files it reads from a copy of your project. This is under your own account and your provider's terms, and you agree first |
| `split`, if you create the issues all at once with the login of GitHub's own program `gh` | api.github.com | through `gh`, and only after you chose it: whose login it is, and what everybody with your rights can read about the project and the issue. After your yes to the titles, the project and the account: the issues as you read them, their order, and the labels for your approval and for the kinds of work if the project does not have them yet. Nothing else is done with this login |
| the same with a token | api.github.com | the same, and the token that you give for this one time. It goes nowhere else, is kept in memory, never saved and never given to an assistant. Delete it at GitHub afterwards |
| `split`, if you create them one by one | github.com | nothing by itself. It opens GitHub's form in your browser, with the text in the link, as with `ask` |
| `inbox` | the board | the name of the project. No account and nothing about you |
| | api.github.com | the name of the project, to read your policy, the issues and pull requests with your labels, and who wants to do an issue. So you learn why nobody can start, also when no volunteer has looked yet. No token |
| `inbox`, on a connected computer | the board | also the name of the project once more, signed by your computer, to ask for private notes of reviewers. Only maintainers may read them, so the board asks GitHub whether your account may approve work there |
| `finish` | the same as `work` | the same as `work`, for the open checks of one change in your own project. After your one yes, each result goes out without being shown to you first. If a result holds words that look private, it is not sent like that |
| `do` | api.github.com, github.com | the name of your project and its issues, and after your yes one branch and pull request in it (through `gh` or Git). Never the noticeboard |
| | your assistant's provider | the task, the issue text and the files of your project, under your own account and your provider's terms |
| `answer` | the board | the name of your project and the number of the issue, signed by your computer, to read the last version and what reviewers found. The board asks GitHub whether you may decide there. After you choose, also your choice. If you explain something, or say that the test is right, that is public for good, with your GitHub name: in the pull request and in the evidence behind its verification code |
| | api.github.com | the name of the project, to show you the test and the issue next to each other. No token |
| `cra` | api.github.com | the name of the project, to ask what everybody can see there: what kind of account it has, whether private reports are switched on, and its newest release. No token and nothing about you. Your answers stay on this computer. They are not in your project and in no list that a program or an assistant can read |
| `policy try` | the public registry of the image, and the public websites for packages if your tests need any | downloads for your tests |
| `policy preview` | api.github.com | the name of the project |
| `check` | api.github.com, the board | the pull request link's repository and number, and the verification code found in it |
| `disconnect`, and `uninstall` if you agree to it there | the board | a request to delete this computer and what is saved about it. `disconnect` first asks how many other computers you connected, and deletes them too if you want that |
| `open` | nobody by itself | the page talks only to this program on your computer. Its buttons do the same as the commands above and send the same. |
| `status`, each start of a job, and "How is my volunteer work going?" | raw.githubusercontent.com | a request for the public list of our versions, at most once an hour, so that a version with a hole can be stopped. No token and nothing about you |
| The warning about unusual versions | api.github.com, raw.githubusercontent.com, registry.npmjs.org | the names of the projects that you help and of their packages, about once an hour, to see what everybody can see there. No token and nothing about you |
| `mcp` | your assistant's provider | what your assistant asks for: your settings, projects, the list of past jobs, what you chose when it asked you, and how a job ended. If you ask it to set up your own project, also what is in that project. Not what an assistant wrote about a change |
| | the board and api.github.com | the same requests as the commands above, for what you ask your assistant to do. What needs your yes there needs it here as well |

**Watching projects, only after you asked for it.** Your computer looks at public data of GitHub and npm about these projects, without a login and without AI. If you allow that as well, it does so once an hour by itself. Our noticeboard never gets the list of these projects.

**The public record, once a day.** So that nobody has to trust whoever runs our noticeboard, it writes one signed line a day into a public file at GitHub. While you are connected, your computer reads that file once a day, without a login, and GitHub does not tell the board who reads it. It keeps these lines and a receipt for each result that you send, and asks the board to show that your result is in the line of its day. Each result names the newest line that your computer has seen, and that is public. So does the commit of a finished change. When a commit names such a line, `check` reads the file as well, to see that the line is still there. If the board ever signs two different versions, your computer stops and tells you. If anything else does not fit, it only says so. `invitedhands disconnect` deletes all of it here, except those two versions, if there ever were two. They are the proof and hold nothing about you. `uninstall` removes them too.

The page of `open` is reachable only from this computer, and its address works once. On Linux, other users of the same computer are refused even if they see that address, because the system tells us who is connecting. If it cannot tell, for example when your browser runs outside of a container, the page refuses too, and the commands in your terminal do the same. macOS and Windows have no such check. There, only the address protects the page. On macOS other users cannot see it. On Windows, an administrator can.

The [plugin for Claude Code](../../packages/plugins/README.md) sends nothing by itself. After an install it compares the new package with a list on your computer, and may give your assistant one line that names the package and the project. When a conversation begins, it reads your settings, your list of jobs and what became of them on this computer, and shows you one line at most once a month, or once when the program waits for you. It keeps only the month and the day of these lines. If your computer helps by itself, it notes the last day on which you opened your assistant or typed a command. That stays here.

The page where maintainers make their file (`packages/web`) loads nothing from elsewhere and sends nothing. If you use its GitHub link, the link contains the file you made. The page with the [list of a maintainer](maintainers.md#see-what-waits-for-you) asks the noticeboard for the public list of the project that you name, and nobody else. It needs no account, sets no cookies and saves nothing.

## What is public

If your work is used for a pull request, or you checked one that already existed, its evidence is public: your GitHub name, your part, verdict, findings, the assistant and model as reported, times, the few counts about how it worked, and the fingerprint of the log, but not the log. `setup` asks you about this. The evidence also has the number of your account at GitHub and the address of your gist, so that everybody can check at GitHub that it was you. GitHub also shows since when you have your account. No search finds the gist, but everybody who has the address can read it. Pull requests, commits and forks on GitHub are public as well.

## What is never sent

- Passwords, API keys and logins of your assistant, GitHub, npm or anything else. Your assistant uses its own login by itself. There are two exceptions, each only when you type or set a GitHub token yourself: `split` and `check`. We never see the login of GitHub's own program `gh` either. It tells us its GitHub name, and does everything else only after your yes.
- Private package names. Entries that are private, use a private registry, or point to a file, a folder or a Git address are skipped and named in the output. Names that a lockfile does not prove to be public are never looked up unless you type them yourself.
- Your package files, your folders and your other repositories.
- The log of a job. It stays on your computer, at the place shown after the job.
- What you decide about a project's licence terms.

## What the noticeboard keeps

- **Your account:** the public key of each computer, your GitHub name and account number, and the address of your gist. Until you delete it, or until that computer has asked nothing for a year.
- **Your work:** 7 days after it ends without a pull request, 90 days with one. If a pull request was allowed and we never heard of it, also 90 days, because there could be one.
- **After those 90 days** only a small signed certificate stays, so that the pull request does not look forged. It names who wrote the change and who opened it. It goes when that person deletes their data.
- **Who did what for whom** stays only as long as it is needed so that nobody reviews their own work, or the same person all the time.
- **The public list of a project** shows for which issues a change is on its way. It does not say whose.
- **Error logs** have no names, no addresses and nothing of what you sent. They exist only for failures, for 7 days at most. Apart from them, the database keeps a short record of what your computer did, with its number, for 180 days.
- **Where:** the database of the noticeboard is [in the European Union](https://developers.cloudflare.com/durable-objects/reference/data-location/). Your requests are answered by the computer of Cloudflare that is nearest to you, wherever that is.
- **Backups:** Cloudflare, where the noticeboard runs, keeps older states of the database for 30 days. What you delete goes from the noticeboard at once, except for [a few things that stay for a time](#see-it-and-delete-it), and from the backups after 30 days. If we ever have to bring back an older state, our program deletes it again.

The [complete list](what-the-board-keeps.md) has every single thing, the reason for it, who can read it, and what stays for a time when you delete your data. A test fails when something is kept that is not on it.

## What is saved on your computer

Settings and the key of this computer are in the configuration folder, the history and job logs in the state folder. Other accounts on this computer cannot read them. Its administrator can. `invitedhands uninstall` lists every file with its path before removing it.

If `gh` created your gist and connecting then failed, your GitHub name and the address of the gist are kept with the key, so that no second gist is made. `invitedhands disconnect` deletes them. If your account cannot take part yet, we keep nothing of the try.

The words that were sent for a job are kept there as well, so that you can read them again: `invitedhands history --sent 1`. `invitedhands history --log 1` shows the log of the job.

The copy of the project is only in memory, and gone after the job, except for what the log of the job quotes. If you run tests, the downloads for them are in a temporary folder, and so is what a project makes before its tests. Both are removed after the job, unless you chose in `setup` to keep the downloads. When a job was cut off, for example by a power failure, the next command removes what it left. Downloads for tests can only be removed while Docker or Podman is running. The log of a job stays for a year if its fingerprint was signed with the result, because a mistake is often found only months later. Every other log is deleted after 30 days. An image that you use yourself always stays.

A plan that you are splitting is kept in the state folder until its issues are created or you throw it away. The token is not in it.

| System | Configuration | State |
| --- | --- | --- |
| Linux | `~/.config/invitedhands` | `~/.local/state/invitedhands` |
| macOS | `~/Library/Application Support/invitedhands` | the folder `State` inside it |
| Windows | `%LOCALAPPDATA%\invitedhands` | the folder `State` inside it |

## See it and delete it

- `invitedhands disconnect --export` shows what the board holds about your computer.
- `invitedhands disconnect` deletes it there, then removes the key here. A few things stay for a time, and [the list](what-the-board-keeps.md) says which: for example why somebody gave a job back, 90 days.
- `invitedhands disconnect --everywhere` does the same for every computer that you connected with your account, also one that you lost.
- What belongs to your account goes when you delete the last computer of it: since when the board knows you, and where you helped while you were new. The public evidence of a change says how many of its accounts are new, but not which.
- When a change goes back, the board keeps who wrote each version until there is a pull request or the work ends, also when it starts over. If you delete your data before that, only your account number stays on that list, or you could come back and review your own version. If something of yours was in the last version, the next one begins from the project's own code. The export holds only your own versions.
- If others are reviewing a change of yours when you delete your data, the board keeps your account number for 30 days and gives you nothing to write in that time. Otherwise somebody could leave whenever a reviewer objects, and begin again.
- `invitedhands history --delete` shows what would go, asks, and deletes the list of jobs on this computer, the texts that were sent and the logs. In a script, add `--yes`. The times of the last seven days stay, without project names, so that your weekly limit still holds.

Deleting does not change what is already on GitHub.
