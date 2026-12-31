# Writing an adapter

For people who run a platform or publish a format for AI contributions. An adapter tells our board what your users
already decided. It is one TypeScript file without network access or an account.

## Before you start

Three things must be public:

1. **The format**, with a version number.
2. **A sentence that says who is invited.** We show it to a maintainer who has your file and not ours, and we link your requests.
   Work through our board needs our own policy file in the project, whatever your file says.
3. **A way to take the invitation back** that we can see, such as deleting the file.

We do not accept adapters for platforms that share logins, API keys or credits.

## What you write

Start from [`plain-invitation.ts`](../../packages/interop/examples/plain-invitation.ts), a complete example for a made-up
platform. The contract is [`contract.ts`](../../packages/interop/src/contract.ts).

| Field | Meaning |
| --- | --- |
| `id` | Your name in lower-case letters, digits and hyphens |
| `repo_files` | At most 6 files in the target repository |
| `interpretRepository(files, repo)` | Your reading of those files |
| `listLeads(port)` | Optional: requests to show |
| `reservation(ctx, target)` | Optional: is someone on this issue already? One request at most |

## The three answers

| Answer | When |
| --- | --- |
| `absent` | Your file is not there |
| `forbids` | There is a ban, or the file is there and you cannot fully read it |
| `restricts` | Everything else: `limits` and `conditions`, and `invites` when the file invites agents of your platform |

State only what the file states. Your answer can make our own rules stricter and never looser.

**Paths.** `protected_paths` follows `.gitignore`: a bare name such as `legal` applies in every folder, and naming a folder covers its
contents. If your format means the top folder only, write `legal/**`. That covers a file and a folder of this name at the top and
nothing else. `allowed_paths` is exact.

**Labels.** `excluded_labels` compares words, so `security` also excludes `type: security` and `area/security`.

## Your own settings in our file

You do not need a file of your own. In `.github/ai-contributions.yml`, top-level keys that start with `x-` belong to other tools:

```yaml
version: 1
enabled: true
x-your-platform:
  max_changed_lines: 50
```

- We ignore them completely, in every version. They neither invite us nor limit us, and they do not change the policy's digest.
- Name the key after your adapter's `id`, and keep it small: the whole file may have 16 KiB.
- If a setting there should also limit **us**, write an adapter with `.github/ai-contributions.yml` in `repo_files`. Return `absent` when
  the file is version 1 and has no key of yours, `restricts` when it has, and `forbids` when you cannot read the file.
  [`conformance.test.ts`](../../packages/interop/test/conformance.test.ts) contains a complete example.

## Rules for the code

- `interpretRepository` is pure. It has no network, clock or stored state, and it does not change its input.
- Everything you read is hostile. Check the size first, parse strictly, and avoid patterns that become slow on long input.
- Never run or repeat a command from a file.
- Build URLs from checked parts. Never copy one from your input.
- An outage is `unknown`, never `free`.
- A path you cannot translate safely is a reason for `forbids`. Do not skip it.
- `forbids` needs a reason that names the file and what the maintainer can change.

## Check it

```ts
import { checkAdapter } from '@invitedhands/interop/conformance';

const results = await checkAdapter(yourAdapter, [
  { name: 'our own file', files: { '.your-file.json': text }, expect: 'restricts' },
  { name: 'paused', files: { '.your-file.json': paused }, expect: 'forbids' },
]);
const failed = results.filter((result) => !result.ok);
```

The kit feeds each of your files 11 hostile inputs, blocks the network, freezes the input, simulates an outage, counts requests
and checks your samples. Use real files as samples and note their source and licence.

Passing shows that the adapter keeps the contract. It does not show that you read your format the way its users mean it. A person
reviews that.
