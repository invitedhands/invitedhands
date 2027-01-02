import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { BOARD, DAY, FIRST, filesOf, newKey, readFiles, recordOf, sent } from './helpers.ts';

/**
 * What lies in the public repository, run as GitHub would run it: the committed bundle, and the commands of the
 * workflow with the real Git. A folder stands in for GitHub, and a small script for its program `gh`.
 */

const content = fileURLToPath(new URL('../repository/', import.meta.url));
const root = mkdtempSync(path.join(tmpdir(), 'invitedhands-record-'));
after(() => rmSync(root, { recursive: true, force: true }));

interface Step {
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  run?: string;
}
const workflow = parse(readFileSync(path.join(content, '.github/workflows/keep.yml'), 'utf8')) as {
  permissions: Record<string, string>;
  jobs: Record<string, { steps: Step[]; permissions?: unknown }>;
};
const [checkout, look, save, tell] = workflow.jobs.keep!.steps;

const key = await newKey();
const real = await recordOf(key, 8);
const keys = [{ key: key.publicKey }];

test('it can write files and issues here, and nothing that strangers send comes near the token', () => {
  assert.deepEqual(Object.keys(workflow.jobs), ['keep']);
  assert.equal(workflow.jobs.keep!.permissions, undefined);
  assert.deepEqual(workflow.permissions, { contents: 'write', issues: 'write' });
  assert.match(checkout!.uses!, /^actions\/checkout@[0-9a-f]{40}$/);
  assert.deepEqual(checkout!.with, { 'persist-credentials': false });
  assert.deepEqual(look, { id: 'look', uses: './.github/keeper' });
  const text = readFileSync(path.join(content, '.github/workflows/keep.yml'), 'utf8');
  assert.doesNotMatch(text, /secrets\.|--force|\+HEAD/);
  for (const { run } of [save!, tell!]) assert.doesNotMatch(run!, /\$\{\{/, 'a value is never a command');
  const action = parse(readFileSync(path.join(content, '.github/keeper/action.yml'), 'utf8')) as object;
  assert.deepEqual((action as { runs: object }).runs, { using: 'node24', main: 'index.mjs' });
  assert.ok(!('inputs' in action));
});

/** A repository at the made-up GitHub, with a checkout of it. */
function repositoryWith(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(root, 'run-'));
  const [work, hub, temp] = ['work', 'hub.git', 'temp'].map((name) => path.join(dir, name)) as [
    string,
    string,
    string,
  ];
  cpSync(content, work, { recursive: true });
  mkdirSync(temp);
  const settings = { board: BOARD, keys, first: FIRST };
  for (const [name, text] of Object.entries({ ...files, 'settings.json': JSON.stringify(settings) }))
    writeFileSync(path.join(work, name), text);
  const env = {
    PATH: `${temp}${path.delimiter}${process.env.PATH}`,
    HOME: temp,
    RUNNER_TEMP: temp,
    GITHUB_OUTPUT: path.join(temp, 'output'),
    GITHUB_REPOSITORY: FIRST,
    GITHUB_REF_NAME: 'main',
    GIT_CONFIG_NOSYSTEM: '1',
    // The address with the token leads into the folder.
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${hub}.insteadOf`,
    GIT_CONFIG_VALUE_0: `https://x-access-token:made-up@github.com/${FIRST}.git`,
  };
  const git = (...args: string[]): string => {
    const done = spawnSync('git', args, { cwd: work, env, encoding: 'utf8' });
    assert.equal(done.status, 0, done.stderr);
    return done.stdout;
  };
  git('init', '--quiet', '--initial-branch=main');
  git('add', '.');
  git('-c', 'user.name=x', '-c', 'user.email=x@example.com', 'commit', '--quiet', '-m', 'Begin');
  git('clone', '--quiet', '--bare', '.', hub);
  return { work, hub, temp, env, git };
}
type Repository = ReturnType<typeof repositoryWith>;

/** Runs the committed bundle. What it hands to the other steps comes back. */
function lookOnce({ work, temp, env }: Repository, lines: readonly unknown[]) {
  const network = path.join(temp, 'network.mjs');
  writeFileSync(
    network,
    `const lines = ${JSON.stringify(lines)};
    globalThis.fetch = async (url) => {
      const { origin, searchParams } = new URL(url);
      if (origin !== '${BOARD}') throw new Error('nobody else is asked');
      return Response.json({ lines: lines.slice(Number(searchParams.get('after'))) });
    };`,
  );
  rmSync(env.GITHUB_OUTPUT, { force: true });
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(network).href, '.github/keeper/index.mjs'],
    { cwd: work, env, encoding: 'utf8' },
  );
  assert.equal(stderr, '');
  const text = existsSync(env.GITHUB_OUTPUT) ? readFileSync(env.GITHUB_OUTPUT, 'utf8') : '';
  const outputs = Object.fromEntries(
    text
      .split('\n')
      .filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );
  return { status, stdout, outputs };
}

/** One step with commands. GitHub runs them with `bash -e`. */
function runStep({ work, env }: Repository, { run, env: names = {} }: Step, outputs: Record<string, string>) {
  const given = Object.entries(names).map(([name, value]) => [
    name,
    value.replace(
      /\$\{\{ (?:github\.token|steps\.look\.outputs\.(\w+)) \}\}/,
      (_, output: string | undefined) => (output ? (outputs[output] ?? '') : 'made-up'),
    ),
  ]);
  return spawnSync('bash', ['-e', '-c', run!], {
    cwd: work,
    env: { ...env, ...(Object.fromEntries(given) as Record<string, string>) },
    encoding: 'utf8',
  });
}

const NO_BASH = { skip: process.platform === 'win32' && 'these commands run on Linux only' };
/** `gh` has it built in, and the script that stands in for it uses the one of this computer. */
const NO_JQ = { skip: NO_BASH.skip || (spawnSync('jq', ['--version']).error && 'there is no jq here') };

test('the new lines arrive at GitHub as one change that only adds', NO_BASH, () => {
  // The clock is the real one, so the days of these lines have to be over already.
  const repository = repositoryWith(filesOf([]));
  const { status, stdout, outputs } = lookOnce(repository, sent(real));
  assert.equal(status, 0);
  assert.match(stdout, /^::warning::.*The record/);
  assert.ok(outputs.added);
  writeFileSync(path.join(repository.work, 'notes.txt'), 'not a part of the record');
  const saved = runStep(repository, save!, outputs);
  assert.equal(saved.status, 0, saved.stderr);
  const { git, hub, work } = repository;
  assert.equal(
    git('-C', hub, 'log', '-1', '--format=%s|%an', 'main').trim(),
    `${outputs.added}|github-actions[bot]`,
  );
  const [added, deleted] = git('-C', hub, 'show', '--numstat', '--format=', 'main').split('\t');
  assert.ok(Number(added) > 0);
  assert.equal(deleted, '0');
  assert.doesNotMatch(git('-C', hub, 'ls-tree', '--name-only', 'main'), /notes/);
  for (const [name, text] of Object.entries(readFiles(work)))
    assert.equal(git('-C', hub, 'show', `main:${name}`), text);
});

test('the step that saves refuses a change to an old line, whatever the program did', NO_BASH, () => {
  const repository = repositoryWith(filesOf(real));
  const { git, hub, work } = repository;
  const before = git('-C', hub, 'rev-parse', 'main');
  const file = path.join(work, '2026.jsonl');
  const [one, two, ...rest] = readFileSync(file, 'utf8').split('\n');
  for (const lines of [
    [one, ...rest],
    [one, two!.replace('e', 'f'), ...rest],
    [two, one, ...rest],
  ]) {
    writeFileSync(file, lines.join('\n'));
    assert.notEqual(runStep(repository, save!, { added: 'Line 9' }).status, 0);
    assert.equal(git('-C', hub, 'rev-parse', 'main'), before);
  }
});

test('the step that saves refuses a file of a year that is a link', NO_BASH, () => {
  const repository = repositoryWith(filesOf(real));
  const { git, hub, work } = repository;
  const before = git('-C', hub, 'rev-parse', 'main');
  // A new link only adds a line, so nothing else in the step would stop it.
  symlinkSync('2026.jsonl', path.join(work, '2027.jsonl'));
  assert.notEqual(runStep(repository, save!, { added: 'Line 9' }).status, 0);
  assert.equal(git('-C', hub, 'rev-parse', 'main'), before);
});

/** Stands in for `gh`: shows the issues in `issues.json`, and writes down what it should open. */
const GH = `#!/usr/bin/env node
const fs = require('node:fs');
const [what, ...args] = process.argv.slice(2);
const dir = process.env.RUNNER_TEMP;
if (process.env.GH_TOKEN !== 'made-up') process.exit(4);
if (what === 'api') {
  const jq = ['--raw-output', args[2], dir + '/issues.json'];
  process.exit(require('node:child_process').spawnSync('jq', jq, { stdio: 'inherit' }).status);
} else {
  const text = fs.readFileSync(args.at(-1), 'utf8');
  fs.appendFileSync(dir + '/opened.jsonl', JSON.stringify({ args: [what, ...args.slice(0, -1)], text }) + '\\n');
}
`;

interface Issue {
  /** Our own program, unless it says something else. */
  by?: string;
  title: string;
  /** So many days ago. Without it, the issue is open. */
  closed?: number;
}
const BOT = 'github-actions[bot]';

/** Runs the last step, with these issues at the made-up GitHub. */
function tellAbout(repository: Repository, outputs: Record<string, string>, issues: Issue[]) {
  const { temp } = repository;
  const opened = path.join(temp, 'opened.jsonl');
  rmSync(opened, { force: true });
  writeFileSync(path.join(temp, 'gh'), GH);
  chmodSync(path.join(temp, 'gh'), 0o755);
  const asGitHub = issues.map(({ by = BOT, title, closed }) => ({
    ...{ user: { login: by }, title, state: closed === undefined ? 'open' : 'closed' },
    closed_at:
      closed === undefined ? null : `${new Date(Date.now() - closed * DAY).toISOString().slice(0, 19)}Z`,
  }));
  writeFileSync(path.join(temp, 'issues.json'), JSON.stringify(asGitHub));
  const { status, stdout, stderr } = runStep(repository, tell!, outputs);
  assert.equal(stderr, '');
  const lines = existsSync(opened) ? readFileSync(opened, 'utf8').trim().split('\n') : [];
  return {
    status,
    stdout,
    opened: lines.map((line) => JSON.parse(line) as { args: string[]; text: string }),
  };
}

test('one issue for each thing that does not fit, and nobody but us can say that there is one', NO_JQ, () => {
  const repository = repositoryWith({ '2026.jsonl': 'hello\n' });
  const { status, outputs } = lookOnce(repository, sent(real));
  assert.equal(status, 0);
  const title = '2026.jsonl, line 1, cannot be read any more';
  const other = { title: 'Something else' };
  const cases: { issues: Issue[]; opens: number }[] = [
    { issues: [], opens: 1 },
    { issues: [{ by: 'stranger', title, closed: 1 }], opens: 1 },
    { issues: [{ title: `${title} again` }], opens: 1 },
    { issues: [other, { title }], opens: 0 },
    { issues: [other, { title, closed: 1 }], opens: 0 },
    { issues: [{ title, closed: 91 }], opens: 1 },
  ];
  for (const { issues, opens } of cases) {
    const told = tellAbout(repository, outputs, issues);
    // Always red, because it cannot go on before somebody has repaired the file.
    assert.deepEqual([told.opened.length, told.status], [opens, 1]);
    assert.ok(told.stdout.includes(`::error::${title}. The issue`));
  }
  const [issue] = tellAbout(repository, outputs, []).opened;
  assert.deepEqual(issue!.args, ['issue', 'create', '--repo', FIRST, '--title', title, '--body-file']);
  assert.match(issue!.text, /^Somebody changed a file[\s\S]*What you have to do/);
  // Also when the lines could not be saved.
  assert.match(tell!.if!, /!cancelled\(\) && steps\.look\.outputs\.problems != ''/);
  assert.equal(save!.if, "steps.look.outputs.added != ''");
});

test(
  'two things at once are two issues, and it is red only until somebody has read the bad one',
  NO_JQ,
  async () => {
    // The clock is the real one, so this record stopped long ago.
    const news = (last: number): string => `The record has stopped after line ${last}`;
    const quiet = repositoryWith(filesOf(real));
    const told = tellAbout(quiet, lookOnce(quiet, sent(real)).outputs, []);
    assert.deepEqual([told.opened.map(({ args }) => args[5]), told.status], [[news(8)], 0]);

    const both = repositoryWith(filesOf(real));
    const { outputs } = lookOnce(both, sent([...real, ...(await recordOf(key, 2, real)).slice(9)]));
    // Line 10 is kept as well, although line 9 is missing.
    const titles = ['The record does not go on after line 8', news(10)];
    const seen = tellAbout(both, outputs, []);
    assert.deepEqual([seen.opened.map(({ args }) => args[5]), seen.status], [titles, 1]);
    const title = titles[0]!;
    for (const { issue, opens, status } of [
      { issue: { title }, opens: [news(10)], status: 1 },
      { issue: { title, closed: 89 }, opens: [news(10)], status: 0 },
      // The same title can stand for something worse by now.
      { issue: { title, closed: 91 }, opens: titles, status: 1 },
    ]) {
      const later = tellAbout(both, outputs, [issue]);
      assert.deepEqual([later.opened.map(({ args }) => args[5]), later.status], [opens, status]);
    }
  },
);

test('as it lies there today, it refuses to run', () => {
  const repository = repositoryWith({});
  cpSync(path.join(content, 'settings.json'), path.join(repository.work, 'settings.json'));
  const { status, stdout, outputs } = lookOnce(repository, sent(real));
  assert.equal(status, 1);
  assert.match(stdout, /^::error::settings\.json names no noticeboard yet/);
  assert.deepEqual(outputs, {});
});
