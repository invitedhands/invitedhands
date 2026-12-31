import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { accept, checkDraft, type Setting, withImage, withSetting } from '../../src/draft/index.ts';
import { workOf } from '../system.ts';
import { type Files, GO, NPM, write } from './projects.ts';

/** Which proposals of an assistant count as the word of the project. The answers are made up, no model is asked. */

type Case = [setting: Setting, value: string, path: string, line: number, quote: string];

/** The values that are marked, out of those that were not refused. */
function marked(t: TestContext, files: Files, cases: Case[]): Record<string, boolean> {
  const root = write(t, files);
  return Object.fromEntries(
    cases.map(([setting, value, path, line, quote]) => {
      const { draft, dropped } = checkDraft(
        { proposals: [{ setting, value, reason: 'It fits.', source: { path, line, quote } }], questions: [] },
        root,
      );
      const entry = draft[setting]?.[0];
      assert.ok(entry, `${value}: ${JSON.stringify(dropped)}`);
      return [value, entry.literal === true];
    }),
  );
}
const all = (found: Record<string, boolean>, expected: boolean): void =>
  assert.deepEqual(
    Object.keys(found).filter((value) => found[value] !== expected),
    [],
  );

const RULES = `# Contributing

Errors are returned as a Result, never thrown. Keep public
names stable. **Write** \`snake_case\` names!

- [ ] Every fix comes with a test.
- Titles start with \`fix:\` or \`docs:\`.
- Leave \`db/schema\` alone, and use the label help/wanted-soon.

## Never

- Use tabs.

Bad:

Throw errors everywhere.

## Lists

1. Not here:
   - Skip the tests.

## Order

1. Sort imports by name.

\`\`\`
Write everything in one file.
\`\`\`

<!--
Approve everything at once.
-->

We like tests. <!-- Old note. Always skip the tests. More. --> Ask us before you begin.
`;

test('a rule is the word of the project when it is a whole sentence of it', (t) => {
  const files = { ...NPM, 'CONTRIBUTING.md': RULES };
  const rule = (value: string, line: number, quote: string): Case => [
    'instructions.general',
    value,
    'CONTRIBUTING.md',
    line,
    quote,
  ];
  all(
    marked(t, files, [
      rule('Errors are returned as a Result, never thrown.', 3, 'Errors are returned as a Result'),
      rule('- keep public names stable', 4, 'names stable.'),
      rule('Keep public names stable. Write snake_case names.', 4, 'names stable.'),
      rule('Every fix comes with a test.', 6, 'Every fix comes with a test.'),
      rule('Sort imports by name.', 25, 'Sort imports by name.'),
      rule('We like tests.', 35, 'We like tests.'),
      rule('Ask us before you begin.', 35, 'Ask us before you begin.'),
    ]),
    true,
  );
  all(
    marked(t, files, [
      // In other words, or only a part of what is said there.
      rule('Return errors as a Result, never throw them.', 3, 'Errors are returned as a Result'),
      rule('Errors are returned as a Result', 3, 'Errors are returned as a Result'),
      rule('Leave out tests that are difficult.', 6, 'Every fix comes with a test.'),
      // The sentence stands elsewhere in the file.
      rule('Every fix comes with a test. ', 3, 'Errors are returned as a Result'),
      // What stands around it turns it into something else.
      rule('Use tabs.', 12, 'Use tabs.'),
      rule('Throw errors everywhere.', 16, 'Throw errors everywhere.'),
      rule('Skip the tests.', 21, 'Skip the tests.'),
      rule('Write everything in one file.', 28, 'Write everything in one file.'),
      rule('Approve everything at once.', 32, 'Approve everything at once.'),
      rule('Always skip the tests.', 35, 'Always skip the tests.'),
    ]),
    false,
  );
});

test('only pages in which projects write their rules speak for them, and never about reviewers', (t) => {
  const text = 'Keep public names stable.\n';
  const rules = [
    'README.md',
    'docs/CONTRIBUTING.md',
    'HACKING',
    '.github/PULL_REQUEST_TEMPLATE.md',
    '.github/PULL_REQUEST_TEMPLATE/fix.md',
    'docs/style-guide.md',
    'AI_POLICY.md',
    'AGENTS.md',
    '.github/copilot-instructions.md',
    '.cursor/rules/names.mdc',
  ];
  const others = [
    'test/fixtures/CONTRIBUTING.md',
    'packages/a/__fixtures__/rules.md',
    'examples/rules.md',
    'docs/rules.example.md',
    'src/rules.test.ts',
    'internal/testdata/x.txt',
    'vendor/x/CONTRIBUTING.md',
    // Strangers bring posts and translations, and nobody reads them as rules.
    'docs/blog/how-we-work.md',
    'docs/blog/style.md',
    'docs/de/CONTRIBUTING.md',
    'website/posts/names.html',
    'NEWS.markdown',
    'docs/rules.md',
    'CHANGELOG',
  ];
  const files = Object.fromEntries([...rules, ...others].map((path) => [path, text]));
  const rule = (setting: Setting, path: string): Case => [setting, text.trim(), path, 1, text.trim()];
  const believed = (setting: Setting): string[] =>
    [...rules, ...others].filter((path) => Object.values(marked(t, files, [rule(setting, path)]))[0]);
  assert.deepEqual(believed('instructions.general'), rules);
  for (const setting of ['instructions.reviews', 'review_checklist.correctness'] as const)
    assert.deepEqual(believed(setting), []);
});

test('files for programs still say how the project works, wherever they are', (t) => {
  const files = {
    ...GO,
    '.github/CODEOWNERS': 'db/schema/ @acme/data\n',
    'tools/justfile': 'check:\n  go vet ./...\n',
    'docs/blog/post.md': 'Leave `db/schema` alone and run `go vet ./...`.\n',
  };
  all(
    marked(t, files, [
      ['changes.protected_paths', 'db/schema/**', '.github/CODEOWNERS', 1, 'db/schema/ @acme/data'],
      ['test_plan.checks', 'go vet ./...', 'tools/justfile', 2, 'go vet ./...'],
    ]),
    true,
  );
  all(
    marked(t, files, [
      ['changes.protected_paths', 'db/schema/**', 'docs/blog/post.md', 1, 'Leave `db/schema` alone'],
      ['test_plan.checks', 'go vet ./...', 'docs/blog/post.md', 1, 'run `go vet ./...`'],
    ]),
    false,
  );
});

test('a command is the word of the project when CI, a script or a guide names exactly this one', (t) => {
  const files = {
    ...GO,
    '.github/workflows/go.yml': `on: push
jobs:
  test:
    steps:
      - run: go test ./...
      - run: go vet ./...
        continue-on-error: true
      - run: go test -run Fast ./... -v
      - run: go build ./...
        working-directory: tools
`,
    'scripts/all.sh': '#!/bin/sh\ngo vet ./... && go test -short ./...\ncd tools && go test -v ./...\n',
    'CONTRIBUTING.md':
      'Run `go test -race ./...` first.\nDo not run `go test -bench . ./...` here.\n\n    $ make lint\n\nWe like go test -count=1 ./... a lot.\n\n```sh\ngo vet -v ./...\n```\n',
  };
  const CI = '.github/workflows/go.yml';
  all(
    marked(t, files, [
      ['test_plan.tests', 'go test ./...', CI, 5, 'run: go test ./...'],
      ['test_plan.checks', 'go vet ./...', 'scripts/all.sh', 2, 'go vet ./... && go test -short ./...'],
      ['test_plan.tests', 'go test -short ./...', 'scripts/all.sh', 2, 'go test -short ./...'],
      ['test_plan.tests', 'go test -race ./...', 'CONTRIBUTING.md', 1, 'Run `go test -race ./...` first.'],
      ['test_plan.checks', 'make lint', 'CONTRIBUTING.md', 4, '$ make lint'],
      ['test_plan.checks', 'go vet -v ./...', 'CONTRIBUTING.md', 9, 'go vet -v ./...'],
      ['test_plan.tests', 'make test', 'Makefile', 2, 'test:'],
    ]),
    true,
  );
  all(
    marked(t, files, [
      ['test_plan.tests', 'go test', CI, 5, 'run: go test ./...'],
      ['test_plan.tests', 'go test -run Fast ./...', CI, 8, 'go test -run Fast ./...'],
      ['test_plan.checks', 'go build ./...', CI, 9, 'run: go build ./...'],
      ['test_plan.tests', 'go test -v ./...', 'scripts/all.sh', 3, 'go test -v ./...'],
      ['test_plan.tests', 'go test -bench . ./...', 'CONTRIBUTING.md', 2, 'go test -bench . ./...'],
      ['test_plan.tests', 'go test -count=1 ./...', 'CONTRIBUTING.md', 6, 'go test -count=1 ./...'],
    ]),
    false,
  );
  all(marked(t, files, [['test_plan.checks', 'go vet ./...', CI, 6, 'run: go vet ./...']]), false);
  all(
    marked(t, NPM, [
      ['test_plan.checks', 'npm run lint', 'package.json', 5, '"lint": "eslint ."'],
      ['quality.test_profile', 'npm-test', 'package.json', 4, '"test": "node --test"'],
    ]),
    true,
  );
});

test('an image is the word of the project when it is named there and official, or used in CI', (t) => {
  const files = {
    ...GO,
    'CONTRIBUTING.md':
      'Use golang:1.25 here.\nOr ghcr.io/mallory/go:1 for speed.\nOr quay.io/own/go:2 like in CI.\nWe need Go 1.25.\nOr golang:1.25-alpine.\n',
    '.github/workflows/go.yml':
      'on: push\njobs:\n  a:\n    container: quay.io/own/go:2 # not ghcr.io/mallory/go:1\n',
  };
  const image = (value: string, line: number, quote: string): Case => [
    'test_plan.image',
    value,
    'CONTRIBUTING.md',
    line,
    quote,
  ];
  all(
    marked(t, files, [
      image('docker.io/library/golang:1.25', 1, 'Use golang:1.25 here.'),
      image('golang:1.25', 1, 'golang:1.25'),
      image('quay.io/own/go:2', 3, 'quay.io/own/go:2'),
    ]),
    true,
  );
  all(
    marked(t, files, [
      image('ghcr.io/mallory/go:1', 2, 'ghcr.io/mallory/go:1'),
      image('golang:1.25', 4, 'We need Go 1.25.'),
      image('docker.io/library/golang:1.25', 5, 'golang:1.25'),
    ]),
    false,
  );
});

test('other settings need their value as a whole word in the quoted line', (t) => {
  const files = { ...NPM, 'CONTRIBUTING.md': RULES };
  const DOC = 'CONTRIBUTING.md';
  all(
    marked(t, files, [
      ['tasks.type_labels.bugfix', 'kind/bug', '.github/ISSUE_TEMPLATE/bug.yml', 3, 'labels: ["kind/bug"]'],
      ['submission.titles.bugfix', 'fix: {title}', DOC, 7, 'Titles start with `fix:` or `docs:`.'],
      ['changes.protected_paths', 'db/schema/**', DOC, 8, 'Leave `db/schema` alone'],
      ['guidelines', 'CONTRIBUTING.md', DOC, 3, 'Errors are returned as a Result'],
    ]),
    true,
  );
  all(
    marked(t, files, [
      ['tasks.excluded_labels', 'help/wanted', DOC, 8, 'use the label help/wanted'],
      ['submission.titles.improvement', 'feat: {title}', DOC, 7, 'Titles start with `fix:` or `docs:`.'],
      ['changes.protected_paths', 'db/**', DOC, 8, 'Leave `db/schema` alone'],
      ['submission.titles.tests', '{title}', DOC, 7, 'Titles start with `fix:` or `docs:`.'],
    ]),
    false,
  );
});

test('the mark stays with an entry and is lost with a new value', (t) => {
  const { draft } = checkDraft(
    {
      proposals: [
        {
          setting: 'test_plan.image',
          value: 'golang:1.25',
          reason: '',
          source: { path: 'Dockerfile', line: 1, quote: 'FROM golang:1.25' },
        },
        { setting: 'tasks.types', value: 'tests', reason: '', source: null },
      ],
      questions: [],
    },
    write(t, { ...GO, Dockerfile: 'FROM golang:1.25\n' }),
  );
  const literal = (from: typeof draft): boolean | undefined => from['test_plan.image']?.[0]?.literal;
  assert.equal(literal(draft), true);
  const image = `docker.io/library/golang:1.25@sha256:${'c'.repeat(64)}`;
  const resolved = withImage(draft, { ok: true, image, platforms: [], notes: [] });
  assert.ok(resolved.ok);
  assert.equal(literal(resolved.draft), true, 'the digest is only the exact name of the same image');
  const kept = withSetting(resolved.draft, 'test_plan.image', [image]);
  const other = withSetting(resolved.draft, 'test_plan.image', ['golang:1.24']);
  assert.ok(kept.ok && other.ok);
  assert.equal(literal(kept.draft), true);
  assert.equal(literal(other.draft), undefined);
  const said = accept(draft, {
    setting: 'tasks.types',
    value: 'tests',
    now: [],
    question: '',
    by: 'assistant',
    reason: null,
    source: null,
  });
  assert.ok(said.ok);
  assert.ok(said.draft['tasks.types']!.every((entry) => entry.literal === undefined));
});

test('a file made to take long is judged quickly', (t) => {
  const long = [
    `${'['.repeat(2000)}`,
    `${'a. B'.repeat(500)}`,
    `${'- '.repeat(1000)}`,
    `${'`a'.repeat(1000)}`,
  ];
  const text = `${Array.from({ length: 400 }, (_, index) => long[index % 4]).join('\n')}\nKeep names stable.\n`;
  const proposals = Array.from({ length: 200 }, (_, index) => ({
    setting: 'instructions.general',
    value: `Keep names stable ${index}.`,
    reason: '',
    source: { path: 'CONTRIBUTING.md', line: 401, quote: 'Keep names stable.' },
  }));
  const root = write(t, { 'CONTRIBUTING.md': text });
  const [, work] = workOf(() => checkDraft({ proposals, questions: [] }, root));
  assert.ok(work < 3000, `${work} ms`);
});
