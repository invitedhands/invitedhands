# The keeper of the public record

`repository/` is everything that lies in the public repository of the record. Somebody outside gets the same files for their copy, through the button "Use this template". What the program does, and what the keeper of a copy has to know, stands in [its README](repository/README.md).

`npm run build:action` makes `repository/.github/keeper/index.mjs` out of `index.ts` and `src/`. Nothing is downloaded when it runs.

## Setting up the first repository

1. Make a new public repository out of the content of `repository/`.
2. Fill in `settings.json`. As long as `board` is `null`, the program refuses to run.

   ```json
   {
     "board": "https://YOUR-BOARD",
     "keys": [{ "key": "BASE64_PUBLIC_KEY" }],
     "first": "OWNER/NAME of this repository"
   }
   ```

3. Add an empty file for the present year, such as `2027.jsonl`. The board signs no line before it can read one there.
4. In the settings of the repository, tick "Template repository", and add a rule for the main branch that blocks force pushes and deleting.
5. Under "Actions", choose "keep" and press "Run workflow".

## When the board gets a new key

The old key stays in the list, with the last line that it signed: `{ "key": "…", "last": { "number": 214, "digest": "sha256:…" } }`. The new one follows it. Every copy stops adding lines until its owner has copied the new `settings.json`, so say publicly that there is a new key, and why. When the old one was stolen, name the day as well: a copy that has other lines for the days after it turns red and shows both, because a rewritten past looks just the same.
