# Standard setup, version 1

These are the exact parts used when somebody contributes with the standard setup: the prompts, the answer formats, the
command line and tools of the agent, and the containers in which tests run. Names in braces are filled in for
each job.

Recipe digest: `sha256:4d0dec4a554fbd6b5b30ebe26f3ea5d226f45b4e68a3040bdef3d191fc129246`

## Check it yourself

- Each entry under `components` in `manifest.json` is the SHA-256 of the file with that name:
  `sha256sum prompts/implementer.md`
- The recipe digest is the SHA-256 of `manifest.json` itself, which is stored in canonical form without a final line
  break: `sha256sum manifest.json`
- To produce this folder again from the program: `node packages/companion/src/runner/recipe.ts recipes`

## What the digest does and does not prove

A result names the digest of the setup it was made with, and only results made with an approved setup count. **The
digest is self-reported.** It exposes honest mistakes, outdated versions and modified copies of the program. It cannot
prove which prompt really ran on somebody's computer, and a dishonest client can claim any digest.

The protection against a dishonest client is something else: other people review the same change independently. And
another person or the project itself runs the tests, where there are any.
