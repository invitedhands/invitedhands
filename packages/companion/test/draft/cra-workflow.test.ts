import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { parse } from 'yaml';
import { componentsWorkflow } from '../../src/draft/cra-workflow.ts';
import { needs } from '../../src/draft/needs.ts';
import { newFolder } from '../system.ts';
import { type Files, write } from './projects.ts';

/**
 * The scripts run here against made-up programs with the names `gh` and `npm`. Nobody has saved this workflow in a real
 * project yet. By hand, the addresses were tried without a login on public projects, and `npm sbom` with npm 11 and with
 * 10.9.9, which GitHub's machines have, without a network and with scripts in the project that it did not start.
 */

const LOCK = '{ "lockfileVersion": 3, "packages": { "": {}, "packages/a": {}, "node_modules/zod": {} } }\n';
const pack = (more: object = {}): string =>
  JSON.stringify({ name: 'tidy', version: '1.0.0', dependencies: { zod: '4' }, ...more });
const NPM: Files = { 'package.json': pack(), 'package-lock.json': LOCK };
const PYTHON: Files = { 'pyproject.toml': '[project]\nname = "tidy"\n', 'uv.lock': '' };

const made = (t: TestContext, files: Files) => {
  const found = componentsWorkflow(write(t, files));
  assert.ok(!('problem' in found), 'problem' in found ? found.problem : '');
  return found;
};

test('npm writes the list when its lock file covers the project, and otherwise GitHub', (t) => {
  const cases: [files: Files, wanted: 'npm' | 'github', why: string][] = [
    [NPM, 'npm', 'one package'],
    [{ 'package.json': pack(), 'npm-shrinkwrap.json': LOCK }, 'npm', 'the other name of the lock file'],
    [{ ...NPM, 'esm/package.json': '{ "type": "module" }' }, 'npm', 'a file that names nothing'],
    [
      { ...NPM, 'docs/requirements.txt': 'sphinx\n', 'test/a/go.mod': 'module a\n' },
      'npm',
      'pages and tests',
    ],
    [
      { ...NPM, 'package.json': pack({ workspaces: ['packages/*'] }), 'packages/a/package.json': pack() },
      'npm',
      'packages under one lock file',
    ],
    [{ ...NPM, 'packages/b/package.json': pack() }, 'github', 'a package that the lock file does not know'],
    [
      { ...NPM, 'package.json': pack({ workspaces: ['packages/*'] }), 'server/package.json': pack() },
      'github',
      'a package beside the ones under the lock file',
    ],
    [{ ...NPM, 'package-lock.json': '{ "lockfileVersion": 1 }' }, 'github', 'a lock file from before 2020'],
    [
      { ...NPM, 'package-lock.json': LOCK.replace('{', `{ "x": "${'x'.repeat(2_000_000)}",`) },
      'npm',
      'a large lock file',
    ],
    [{ ...NPM, [`${'d/'.repeat(14)}Cargo.toml`]: '' }, 'github', 'more than was read here'],
    [{ ...NPM, 'web/package-lock.json': LOCK }, 'github', 'a second lock file'],
    [{ ...NPM, ...PYTHON }, 'github', 'a second language'],
    [{ 'package.json': pack({ version: undefined }), 'package-lock.json': LOCK }, 'github', 'npm refuses it'],
    [{ 'package.json': pack(), 'pnpm-lock.yaml': '' }, 'github', 'another package manager'],
    [{ 'src/App.csproj': '<Project />' }, 'github', '.NET'],
  ];
  for (const [files, wanted, why] of cases) assert.equal(made(t, files).made_by, wanted, why);
});

test('there is none when nobody could write the list, or when the file exists', (t) => {
  const problem = (files: Files): string => {
    const found = componentsWorkflow(write(t, files));
    return 'problem' in found ? found.problem : 'none';
  };
  assert.match(problem({ 'CMakeLists.txt': 'project(tidy)\n' }), /^No file was found/);
  assert.match(problem({ 'package.json': '{ "name": "tidy" }' }), /^No file was found/);
  assert.match(problem({ 'npm-shrinkwrap.json': LOCK }), /^No file was found/);
  assert.match(problem({ ...NPM, [`${'d/'.repeat(45)}go.mod`]: '' }), /too large to be read here/);
  // What GitHub would leave out of its list without a word.
  const many = Object.fromEntries(Array.from({ length: 151 }, (_, at) => [`examples/${at}/go.mod`, '']));
  assert.match(problem({ ...PYTHON, ...many }), /at most 150 files .* this project has 152/);
  assert.match(
    problem({ ...PYTHON, 'web/yarn.lock': '#'.repeat(11_000_000) }),
    /`web\/yarn\.lock`, because it is larger/,
  );
  const { path: file, text } = made(t, NPM);
  assert.match(problem({ ...NPM, [file]: text }), /exists already/);
});

test('the maintainer hears what no list can name', (t) => {
  const note = (files: Files): string => made(t, files).notes.find((text) => text.includes('copied'))!;
  assert.match(note(NPM), /another way\.$/);
  const unread = {
    'third_party/zlib/zlib.c': '',
    'examples/build.gradle': '',
    'examples/vendor/a.c': '',
    'android/build.gradle.kts': '',
    ...Object.fromEntries([1, 2, 3, 4, 5].map((number) => [`part${number}/CMakeLists.txt`, ''])),
  };
  for (const files of [NPM, PYTHON])
    assert.match(
      note({ ...files, ...unread }),
      /yourself: `third_party\/`, .*`android\/build\.gradle\.kts`, `part1\/CMakeLists\.txt`, .* and [23] more\.$/,
    );
});

test('the workflow has one right, no actions and nothing of the project in it', (t) => {
  for (const files of [NPM, PYTHON]) {
    const { path: file, text, notes } = made(t, files);
    const flow = parse(text);
    assert.deepEqual(Object.keys(flow.on), ['release', 'workflow_dispatch', 'workflow_call']);
    assert.deepEqual(flow.on.release, { types: ['published'] });
    assert.deepEqual(flow.permissions, {});
    assert.deepEqual(Object.keys(flow.jobs), ['still-right', 'component-list']);
    assert.deepEqual(flow.jobs['still-right'].permissions, { contents: 'read' });
    const job: Job | undefined = flow.jobs['component-list'];
    assert.deepEqual(job!.permissions, { contents: 'write' });
    assert.deepEqual(Object.keys(job!.env), ['TAG'], 'the login is not there for every step');
    for (const step of [...flow.jobs['still-right'].steps, ...job!.steps] as Job['steps']) {
      assert.deepEqual(
        Object.keys(step).filter((key) => !['name', 'env', 'run'].includes(key)),
        [],
      );
      assert.doesNotMatch(step.run, /\$\{\{/, 'nothing is put into a script as text, not even a tag');
    }
    // npm reads files of the project, so it does not get to see the login, and there is no `.npmrc` for it.
    for (const { env, run } of job!.steps) if (/^npm /m.test(run)) assert.equal(env, undefined);
    assert.doesNotMatch(text, /npmrc|npm (?:ci|install)|checkout/);
    assert.match(text, /could also change your code/);
    assert.match(notes.join(), /could also change code/);
    assert.doesNotMatch(`${text}${notes.join()}`, /tidy|\b(?:compl(?:y|ies|iant|iance)|certif\w+)\b/i);
    const found = needs(write(t, { ...files, [file]: text })).find(({ need }) => need === 'release_list');
    assert.equal(found!.state, 'there', 'our own reader recognises it');
  }
});

interface Job {
  if: string;
  permissions: object;
  env: Record<string, string>;
  steps: { name: string; env?: Record<string, string>; run: string }[];
}

/** What GitHub answers here is made up. Each program writes down how it was called. */
const GH = `#!/bin/bash
echo "gh $*" >> "$LOG"
[ "$GH_TOKEN" = made-up ] || exit 9
case "$*" in
  *matching-refs*) echo "$THERE" ;;
  *commits/tags/*) echo "$TAGGED" ;;
  *commits/release/1.x*) echo b1b1 ;;
  *commits/c0ffee*) echo c0ffee ;;
  *commits/HEAD*) echo "$NEWEST" ;;
  *generate-report*) echo https://api.github.com/report ;;
  *api.github.com/report*) [ "$(grep -c github.com/report "$LOG")" -lt 3 ] || printf '%s' "$REPORT" ;;
  *contents/*) echo "content of $2" ;;
  *org/tidy/releases*) printf '%s' "$DRAFT" ;;
  "release upload"*) exit "$LOCKED" ;;
  "release download"*) printf '%s' "$ADDED" > components.spdx.json ;;
esac
`;
const others: Files = {
  gh: GH,
  sleep: '#!/bin/bash\n',
  npm: '#!/bin/bash\necho "npm $*" >> "$LOG"\n[ -z "$GH_TOKEN" ] && [ -s package.json ] && [ -s package-lock.json ] && echo {}\n',
};

interface Ran {
  ok: boolean;
  said: string;
  calls: string[];
  /** What the person sees on the page of the run. */
  page: string;
  folder: string;
}
function run(t: TestContext, files: Files, facts: Record<string, string> = {}, name = 'component-list'): Ran {
  const folder = newFolder('workflow-', (remove) => t.after(remove));
  const bin = path.join(folder, 'bin');
  mkdirSync(bin);
  for (const [name, text] of Object.entries(others)) {
    writeFileSync(path.join(bin, name), text);
    chmodSync(path.join(bin, name), 0o755);
  }
  const [log, later, page] = ['log', 'later', 'page'].map((name) => path.join(folder, name)) as [
    string,
    string,
    string,
  ];
  for (const file of [log, later, page]) writeFileSync(file, '');
  const env = {
    PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`,
    LOG: log,
    ...{ GITHUB_REPOSITORY: 'org/tidy', GITHUB_SERVER_URL: 'https://github.com', GITHUB_SHA: 'new' },
    ...{ GITHUB_ENV: later, GITHUB_STEP_SUMMARY: page, TAG: 'v1.0.0' },
    // A release that was published just now, from the newest commit.
    ...{ THERE: 'true', TAGGED: 'new', NEWEST: 'new', DRAFT: 'false main\n', LOCKED: '0' },
    REPORT: '{"packages":[{"externalRefs":[{"referenceLocator":"pkg:pypi/six@1"}]}]}',
    ...facts,
  };
  const ran = { ok: true, said: '' };
  const job: Job = parse(made(t, files).text).jobs[name];
  for (const step of job.steps) {
    const kept = readFileSync(later, 'utf8').trim().split('\n').filter(Boolean);
    const { status, stdout, stderr } = spawnSync('bash', ['-e', '-c', step.run], {
      cwd: folder,
      env: {
        ...env,
        ...Object.fromEntries(kept.map((line) => line.split('=') as [string, string])),
        ...(step.env ? { GH_TOKEN: 'made-up' } : {}),
      },
      encoding: 'utf8',
    });
    ran.said += stdout + stderr;
    ran.ok = status === 0;
    if (!ran.ok) break;
  }
  const calls = readFileSync(log, 'utf8').trim().split('\n');
  return { ...ran, calls, page: readFileSync(page, 'utf8'), folder };
}

const has = (program: string): boolean => spawnSync(program, ['--version']).status === 0;
const onLinux = {
  skip:
    (process.platform !== 'linux' || !has('bash') || !has('jq')) && 'needs bash and jq, as GitHub has them',
};
const LIST = 'components.spdx.json';
const UPLOAD = `gh release upload v1.0.0 ${LIST}`;
const releases = ({ calls }: Ran): string[] => calls.filter((call) => call.startsWith('gh release'));

test('npm gets the two files of the release, and its list is added', onLinux, (t) => {
  const { ok, said, calls, page, folder } = run(t, NPM, { TAGGED: 'old' });
  assert.ok(ok, said);
  assert.deepEqual(
    calls.slice(3, 6).map((call) => call.split(' --header')[0]),
    [
      'gh api repos/org/tidy/contents/package.json?ref=old',
      'gh api repos/org/tidy/contents/package-lock.json?ref=old',
      'npm sbom --package-lock-only --omit dev --sbom-format spdx',
    ],
  );
  assert.deepEqual([calls.at(-1), page], [UPLOAD, '']);
  assert.deepEqual(JSON.parse(readFileSync(path.join(folder, LIST), 'utf8')), {
    comment: 'Made from commit old',
  });
});

test('the list of GitHub is added once it is ready', onLinux, (t) => {
  const { ok, said, calls } = run(t, PYTHON);
  assert.ok(ok, said);
  assert.equal(calls.filter((call) => call.includes('github.com/report')).length, 3);
  assert.equal(calls.at(-1), UPLOAD);
});

test(
  'a release that is begun here is a draft with the list in it, before anything is locked',
  onLinux,
  (t) => {
    for (const files of [NPM, PYTHON]) {
      const begun = run(t, files, { THERE: 'false', DRAFT: '' });
      assert.ok(begun.ok, begun.said);
      assert.deepEqual(releases(begun), [
        `gh release create v1.0.0 ${LIST} --draft --generate-notes --target new`,
      ]);
      assert.match(
        begun.page,
        /draft of v1\.0\.0 has its list\. Publish it here: https:\/\/github\.com\/org\/tidy\/releases/,
      );
    }
    // Publishing it starts the workflow again, and then there is nothing left to do.
    const job: Job = parse(made(t, NPM).text).jobs['component-list'];
    assert.equal(
      job.if,
      `github.event_name != 'release' || !contains(github.event.release.assets.*.name, '${LIST}')`,
    );
  },
);

test('a draft that somebody wrote keeps its commit, and the list is about that one', onLinux, (t) => {
  const cases: [target: string, commit: string, page: RegExp][] = [
    ['release/1.x', 'b1b1', /newest state of the branch release\/1\.x\. If something is merged there/],
    ['c0ffee', 'c0ffee', /releases\n$/],
  ];
  for (const [target, commit, page] of cases) {
    const ran = run(t, NPM, { THERE: 'false', DRAFT: `true ${target}\n` });
    assert.ok(ran.ok, ran.said);
    assert.ok(ran.calls.some((call) => call.includes(`package-lock.json?ref=${commit} `)));
    assert.deepEqual(releases(ran), [`${UPLOAD} --clobber`]);
    assert.match(ran.page, page);
  }
  // GitHub takes a tag that is there already, whatever the draft says.
  const tagged = run(t, NPM, { TAGGED: 'old', DRAFT: 'true release/1.x\n' });
  assert.ok(tagged.calls.some((call) => call.includes('package-lock.json?ref=old ')));
  assert.doesNotMatch(tagged.page, /branch/);
  for (const target of ['', '../../../other/project/commits/main', 'a?b', '$(id)']) {
    const ran = run(t, NPM, { THERE: 'false', DRAFT: `true ${target}\n` });
    assert.match(ran.said, /does not say from which commit/, target);
    assert.deepEqual([ran.ok, releases(ran)], [false, []]);
  }
});

test('a list that was overtaken by a merge is noticed when the release is published', onLinux, (t) => {
  const compare = (ADDED: string): Ran => run(t, NPM, { ADDED }, 'still-right');
  assert.ok(compare('{ "comment": "Made from commit new" }').ok);
  const old = compare('{ "comment": "Made from commit old" }');
  assert.match(old.said, /older state of your project than this release/);
  assert.deepEqual([old.ok, releases(old)], [false, [`gh release download --pattern ${LIST} -- v1.0.0`]]);
  assert.match(compare('{ "comment": "by hand" }').said, /not made by this workflow/);
  // One of the two jobs always runs, and never both.
  const { jobs } = parse(made(t, NPM).text);
  assert.equal(
    jobs['still-right'].if,
    `github.event_name == 'release' && contains(github.event.release.assets.*.name, '${LIST}')`,
  );
});

test('a locked release is explained, and nothing is ever replaced in a published one', onLinux, (t) => {
  const locked = run(t, NPM, { LOCKED: '1' });
  assert.ok(!locked.ok);
  assert.match(locked.said, /If your releases are locked once they are published, begin the next one with/);
  assert.deepEqual(releases(locked), [UPLOAD]);
  const several = run(t, NPM, { DRAFT: 'true main\nfalse main\n' });
  assert.match(several.said, /several releases with this tag/);
  assert.deepEqual([several.ok, releases(several)], [false, []]);
});

test('no list is added that would be wrong', onLinux, (t) => {
  const actions =
    '{"packages":[{"externalRefs":[{"referenceLocator":"pkg:githubactions/a@1"}]},{"name":"b"}]}';
  const cases: [facts: Record<string, string>, said: RegExp][] = [
    [{ TAGGED: 'old' }, /not the newest state/],
    [{ REPORT: '' }, /wrote no list with components/],
    [{ REPORT: actions }, /wrote no list with components/],
    ...['', '--clobber', 'v1 x', 'v1"; id #', 'v1$(id)', 'v1?a=b', 'v1\nCOMMIT=x'].map(
      (TAG): [Record<string, string>, RegExp] => [{ TAG }, /Only letters, digits/],
    ),
  ];
  for (const [facts, said] of cases) {
    const ran = run(t, PYTHON, facts);
    assert.match(ran.said, said, JSON.stringify(facts));
    assert.deepEqual([ran.ok, releases(ran)], [false, []]);
  }
});
