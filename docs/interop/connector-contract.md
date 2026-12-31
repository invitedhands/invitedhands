# What the assistant gets instead of tools

**Status:** built. The three functions are in `packages/interop/src/assistant/`, and `packages/companion/src/runner/functions/` starts Claude Code with them. In all tests, the test itself plays the assistant. No real one has done a job with them yet.

The assistant gets no tool with which it could reach anything but the public project. It runs on the volunteer's computer. The same functions can serve an AI app later.

Claude Code has tools of its own, `Read`, `Glob` and `Grep`. With them, we would have to rely on it to stay inside one folder. So it gets none of them, and instead three functions of our program, which know nothing but the public project.

Two rules for all three:

- **What we say to the assistant is a fixed text from the released program.** Words of strangers (an issue, a change, the text and the name of a file) stand in a block with the random number of this run, so that nobody can close it who does not know that number. An assistant sees one text, so a field of their own would not be enough. A file in which that number stands stops the job, because it cannot be there by accident.
- **An answer has at most 40,000 characters.** Claude Code [saves an answer of more than 50,000 to a file](https://code.claude.com/docs/en/mcp), which an assistant without tools could not open. We tried it: the assistant then gets the first 2 KB and a path with the name of the home folder.

## `next_job`

It answers with the whole job as one text: the role, the rules, the issue, the wishes of the maintainer and the change. Or it says that there is nothing to do.

**The first message to the assistant is always the same fixed sentence:** "Do one job: ask `next_job` for it and hand it in." Claude Code opens a file by itself when a message contains `@` and a path, so no text of a stranger may stand there. We tried it with Claude Code 2.1.358: in every user message it opens the file, also in a second one, and in the answer of a function it does nothing. So nothing that continues a job is ever a message.

**A long job comes in parts.** The change alone can have 256 KB. Each part begins with a fixed sentence such as "This is part 2 of 3", and the assistant asks for the others by their number. Where a cut falls inside a block, the block is closed and opened again in the next part. Asked twice for the same part, it gives the same text.

## `read_project`

One question at a time:

| Asks for | Gets |
| --- | --- |
| `side` (`before` or `after` the change) and `files`: up to 20 names, for a long file also the line to start `from` | The text with line numbers. For each file that cannot be shown one of `missing`, `not text`, `too large`, `gives orders to AI tools` |
| `side` and `folder` | The names in it, at most 1,000 |
| `side` and `find`: plain words, no pattern language, optionally only `below` one folder | Up to 100 places with their lines, how many files were searched and how many were left out |
| `side` and `name`: letters in the name of a file or of its folders, no pattern language, optionally only `below` one folder | The whole names, at most 1,000. Large and small letters count as the same |

- `from` says where to go on: with `files` the line of the first one, with `folder` and `name` the number of the first name.
- After 400 questions there are no more, and only an answer is taken.
- **There is no path on a disk.** `files` are looked up in a list in memory. A name that is not in the list is `missing`, whatever it looks like: `../`, `/etc/passwd`, `C:\`, a link.
- **What does not fit is said, with where to go on.** A line of a file is cut after 2,000 characters, and a line that was found after 300, so that one line of a minified file cannot fill the answer and hide the other places.
- **When the search did not cover everything, a fixed sentence says so,** so that the review can say it, too. On a computer it covers all files that are text and not larger than 2 MB.
- **Invisible characters are written out** as `\u{200b}`. The assistant would not notice them otherwise.
- Our program writes down which files were shown, and from which line to which.

## `hand_in`

Takes the answer, in the form that our reviewers use today: verdict, findings, the maintainer's checklist, a summary.

| Answer | When |
| --- | --- |
| `accepted` | The answer is complete. Nothing more to do |
| `missing` | A list of points, each with the place in the answer (`checklist 3`, `finding 2, path`) and one of our fixed sentences. At most twice |
| `closed` | After `accepted`, too late, after the third try, or when the job was stopped. One fixed sentence that does not say why |

**It works once.** After `accepted` every further call is `closed`. Otherwise an assistant that a stranger has tricked could replace a good answer.

**One more question after some reviews.** A change that went back is reviewed again by others. The reviewer first does the whole review, and nothing in the job says that there was an earlier version. Only when that review is handed in, the answer is not `accepted` but a second question (`second_look`): the serious problems that others had found, and what is different since. The reviewer answers with `hand_in` again and says for each problem whether it is `solved`, `not_solved` or `was_none`. This answer can add problems, and it takes nothing out of the review. One that is `not_solved` is an objection. From the review that the project's settings name, whoever objects also says how to go on (`next_step`). If the second answer never comes, the review stands, and a `pass` counts as `inconclusive`.

**What has to be there.** Each statement of the checklist has an answer with a note. The assistant has asked for every part of the job. For the verdict `pass`, it has seen every file that the change modifies: a file of up to 40,000 characters whole, and of a longer one every place that changed, with 100 lines around it. New and deleted files are already whole in the job. Whoever found a reason against the change need not read the rest. If the third try still has only such gaps, our program keeps the answer together with the list of gaps, and never counts it as a `pass`.

**What is refused.** This goes for everything that leaves the computer: the review, the summary of a change, new lines in files and **names of files**.

- something that looks like a secret, and invisible characters
- **the email address of the volunteer and their home folder. This ends the job at once,** and the assistant does not hear why, because a second try would show which disguise passes. Our program learns the reason (`private`), tells the person which project it was, and takes no more work from it. Claude Code tells the address to the assistant by itself. Our program is given both, keeps them in memory only, and also finds them without spaces and signs, with "at" and "dot" written out, backwards, and in base64, base32, hex and percent code, and as numbers of the signs. The name alone, without the rest of the address, is found in plain text only when it cannot be an ordinary word such as `support`
- any other email address, except those that are made for examples, such as `name@example.com`. A line of a file that moves may keep the one that stood in it
- an address on the web, or a folder of a computer, that did not stand in what the assistant was shown. **Whole, sign for sign:** when only the beginning had to agree, a stranger could write `https://evil.example/?d=` and leave the end open. An address is read as a browser reads it, so `http:evil.example` counts as well
- a path that is not in the project
- in an approval, anything about a file that the change does not touch. Approvals are public, and it could be a hole that is open today. A program that takes such remarks out of the approval and gives them only to the maintainer says so with `remarks_kept_apart`, and then they are welcome. An objection may name it, because its author has to learn what breaks in other files. Where everybody can read objections as well, the program that asked has to give such remarks only to the maintainer; ours does (`runner/aside.ts`)
- in an approval without that promise, a flaw that was there before, also when it stands in a file of the change. **Such a flaw does not stop a change, however serious it is, if two things hold:** the reviewer says so (`already_there`), and the place that they name fits to it. A new or a deleted file does not fit, nor a line that is altered, added or taken out, nor one up to ten lines away from it, nor a changed file without a line, nor no file at all. Then it stops the change like any other. `wasThereBefore` decides that, for our program as well, and `touches` is the part of it that looks at the place

An objection needs a serious reason: a finding that is `critical` or `high`, a "no" on the checklist, an earlier problem that is not solved, or a problem of the issue that does not exist. Something small is none. Without a reason it is asked for once, and then the review counts as `inconclusive`. Where the caller allows it (`may_change_its_mind`, in our program only for the correctness review), the second answer can also be a `pass`. A review that looks for harm never gets that second try. A serious finding without a file is asked for its place once, and stays an objection. **An objection does not disappear by handing in again.** When an answer objected and was refused, also for its form, a later `pass` counts as `inconclusive`. The same holds when a later answer names fewer critical or high findings than one before it, also when they were called old.

Only the place in the answer goes back, never the text. **It is a net with holes:** whoever invents a code that we do not know gets through. What really protects is that the assistant has nothing private in its hands except the address.

**Writing a change** uses the same function with a second form: a short summary, and for each file one of these:

| | |
| --- | --- |
| `edits` | Each with the exact `old` text, which has to occur once, and the `new` one. Only for a file that was shown completely |
| `text` | The whole text, only for a new file |
| `remove` | Only for a file that was shown completely |

A whole new text for an existing file is not taken. An assistant that types a long file again from memory loses lines, and one of them can be the check that matters. Our program puts the changeset together, so the assistant needs no tool for writing either. Reviews come first.

**An author can look at its own edits before the last word.** With `finished: false` the edits are laid over the project in memory, at most 10 times, and nothing is handed in. `read_project` then shows the result as `after`, and later edits refer to it.

- An edited file has to be read again before it is edited once more, because it is another text now.
- A step uses up none of the three tries. What is refused in a step is not laid over the project.
- **The net looks at all edits so far together, in every step.** The email address of the volunteer ends the job, also when its halves were written in two steps, stand in the names of two files, or are part of an edit that does not fit.
- An address on the web counts as known only when it stood in the project before the first step. Otherwise an assistant could write one into a file, read it, and then use it.
- A file that was removed in a step cannot be written anew. That would be the whole new text again.
- The change that leaves the computer is compared with the project itself, so steps that take each other back leave nothing behind. An author can take everything back and begin again.

**Splitting large work** (`plan`) has a third form: the plan, or a reason for having none. Our program reads the plan and looks for what makes it impossible, such as a part that waits for itself. The assistant hears it as a place and one of our sentences, for example "plan, parts 2, touches 3: Volunteers may not change this file." The sentences of `planProblems` do not go back, because they repeat names of files, and a stranger can choose those. All texts of a plan go through the same net as every other answer.

**A review of a plan** follows the rule for approvals without an exception: a remark names `plan.json`. The reviewer reads the code as well, and a remark about no file is how an open hole would get into something public.

## The same functions on both sides

They are plain functions without a disk, a network or a clock. Each side gives them a way to read:

```ts
interface ProjectView {
  /** All files at the fixed commit. Not complete when GitHub cuts the list of a huge project. */
  names(): Promise<{ names: readonly string[]; complete: boolean }>;
  /** Null when there is no such file. */
  read(path: string): Promise<Uint8Array | null>;
}
```

| | On a computer | In an AI app (not built) |
| --- | --- | --- |
| `read` comes from | Everything in memory, fetched once | One request to GitHub for each file, 50 at most |
| Search covers | All files | Files that were named, and says so |
| `next_job` gives | The job that our program fetched before the start | The next one that fits the person's yes |

`after` is `before` with the change laid over it, on both sides. Files that give orders to AI tools (`AGENT_FILES`) are left out on both sides.

## How Claude Code is started

- **Whoever answers the functions holds no login and no device key.** The process that Claude Code starts gets the project through a private way, never through the command line, which every program on the computer can read.
- [`--tools ""`](https://code.claude.com/docs/en/cli-reference) removes all tools of Claude Code itself and leaves those of servers named with `--mcp-config`. `--safe-mode` would also switch off those servers, so it is not used.
- **`--strict-mcp-config` has an exception.** Claude Code "can still load the built-in `claude-artifacts` server", with which it [publishes pages](https://code.claude.com/docs/en/artifacts). That would be a way out, so `CLAUDE_CODE_DISABLE_ARTIFACT=1` switches it off.
- Our program compares the list of tools at the start of the output with the three that it allows, and stops when there is another.
