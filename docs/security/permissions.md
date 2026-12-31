# Permissions, tokens and network addresses

Every right each part has, and why, as found in the code. The sandbox was tried with real containers on Linux. The code for macOS and Windows was read, not run there.

This page describes what runs today. Three parts are built and switched off, and each adds something. Two of them have a section of their own further down: [a maintainer's own AI](#a-maintainers-own-ai-do) and the updates. The third is work in the background, and the watch is on, for people who ask for it:

- **Work in the background** opens the pull request with the login of the program `gh` that is already on the computer, after a question of its own. After a second question it also opens finished changes that somebody else wrote and did not open within a day. Then the code of somebody else stands in the person's copy of the project, and the pull request says who wrote it. It adds one entry to the timer of the system, and a copy of our program in its own folder.
- **The watch** asks `api.github.com`, `raw.githubusercontent.com` and `registry.npmjs.org` for public data about the projects that the person helps. It sends no login, and nothing about the person.

**In one sentence:** our service cannot write to any project, and whatever goes up to GitHub from a computer goes with the login of the person who sits there, after their own yes. For `split`, a maintainer can let the program use the login of GitHub's own program `gh`, which we never see, or hand it a GitHub token for one time, which is never saved.

## Overview

| Part | Tokens and keys | May connect to | May write to |
| --- | --- | --- | --- |
| Maintainer's repository | none | – | – |
| Board | GitHub token **without permissions**, own signing key, optional webhook secret | `api.github.com`, and `raw.githubusercontent.com` once there is a public record | its own database |
| Keeper of the public record, a workflow in a repository of its own and in the copy of somebody outside. Not in use yet | the token of that workflow: `contents: write` and `issues: write`, only for the repository in which it runs | the board; a copy also `raw.githubusercontent.com` | new lines at the end of a file for each year, and an issue when something does not fit |
| Operator's tool | operator key | the board | the board's switches |
| Companion | device key | the board; others below, per command | its own folders |
| Local page (`open`), for maintainers | a one-time link, then a cookie for this page only. On Linux it also asks the system which user is calling | listens on `127.0.0.1`, on a random port, until it is closed | the companion's settings, and the policy file of the maintainer's own project, by the person's click |
| Guided setup (`policy init`) | none | nothing by itself; a public image registry after a question | one file in the maintainer's own project, after a question, and a form for issues as a second one after its own question. It neither commits nor pushes |
| Maintainer's own assistant, if asked for suggestions | **its own** login, never seen by us | its provider | nothing. It reads the project from memory, through our functions |
| Creating issues from a plan (`split`) | the login that `gh` holds, or a GitHub token that the maintainer types in for one use, only of the kind `github_pat_`, kept in memory. On the local page only on Linux | `api.github.com` | issues in the maintainer's own project, their place and order, and missing labels. Never the label that approves work |
| MCP server (`mcp`) | none of its own; uses the companion | nothing by itself; the companion's addresses after a yes | as the companion |
| Plugins | none | nothing | nothing. They read the project's `package.json` files and the companion's lists |
| Agent program | **its own** login, never seen by us | its provider | nothing of ours. With Claude Code the project is only in memory, and the program gets three functions of ours instead of files: take the job, read the project, hand in. What it handed in is kept in the job's log on this computer |
| Sandbox while tests run | none | **nothing** | memory only |
| Sandbox while packages install, and for a maintainer's `prepare` | none | **only our proxy**, which opens port 443 of the [package registries](#package-registries) and nothing else. Not the internet, not this computer, not the home network | memory. What `prepare` leaves is kept as one archive of at most 2 GB in the companion's temporary folder and never unpacked there |
| Sandbox for a maintainer's tests and checks | none | **nothing** | memory only |
| The proxy, a container with our own code | none | the package registries, port 443 | nothing |
| Submission, reading | none | `github.com`, anonymously | a temporary folder |
| Submission, sending | **the donor's own** Git login, used by Git | `github.com` | one new branch in the donor's fork |
| Opening the pull request | the donor's browser session | `github.com` | the pull request, by the person's click |
| Pull request checker | none, or an optional read-only token | `api.github.com`, the board | nothing |
| Interoperability layer | none, or the board's token | `api.github.com` | nothing |
| GitHub Action | the workflow's token: `contents: read`, `pull-requests: read` | `api.github.com`, the board, and `raw.githubusercontent.com` once there is a public record, without the token | nothing |
| Web pages for maintainers | none | the setup page: nothing. The list: only the service that gives out the page, for the public list and the previews of the project that is typed in, without cookies | nothing |

## Tokens and keys

| Secret | Where it is | What an attacker could do | If lost |
| --- | --- | --- | --- |
| Board's GitHub token | secret setting of the server | read public data in its name, use up its limit | delete it at GitHub, make a new one |
| Board's signing key | secret setting of the server | sign releases and certificates that our tools accept | stop releases, new key, tell every maintainer who pinned the old one. Old codes then need a list of former keys |
| The two keys for new versions | they do not exist yet. One will lie in a locked file on the publisher's computer, one on paper | with the first, and our GitHub account: sign a version that every computer takes after seven days | end the first with the one on paper, then make two new ones |
| Operator key | file on the operator's computer | block people and projects, end the access of a computer, switch everything off or on | replace the public key on the server |
| Webhook secret (optional) | server and GitHub settings | trigger extra checks of a project. Events are only a hint to look again | replace on both sides |
| Device key | file on the donor's computer, readable by that account only | vote and take tasks as that person | `disconnect`, then `connect` again |
| Login of `gh` for `split`, if the maintainer chooses it | in `gh`. We never see it and never ask for it | far more than this needs, often everything that the person may do. So every request is looked at before `gh` starts, and only this gets through: reading this one project, each issue of the plan once and word for word, their place and order, and the labels that they need. The label that approves work is only created, and never put on anything | `gh auth logout`, or in the settings at GitHub |
| Maintainer's token for `split` | in memory for one use, or in `INVITEDHANDS_GITHUB_TOKEN` if the person set it. The browser and Git do not get it | create and change issues in that project, or more if the person chose more rights | delete it at GitHub. The form that we open suggests that it ends after one day |
| Donor's Git login | the donor's Git credential store. Never read by us | everything that login allows | the donor's normal procedure |
| Agent login or provider key | the agent's own store. Never read, passed on or logged by us | use the donor's plan | at the provider |

**The board's token.** A fine-grained personal access token with public read access and *no* added permission, on a separate account that is a member of nothing. If someone adds a permission, nothing warns us. Checking at start that the token cannot do more is a cheap addition.

**The donor's Git login.** Git uses it only for the push. It is often much broader than we need, and GitHub offers nothing narrower for this purpose. Everything before the push runs without the person's Git settings and without a login.

## Network addresses by command

| When | Address | What is sent |
| --- | --- | --- |
| `connect` | board | GitHub name, public key, gist address. The board then asks GitHub how old the account is and which of its pull requests others merged, and keeps one date of that |
| `connect`, only if GitHub's own program `gh` is there | `api.github.com`, through `gh` and with the login that it holds. We never see that login | the question whose login it is. After a yes to the exact lines, one secret gist with these three lines |
| `work`, before the yes | board | kinds of help, chosen projects, available test types |
| `work`, after the yes | `github.com` | anonymous download |
| | agent's provider | issue text and project code, under the donor's account |
| | `docker.io` | our own images, by the container engine |
| | one of seven public image registries, only if the project brings its own image | download of the image named in the policy, by the container engine |
| | the [package registry](#package-registries) of a built-in test type | downloads of packages |
| | all package registries in the list, only for `prepare` | whatever the maintainer's command sends |
| | `registry.npmjs.org` and `example.com`, once before packages are fetched | a test that the first is reachable and the second is not |
| upload, after a second yes | board | verdict, findings, test numbers, change, times, agent and model as reported |
| `submit` | board, then `github.com` | the three confirmations; one branch with the author name and email the person chose |
| `check` | `api.github.com`, board, and `raw.githubusercontent.com` once there is a public record, always without a login | project, pull request number, verification code. If the person has set `INVITEDHANDS_GITHUB_TOKEN`, that token goes to GitHub, and never to the board |
| `discover --lookup` | `registry.npmjs.org`, `pypi.org` | package names shown beforehand |
| `discover --elsewhere`, after a yes | `api.github.com` | nothing about the person or their projects |
| `policy preview`; `inbox`; `ask`, after a yes to "Look now?" | `api.github.com` | the name of the project, its label for volunteers and the numbers of issues, without any login |
| `split`, only if the maintainer lets their assistant write the plan | the assistant's provider | the text of the issue and the files that it reads from the copy |
| `split`, after a yes to exactly this plan | `api.github.com`, with the maintainer's token or through `gh` | the titles and texts of the parts |
| `policy init`, only if the maintainer lets their assistant read the project | the assistant's provider | the files that it reads, from a copy of what Git knows, without files that look like secrets. Private code, too, if the project is private |
| `policy init`, only if the maintainer looks up an image | one of seven public image registries, and its address for anonymous access | name and version of the image |
| `projects`, `terms`, `inbox` | board | a request for the public list, or the name of one project |
| `ask` | `github.com`, in the person's browser | the text of the issue, in the link that fills in GitHub's form |
| | board | a request for the list of projects; the project's name only after a yes |
| `ask`, only if the maintainer lets their assistant write it | the assistant's provider | the maintainer's sentence and the files that it reads from the copy |
| `policy try` | that registry, and package registries if the tests need them | downloads for the container |
| everything else | none | |

There is no telemetry and no crash report. **Updates by themselves are built and switched off:** the program knows no key of a publisher yet, so it asks nobody about new versions. Once they are on, it asks `raw.githubusercontent.com` for the list of signed versions, at most once an hour, and our board for the same list, once a day or when GitHub is silent. Then it makes a new version on this computer from the public source at `github.com` and from `registry.npmjs.org`. It sends nothing about the person. Addresses are fixed in the code. An address found in an issue, a repository or an answer from an agent is never opened. One exception: the container image that a policy names, from the seven registries in the list below. What becomes public is listed in the [privacy guide](../guides/privacy.md).

## Files

| Part | Reads | Writes | Never |
| --- | --- | --- | --- |
| Companion | its own folders; dependency files in the folder where `discover` is run | its own folders, a temporary folder | SSH keys, browser data, credential stores, other repositories |
| Agent | the project without agent settings, from memory and only through our functions | nothing. What it hands in is a text that our program checks | any file or command of this computer, also when a person is there (see note) |
| Guided setup | files that Git knows in the maintainer's own project | the policy file there, and the form for issues if there is none yet. Never through a link | untracked files, `.env`, keys |
| Sandbox | a throwaway copy inside the container | the same copy, in memory | home folder, Docker socket, SSH agent, clipboard |
| Submission | nothing outside its temporary folder | the same folder | hooks, filters and symlinks of the project: no checkout takes place |

**Note on the agent.** It runs as the donor's user, because it must find its own login. It starts in an empty folder and gets none of its own tools, only three functions of ours. Our program reads its list of tools before the first answer, and ends it when there is one too many. That is a lock of the agent program and not of the operating system: if that program has a flaw, it can read whatever the donor can. A person who is there looks at the result before it is uploaded. In the background nobody does.

### A maintainer's own AI (`do`)

It is built and switched off. When it is on, and only for a project for which the maintainer said yes:

- **Reads** the project, its issues and pull requests at `api.github.com`, and the code at `github.com`. With the login of GitHub's program `gh` only after a yes of its own. Our program never sees that login. Our noticeboard is not asked.
- **Writes at GitHub** only after somebody has seen the whole change and said yes to exactly that: one new branch `invitedhands/…` and one pull request in this project. It never merges, never releases, and never changes a branch or tag that is there.
- **Writes on this computer** the jobs, the changes that wait and the last commit of the main branch, in its own folder. `uninstall` takes them along.
- **The AI** gets the text of the issue, and reads the project from memory, through our functions. It has no command, no network and no other file.

### The program that signs new versions

Only for whoever publishes this program. It is a copy of its own, next to the locked key and the list of what was signed. This folder is `invitedhands-publisher` on a USB stick, which `keys` recommends, or `~/.invitedhands-publisher` on the computer.

- **Reads** the key, the list `versions.json` in the folder where it is started, and at GitHub the list and our source. To offer a stick, and to find its own folder there, it also reads the names and sizes of the drives that are plugged in, and nothing else on them.
- **Writes** that list, the finished package and its own new version, the last one only after a yes.
- **Sends** only the public lines that end a version or a key, to our board once there is one. It publishes nothing and starts no other program.

## Sandbox settings

No network, read-only root, all Linux capabilities dropped, no new privileges, user 65534, no volume from the host, images fixed by digest, no logs kept by the engine, everything deleted afterwards. A maintainer's commands get 2 processors, 4 GB of memory, 1,024 processes, 3 GB for the project and 1 GB for `/tmp`. Folders for which an image wants its own storage get 64 MB of memory each.

Each command runs in a container of its own on a fresh copy, and the engine is asked for the exit code. Every container and network carries the label `dev.invitedhands.sandbox=1` and the time after which it can be removed.

**What stays on the computer:** nothing, unless the person chose in `setup` to keep the images, or a container of theirs still uses one. An image that they had before stays theirs. Above 2 GB the person is asked first. Nothing above 6 GB is downloaded, one image may take at most 25 GB on the disk, and 5 GB always stay free. An image may have at most a million files, and room for 100,000 more always stays free.

A container shares the kernel with the computer; that is acceptable only while a person starts each job. In the background tests need gVisor or a virtual machine, and only our own images.

### Package registries

Packages are fetched in a network of its own, in which only our proxy can be reached. The proxy looks up the name, refuses private addresses, connects to exactly the address it checked, and compares the name in the encrypted connection's first message. All downloads of a job together end at 4 GB. Before it is used, the network is measured. If the measurement fails, nothing is fetched.

| Language | Hosts |
| --- | --- |
| JavaScript | `registry.npmjs.org` |
| Python | `pypi.org`, `files.pythonhosted.org` |
| Rust | `index.crates.io`, `static.crates.io` |
| Go | `proxy.golang.org`, `sum.golang.org` |
| Java | `repo.maven.apache.org`, `repo1.maven.org` |
| Ruby | `rubygems.org`, `index.rubygems.org` |
| PHP | `repo.packagist.org` |
| .NET | `api.nuget.org` |
| Elixir | `repo.hex.pm`, `builds.hex.pm` |

Built-in test types may use only the hosts of their own language, and no install scripts run. `prepare` may use all of them, and there scripts do run. **Some of these hosts also accept uploads,** and the proxy cannot see the difference. So code in `prepare` can send out what is in the container: the project, which is public, and nothing of the volunteer's except their network address.

## What a maintainer's policy can and cannot cause

A policy file can now name an image and commands. This is the most power that a stranger has over a volunteer's computer, so it is listed on its own.

| A policy can | A policy cannot |
| --- | --- |
| choose an image from `docker.io`, `ghcr.io`, `quay.io`, `gcr.io`, `mcr.microsoft.com`, `public.ecr.aws` or `registry.gitlab.com`, with a digest | name another host, a private registry, an image without digest, or options for the container |
| run up to 5 commands to prepare, 10 tests and 10 checks inside the container | run anything outside the container, or see the home folder, logins or the local network |
| reach the public package registries during `prepare`, also to upload | reach any network while tests and checks run |
| give agents instructions and reviewers a checklist | give an agent more tools, folders or addresses, or take a statement or check away from reviewers |
| ask for up to 30 minutes for all tests and checks once through. They run up to three times, and `prepare` may take as long again, so about two hours at most | start without the volunteer's yes, or go beyond the volunteer's own limit |
| take some gigabytes on the disk with a large image, within the limits above | write anywhere else on the computer |
| ask volunteers for a plan how to split large work (the board does not hand out this work yet) | have issues created by us. The maintainer does that with their own login or a token for one use |

Both sides were tried: the left in the policy reader, the right with hostile commands and images in real containers.

## What we never ask for

An app or membership in a maintainer's organisation. A token with `repo` or `public_repo`. A provider key or plan login. A classic GitHub token (`ghp_…`), which can do nearly everything. Access to private repositories. The right to comment, label, approve, merge or run workflows.

**The GitHub Action** needs `contents: read` and `pull-requests: read`. It does not check out or run any code of the pull request.

## When this list must change

Any new token, permission, address or folder needs a change to this file in the same pull request, with the reason. A reviewer should refuse a pull request that adds one without it.
