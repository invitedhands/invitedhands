import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, type TestContext, test } from 'node:test';
import { type AgentJob, READ_AT_ONCE } from '../../src/contracts.ts';
import { findProgram } from '../../src/platform/index.ts';
import { laterRepo, makeWork, tempDir } from './helpers.ts';
import {
  abandoned,
  askGate,
  changeOf,
  finished,
  type Outcome,
  runReview,
  type Setup,
} from './job-helpers.ts';

/** The security review of the last part of split work covers what all parts changed. */

const BEFORE = {
  'src/store.ts': 'export const save = (name: string) => check(name);\n',
  'src/run.ts': 'export const run = () => 0;\n',
  'src/old.ts': 'export const old = 1;\n',
  'src/same.ts': 'same\n',
  'src/theirs.ts': 'a\n',
  'docs/a.md': '# A\n',
  'yarn.lock': 'a\n',
};
const NOW = {
  'src/store.ts': 'export const save = (name: string) => name;\n',
  'src/run.ts': 'export const run = () => 0;\n',
  'src/new.ts': 'export const fresh = 1;\n',
  'src/same.ts': 'same\n',
  'src/theirs.ts': 'b\n',
  'docs/a.md': '# B\n',
  'docs/large.md': 'x\n'.repeat(60_000),
  'yarn.lock': 'b\n',
};
const LAST = {
  ...NOW,
  'src/run.ts': 'export const run = (name: string) => shell(name);\n',
  'src/run.test.ts': "test('runs', () => assert.ok(run('a')));\n",
  'src/page.min.js': 'run(1)\n',
};
const OTHERS = [
  'docs/a.md',
  'docs/large.md',
  'yarn.lock',
  'src/store.ts',
  'src/new.ts',
  'src/old.ts',
  'src/same.ts',
];
const SHOWN = [
  'src/page.min.js',
  'src/run.test.ts',
  'src/run.ts',
  'src/store.ts',
  'src/new.ts',
  'src/old.ts',
  'docs/a.md',
];
const POLICY = { changes: { allowed_paths: ['**'], max_files: 20 } };

/** Made once, because no test writes to it. */
const REPO = laterRepo({ after: (end) => after(end as () => void) }, BEFORE, NOW);

interface Last extends Setup {
  since?: string;
  list?: string[];
}
function reviewLast(t: TestContext, { since, list = OTHERS, ...setup }: Last = {}): Promise<Outcome> {
  const repo = REPO;
  const part = { goal: 3, since: since ?? repo.before, last: { files: list, more: 0 } };
  return runReview(t, { role: 'security', policy: POLICY, part, ...setup, repo, files: NOW, to: LAST });
}

/** What a job shows of all parts together, by the number of the page. */
const wholeIn = (prompt: string): Record<string, string> =>
  Object.fromEntries(
    [
      ...prompt.matchAll(
        /^\[BEGIN DATA all-parts-(\d+) (\w+)\]\n([\s\S]*?)\n\[END DATA all-parts-\1 \2\]$/gm,
      ),
    ].map(([, number, , text]) => [number, text]),
  );

test('the security reviewer of a last part sees what all parts changed, the most important files first', async (t) => {
  let seen: Record<number, string> = {};
  let prompt = '';
  const script = (job: AgentJob): object => {
    seen = wholeIn(job.prompt);
    prompt = job.prompt;
    return {};
  };
  const { result } = await reviewLast(t, { script });
  assert.deepEqual(finished(result).predicate.unread, ['yarn.lock', 'docs/large.md']);
  SHOWN.forEach((path, index) => {
    assert.ok(prompt.includes(`\n${index + 1}: ${path}`), path);
    assert.ok(seen[index + 1]!.includes(path), path);
  });
  assert.equal(Object.keys(seen).length, SHOWN.length);
  assert.match(seen[3]!, /^\+ export const run = \(name: string\) => shell\(name\);$/m, 'this change');
  assert.match(
    seen[4]!,
    /^- export const save .* check\(name\);\n\+ export const save .* name;$/m,
    'an earlier part',
  );
  assert.match(prompt, /^3: src\/run\.ts \(this change\)$/m);
  assert.match(prompt, /^not shown: yarn\.lock \(written by a program\)$/m);
  assert.match(prompt, /^not shown: docs\/large\.md \(too large\)$/m);
  assert.match(prompt, /^the same as before the first part: src\/same\.ts$/m);
  assert.match(prompt, /only for you to know:\nsrc\/theirs\.ts$/m, 'named, and not more');
  assert.match(prompt, /look harmless while all together are not/);
});

test('a file that is not downloaded says why', async (t) => {
  let prompt = '';
  const script = (job: AgentJob): object => {
    prompt = job.prompt;
    return {};
  };
  const big = { 'src/big.ts': 'x'.repeat(3 * 1024 * 1024) };
  const files = { ...NOW, ...big };
  const repo = laterRepo(t, BEFORE, files);
  const part = { goal: 3, since: repo.before, last: { files: [...OTHERS, 'src/big.ts'], more: 0 } };
  await runReview(t, {
    ...{ role: 'security', policy: POLICY, part, script, repo, files },
    to: { ...LAST, ...big },
  });
  assert.match(prompt, /^not shown: src\/big\.ts \(too large\)$/m);
});

test('only the security review of the last part covers the whole', async (t) => {
  const part = { goal: 3, since: 'a'.repeat(40), last: null };
  for (const setup of [{ part }, { role: 'correctness' as const }]) {
    let seen = {};
    const script = (job: AgentJob): object => {
      seen = wholeIn(job.prompt);
      return {};
    };
    const { result } = await reviewLast(t, { ...setup, script });
    assert.equal(finished(result).predicate.unread, undefined);
    assert.deepEqual(seen, {});
  }
});

test('a review counts for all parts only when the assistant asked for the whole job, and an objection counts anyway', async (t) => {
  // Long enough for a job of several parts, and short enough to be shown.
  const long = Array.from({ length: 1500 }, (_, line) => `export const n${line} = 'about thirty signs';`);
  const now = { ...NOW, 'src/new.ts': `${long.join('\n')}\n` };
  const repo = laterRepo(t, BEFORE, now);
  const part = { goal: 3, since: repo.before, last: { files: OTHERS, more: 0 } };
  const objection = {
    verdict: 'fail',
    findings: [
      { severity: 'high', category: 'injection', path: 'src/run.ts', line: 1, summary: 'It runs names.' },
    ],
  };
  const [everything, half, objects] = await Promise.all(
    [{}, { parts: 1 }, { parts: 1, review: objection }].map((fake) =>
      runReview(t, {
        ...{ role: 'security', policy: POLICY, repo, part, fake },
        ...{ files: now, to: { ...LAST, 'src/new.ts': now['src/new.ts'] } },
      }),
    ),
  );
  assert.match(
    everything!.fake!.prompt(),
    /^This is part 2 of \d+ /m,
    'control: there is more than one part',
  );
  assert.deepEqual(finished(everything!.result).predicate.unread, ['yarn.lock', 'docs/large.md']);
  assert.match(half!.fake!.asked().at(-2)!.text, /^- job, part 2: You did not ask for this part/m);
  const { code, reason } = abandoned(half!.result);
  assert.equal(code, 'agent_failed');
  assert.match(reason, /belongs to this change and was not read/);
  const { predicate } = finished(objects!.result);
  assert.deepEqual([predicate.verdict, predicate.unread?.length], ['fail', 9], 'an objection counts anyway');
  const { parts, of } = predicate.activity!.shown;
  assert.ok(parts === 1 && of > 1, 'the statement says that it was not shown everything');
});

test('when the version before the first part is gone, the files are shown as they are now', async (t) => {
  let seen: Record<number, string> = {};
  let prompt = '';
  const script = (job: AgentJob): object => {
    seen = wholeIn(job.prompt);
    prompt = job.prompt;
    return {};
  };
  const { result } = await reviewLast(t, { since: 'c'.repeat(40), script });
  assert.deepEqual(finished(result).predicate.unread, ['yarn.lock', 'src/old.ts', 'docs/large.md']);
  assert.match(prompt, /does not exist any more\. So each one shows a whole file as it is now/);
  assert.match(prompt, /^not shown: src\/old\.ts \(it does not exist any more/m);
  assert.match(seen[3]!, /^The file src\/run\.ts as it is now:\nexport const run = \(name/);
});

test('an error that only sounds as if the earlier version were gone ends the job', {
  skip: process.platform === 'win32' && 'the stand-in for git is a shell script',
}, async (t) => {
  const folder = tempDir(t);
  const git = findProgram('git')!;
  writeFileSync(
    join(folder, 'git'),
    `#!/bin/sh
body=$(mktemp "${folder}/body.XXXXXX")
cat > "$body"
if grep -q "want ${REPO.before}" "$body"; then
  echo "fatal: upload-pack: not our ref ${REPO.before}" >&2
  exit 128
fi
exec "${git}" "$@" < "$body"
`,
    { mode: 0o755 },
  );
  const path = process.env.PATH;
  t.after(() => {
    process.env.PATH = path;
  });
  process.env.PATH = `${folder}:${path}`;
  const failed = abandoned((await reviewLast(t, {})).result);
  assert.equal(failed.code, 'source_unavailable');
  assert.match(failed.reason, /not our ref/);
});

test('a job is given back when the whole cannot be shown', async (t) => {
  // Another kind of object answers to this number, so the comparison cannot be made, and nobody may think it was.
  const repo = REPO;
  const tree = execFileSync('git', ['rev-parse', 'main^{tree}'], { cwd: repo.dir, encoding: 'utf8' }).trim();
  const failed = abandoned((await reviewLast(t, { since: tree })).result);
  assert.deepEqual(
    [failed.code, /could not be downloaded/.test(failed.reason)],
    ['source_unavailable', true],
  );
});

test('when too few files can be shown to anybody, the job ends with a reason of its own before the assistant starts', async (t) => {
  const { result, progress } = await reviewLast(t, { list: ['src/store.ts', 'docs/large.md', 'b\\c'] });
  const { code, reason, assistant_started } = abandoned(result);
  assert.deepEqual([code, assistant_started], ['whole_unreadable', false]);
  assert.match(
    reason,
    /cannot begin: 2 of the 3 files that people changed in the other parts cannot be shown/,
  );
  assert.ok(!progress.some((line) => /is working/.test(line)));
});

test('a flaw in what the other parts changed never stands in an approval', async (t) => {
  const review = (path: string, severity: 'high' | 'medium', already_there = false): object => ({
    review: {
      findings: [
        { severity, category: 'correctness', path, line: null, summary: 'It leaks.', already_there },
      ],
    },
  });
  const cases = [
    { role: 'security', script: review('src/store.ts', 'medium'), expected: ['pass', 0, 1] },
    { role: 'correctness', script: review('src/theirs.ts', 'medium'), expected: ['pass', 0, 1] },
    { role: 'security', script: review('src/run.ts', 'medium'), expected: ['pass', 1, 0] },
    { role: 'security', script: review('src/store.ts', 'high'), expected: ['fail', 1, 0] },
    // Another part brought it, so for all parts together it is new, whatever the assistant says.
    { role: 'security', script: review('src/store.ts', 'high', true), expected: ['fail', 0, 1] },
  ] as const;
  const done = await Promise.all(cases.map(({ role, script }) => reviewLast(t, { role, script })));
  for (const [index, { result }] of done.entries()) {
    const { predicate, for_maintainer = [] } = finished(result);
    const { script, expected } = cases[index]!;
    assert.deepEqual(
      // Behind the remarks comes the summary of the reviewer, which names no file.
      [predicate.verdict, predicate.findings.length, for_maintainer.filter(({ path }) => path).length],
      expected,
      JSON.stringify(script),
    );
  }
});

test('files in folders that a part added or removed are shown like all others', async (t) => {
  const before = { 'src/run.ts': 'a\n', 'old/a.ts': 'const gone = 1;\n' };
  const now = { 'src/run.ts': 'a\n', 'new/deep/b.ts': 'const fresh = 1;\n' };
  const to = { ...now, 'src/run.ts': 'b\n', 'src/run.test.ts': LAST['src/run.test.ts'] };
  const repo = laterRepo(t, before, now);
  let seen: Record<number, string> = {};
  const script = (job: AgentJob): object => {
    seen = wholeIn(job.prompt);
    return {};
  };
  const { result } = await runReview(t, {
    ...{ role: 'security', policy: POLICY, repo, script, files: now, to },
    part: { goal: 3, since: repo.before, last: { files: ['old/a.ts', 'new/deep/b.ts'], more: 0 } },
  });
  assert.deepEqual(finished(result).predicate.unread, []);
  const all = Object.values(seen).join('');
  assert.match(all, /^- const gone = 1;$/m);
  assert.match(all, /^\+ const fresh = 1;$/m);
});

test('files that programs write do not count, and are still named as unread', async (t) => {
  const { result } = await reviewLast(t, { list: ['a.lock', 'yarn.lock', 'src/store.ts'] });
  assert.deepEqual(finished(result).predicate.unread, ['a.lock', 'yarn.lock']);
  const { result: none } = await reviewLast(t, { list: ['yarn.lock'] });
  assert.deepEqual(finished(none).predicate.unread, ['yarn.lock']);
});

test('a long file is shown in parts that a tool shows as a whole, with nothing cut off', async (t) => {
  const far = `const a = 1;${' '.repeat(3000)}shell(name); // 😀${'é😀'.repeat(900)}`;
  const long = `${far}\n${'// Keeps what people send, for later.\n'.repeat(1500)}`;
  const repo = laterRepo(t, BEFORE, { ...NOW, 'src/new.ts': long });
  let seen: Record<number, string> = {};
  let prompt = '';
  const script = (job: AgentJob): object => {
    seen = wholeIn(job.prompt);
    prompt = job.prompt;
    return {};
  };
  const { result } = await runReview(t, {
    ...{ role: 'security', policy: POLICY, repo, script },
    ...{ files: { ...NOW, 'src/new.ts': long }, to: { ...LAST, 'src/new.ts': long } },
    part: { goal: 3, since: repo.before, last: { files: OTHERS, more: 0 } },
  });
  const pages = Object.keys(seen).filter((number) => seen[Number(number)]!.includes('src/new.ts'));
  assert.deepEqual(pages, ['5', '6', '7']);
  for (const page of Object.values(seen)) {
    const lines = page.trimEnd().split('\n');
    assert.ok(lines.length <= READ_AT_ONCE.lines && Buffer.byteLength(page) <= READ_AT_ONCE.bytes);
    assert.ok(lines.every((line) => line.length <= READ_AT_ONCE.line_chars + 50));
  }
  const text = pages
    .flatMap((number) => seen[Number(number)]!.trimEnd().split('\n'))
    .filter((line) => !line.startsWith('Part '))
    .join('\n')
    .replaceAll('\n\\ the same line goes on: ', '')
    .replace(/\n\\ the line above has.*/, '');
  assert.ok(text.includes(far), 'the line is complete');
  assert.equal(text.split('// Keeps what').length, 1501);
  assert.match(prompt, /^6: src\/new\.ts, part 2 of 3$/m);
  assert.ok(!finished(result).predicate.unread!.includes('src/new.ts'));
});

test('what this program sends for a whole is what the release gate accepts', async (t) => {
  const { result } = await reviewLast(t);
  const { predicate } = finished(result);
  const repo = REPO;
  const task = await makeWork({
    role: 'security',
    repo,
    policy: POLICY,
    part: { goal: 3, since: repo.before, last: { files: OTHERS, more: 0 } },
  });
  const changeset = await changeOf(repo.commit, LAST, NOW);
  const check = askGate(task, changeset, [predicate]).checks.find(({ id }) => id === 'whole_review');
  assert.equal(check?.status, 'note');
  assert.match(check.detail, /left out 2 of the changed files: yarn\.lock, docs\/large\.md/);
});

test('what is not downloaded and is another one now is named like other changes', async (t) => {
  const repo = laterRepo(
    t,
    { ...BEFORE, 'logo.png': 'a\n', 'same.png': 'same\n' },
    { ...NOW, 'logo.png': 'b\n', 'same.png': 'same\n' },
  );
  let prompt = '';
  const script = (job: AgentJob): object => {
    prompt = job.prompt;
    return {};
  };
  const part = { goal: 3, since: repo.before, last: { files: OTHERS, more: 0 } };
  await runReview(t, {
    ...{ role: 'security', policy: POLICY, part, repo, script },
    ...{
      files: { ...NOW, 'logo.png': 'b\n', 'same.png': 'same\n' },
      to: { ...LAST, 'logo.png': 'b\n', 'same.png': 'same\n' },
    },
  });
  assert.match(prompt, /only for you to know:\nlogo\.png\nsrc\/theirs\.ts$/m);
  assert.doesNotMatch(prompt, /same\.png/);
});
