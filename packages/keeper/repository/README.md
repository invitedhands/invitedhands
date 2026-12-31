# The public record of InvitedHands

InvitedHands lets people give the work of their AI to open-source projects. A noticeboard hands out that work. This record makes sure that whoever runs the noticeboard cannot change afterwards what happened there, without everybody seeing it.

- **There is one line for each day,** also when nothing happened. One file holds a year.
- **Each line holds the fingerprint of the line before it.** Whoever changes an old day has to change every day after it.
- **The noticeboard signs each line.** Two different lines for one day are a proof that everybody can check.
- **No line names a person or a project,** and none says how much happened.

A small program in this repository asks the noticeboard for new lines twice a day. It adds them at the end, and it never changes or deletes an old one. The programs of the volunteers read the record here, and not at the noticeboard.

## Keep a copy

Whoever owns this repository could delete it. So the record is worth most when somebody who has nothing to do with the project keeps a copy in their own account. It costs nothing, and it takes about two minutes:

1. At the top of this page, press **Use this template**, then **Create a new repository**. Give it any name, leave it on **Public**, and press **Create repository**.
2. In your new repository, open **Actions**, choose **keep** on the left, and press **Run workflow**. A green tick appears after about a minute. That is all.

Please do not press "Fork". GitHub leaves the timer off in a fork, and one wrong button there replaces your lines with ours.

**From then on you do nothing.** No updates, no passwords, no keys. Your copy asks the noticeboard itself, and it also compares itself with the first repository. Nobody but you can change it, and we cannot either. Everybody can see that it is yours.

**When it turns red,** GitHub writes to you, and an issue in your repository says what happened. Close the issue when you have read it. Then it is quiet again, unless something has to be repaired. If nothing has changed after 90 days, it tells you once more. In most cases there is nothing else to do:

| The issue says | What it means | What you do |
| --- | --- | --- |
| Two signed lines do not fit together | Somebody changed the past, and your copy has the proof | Nothing. Leave everything as it is |
| A line is not in the first repository any more | It was deleted there, and your copy still has it | Nothing. Leave everything as it is |
| The record does not go on after a line | The noticeboard sent something wrong. It can be a mistake | Nothing |
| The noticeboard signs with another key | There is a new key, or somebody else answers in its place | Read what the project says about a new key. The issue names the one file to change |
| Some lines do not count any more | After a new key, other lines came for days that you had already. Either a thief had written yours, or the past was changed | Read what the project says about it. The issue shows both lines. Leave everything as it is |
| A file cannot be read any more | Somebody changed it in your repository | Put back what stood there before. The issue says how |

One more issue can appear without anything turning red: the record has stopped. You do nothing there either. If it turns red without an issue, press **Run workflow** once more.

**Anybody can write an issue in your repository.** Ours are from `github-actions`, and nobody else can use that name. So never change `settings.json` because of an issue or a comment from somebody else, whatever its title says. The right key also stands in the newest version of our program.

**After 60 days without a new line** GitHub switches the timer off and tells you. One press on **Enable workflow** starts it again.

**You can stop at any time.** Please tell the project before you do, so that somebody else can take over.
