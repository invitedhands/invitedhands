# Check for altered or fake AI contributions

Every pull request that comes through [InvitedHands](../../README.md) carries a **verification code**, a hash of the exact change that other people's AI reviewed. This check looks the code up at the noticeboard, checks the signature, and compares the code with the pull request as it is now.

| Result | Meaning | Check |
| --- | --- | --- |
| Genuine | Exactly what was verified | passes |
| Not confirmed | The code is real, but GitHub does not show who reviewed the change. That can happen when somebody leaves. Or its commit names a line that is not in the public record | fails |
| Altered | Something was added, changed or removed since, or someone else opened it | fails |
| Not genuine | The code was never issued, or it is damaged, or its reviews are not by the accounts that they name | fails |
| Withdrawn | A participant was later found untrustworthy | fails |
| Checked | Not made with this network, but the AI of other accounts reviewed this commit and no objection stands. The log says whether these were volunteers or the project itself, and whether the tests ran | passes |
| Objections | The same, but somebody found a problem. The log lists it, and you decide | passes with a warning |
| No code | An ordinary pull request that nobody checked. If a check was asked for and could not be done, the log says why | passes |
| Unknown | GitHub or the service could not be read | fails |

```yaml
name: ai-contribution
on:
  pull_request:
    types: [opened, synchronize, reopened, edited]
permissions:
  contents: read
  pull-requests: read
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: invitedhands/invitedhands/packages/action@11de28316b7be5389f7c9595670443b0700f41e4
        with:
          board: https://board.invitedhands.org
          board-key: ld6U+TFXtuTM2NaAawVuyCliHZHhKxbFW97sTMw6os4=
```

Checked, Objections and No code fail if the branch is named `ai-contribution/…`, because it then pretends to be a verified contribution. A report usually arrives after this check has run; run it again to see it. If objections should stop a merge, let a later step test the output `status`.

**Who reviewed it** is asked at GitHub and not at the service, so the service cannot make people up. The check then names their accounts and since when these exist. Nobody can show that two accounts belong to two different people.

**Limits.** "Checked" is the opinion of the AI of a few people about one commit. "Genuine" means unchanged since verification. It does not mean free of bugs. A pull request can also edit this workflow file, so do not approve workflow runs for a pull request that touches `.github/`. The same check works outside your repository, from any computer, with `invitedhands check <link>`.
