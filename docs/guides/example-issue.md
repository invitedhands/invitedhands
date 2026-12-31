# An issue that works well

Small, clear, and checkable. Copy it and change the words. The list under `Acceptance criteria` is required, because the people who review and test the change check against it.

## For a bug

Your policy has to list `bugfix` under `types`.

**Title:** `slugify` drops the last word when the text ends with a dash

**Text:**

```markdown
`slugify("Hello World -")` returns `hello` instead of `hello-world`.

It happens in `src/slugify.js` since version 2.3. Text without a dash at the end is fine.

## Acceptance criteria

- `slugify("Hello World -")` returns `hello-world`
- `slugify("Hello World")` still returns `hello-world`
- A new test fails without the fix and passes with it
- Only `src/slugify.js` and its test change
```

**Labels:** first `bug`, then `ai-contribution-welcome`.

## For documentation

This is the kind that the starter policy in the [README](../../README.md#if-you-maintain-a-project) accepts.

**Title:** The guide does not say how to stop the server

**Text:**

```markdown
`docs/server.md` says how to start the server, but not how to stop it.

## Acceptance criteria

- `docs/server.md` says how to stop the server
- It names what happens to requests that are still running
- Only `docs/server.md` changes
```

**Labels:** first `documentation`, then `ai-contribution-welcome`.

## What helps

- One problem per issue. If you need "and also", make two.
- Name the file or function if you know it.
- Say what must stay the same.
- Do not link to private systems. Nobody but you can open them.

## What does not work

- Security problems. They need your security process, and issues that look like one are left alone.
- Open questions such as "make it faster" or "improve the docs". Nobody can tell when they are done.
- Changes to dependencies, workflows, build files or licences. Those are always off limits.
