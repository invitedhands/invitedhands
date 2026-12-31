import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { SimulatedScript } from '../../src/adapters/index.ts';
import type { AgentJob } from '../../src/contracts.ts';
import {
  aboutTheReadings,
  type FileAnswers,
  type HowOftenRead,
  type OwnResult,
} from '../../src/own/index.ts';
import { FIX, laterRepo, PROJECT } from './helpers.ts';
import { EDITS } from './job-helpers.ts';
import { hub, type OwnOutcome, outcome, runOwnJob } from './own-helpers.ts';

/** A yes for single files that are off limits, and how often a change is read. */

const FLOW = '.github/workflows/x.yml';
const isAuthor = ({ role }: AgentJob): boolean => role === 'implementer';
const OBJECTS = {
  verdict: 'fail' as const,
  findings: [
    {
      severity: 'high' as const,
      category: 'other' as const,
      summary: 'It hides an error.',
      path: FLOW,
      line: 1,
    },
  ],
};
type Asks = Extract<OwnResult, { outcome: 'asks' }>;

/** Goes on with the job after the person has answered. */
async function answer(
  t: TestContext,
  asked: OwnOutcome,
  files: FileAnswers,
  script: SimulatedScript | ((job: AgentJob) => SimulatedScript),
): Promise<OwnOutcome> {
  const { progress } = outcome(asked, 'asks');
  return runOwnJob(t, { files: PROJECT, script, job: asked.job, options: { progress, files } });
}
const yesTo = ({ files }: Asks): FileAnswers => ({
  yes: files.map(({ path, after }) => ({ path, after })),
  no: [],
});

test('a change to a file that is off limits waits for a yes, and then nothing is written twice', async (t) => {
  const script = (job: AgentJob): SimulatedScript =>
    isAuthor(job) ? { edits: { ...EDITS, [FLOW]: 'on: push\njobs: {}\n' } } : {};
  const first = await runOwnJob(t, { files: PROJECT, script });
  const asks = outcome(first, 'asks');
  assert.deepEqual(
    asks.files.map(({ path, is_off_limits }) => [path, is_off_limits]),
    [[FLOW, true]],
  );
  assert.equal(first.told.length, 1, 'nobody reads it before the answer');
  assert.ok(
    asks.progress.written?.changeset.files.some(({ path }) => path === FLOW),
    'to show it',
  );

  const again = await runOwnJob(t, {
    ...{ files: PROJECT, script, job: first.job },
    options: { progress: asks.progress },
  });
  assert.deepEqual([outcome(again, 'asks').files.length, again.told.length], [1, 0], 'no answer is no yes');

  const second = await answer(t, first, yesTo(asks), script);
  const done = outcome(second, 'written');
  assert.deepEqual([done.accepted, done.tries], [true, 1]);
  assert.deepEqual(done.allowed_files, yesTo(asks).yes);
  assert.deepEqual(
    second.told.map(({ role }) => role),
    ['final', 'security'],
    'such a file is read twice',
  );
});

test('a yes counts for the content that was shown and for no other', async (t) => {
  let written = 0;
  const script = (job: AgentJob): SimulatedScript =>
    isAuthor(job)
      ? { edits: { ...EDITS, [FLOW]: `on: push\njobs: {}\n# ${written++}\n` } }
      : { review: OBJECTS };
  const first = await runOwnJob(t, { files: PROJECT, script });
  const asks = outcome(first, 'asks');
  const second = outcome(await answer(t, first, yesTo(asks), script), 'asks');
  assert.notEqual(second.files[0]!.after, asks.files[0]!.after);
});

test('after a no the change is written without the file, or not at all', async (t) => {
  const no = { yes: [], no: [FLOW] };
  const stubborn = { edits: { ...EDITS, [FLOW]: 'on: push\njobs: {}\n' } };
  const first = await runOwnJob(t, { files: PROJECT, script: stubborn });
  const without = await answer(t, first, no, { edits: EDITS });
  assert.match(
    without.told[0]!.prompt,
    /The maintainer does not want \.github\/workflows\/x\.yml to be changed/,
  );
  assert.deepEqual(outcome(without, 'written').allowed_files, []);
  const { code } = outcome(await answer(t, first, no, stubborn), 'stopped');
  assert.equal(code, 'checks_failed');
  const both = { yes: yesTo(outcome(first, 'asks')).yes, no: [FLOW] };
  assert.deepEqual(outcome(await answer(t, first, both, { edits: EDITS }), 'written').allowed_files, []);
});

test('nobody is asked about what gets installed, keys, or the file with the rules', async (t) => {
  const paths = [
    'package.json',
    'tools/requirements-dev.txt',
    'Brewfile.lock.json',
    ...['src/App/packages.lock.json', 'app/gradle.lockfile', 'libs.versions.toml', 'uv.toml', 'Project.toml'],
    ...['DESCRIPTION', 'cpanfile', 'dub.selections.json', 'demo.opam', 'demo.podspec', 'foundry.toml'],
    'package.yaml',
    'gems.rb',
    'tools/pixi.toml',
    'Cartfile',
    'paket.dependencies',
    '.env.example',
    '.github/ai-contributions.yml',
  ];
  const one = async (path: string): Promise<void> => {
    const { result } = await runOwnJob(t, {
      ...{ files: PROJECT, script: { edits: { [path]: 'version: 1\n' } } },
      options: { files: { yes: [{ path, after: null }], no: [] } },
    });
    assert.equal(outcome({ result }, 'stopped').code, 'checks_failed', path);
  };
  await Promise.all(paths.map(one));
});

test('a question comes for every such file, also when the list for volunteers does not have it', async (t) => {
  const paths = ['install.sh', 'docs/--checkpoint-action=exec=x.md'];
  const edits = Object.fromEntries(paths.map((path) => [path, 'x\n']));
  const { result } = await runOwnJob(t, { files: PROJECT, script: { edits } });
  const { files } = outcome({ result }, 'asks');
  assert.deepEqual(files.map(({ path }) => path).toSorted(), paths.toSorted());
});

test('the maintainer decides how often a change is read, and the report says it', async (t) => {
  const calm = {
    ...PROJECT,
    '.github/workflows/test.yml': 'on: push\npermissions: {contents: read}\njobs: {}\n',
  };
  const unclear = {
    ...PROJECT,
    '.github/workflows/release.yml':
      // biome-ignore lint/suspicious/noTemplateCurlyInString: this is how a workflow writes it
      'on: push\njobs: {a: {runs-on: ubuntu-latest, env: {T: "${{ secrets.T }}"}, steps: [{run: cdk deploy}]}}\n',
  };
  const risky = {
    ...PROJECT,
    '.github/ai-contributions.yml': 'version: 1\nenabled: true\nabout: {risk: high}\n',
  };
  const MISSING =
    ' The list of what to look at first may miss something: a workflow with secrets starts something that this program cannot follow.';
  const TWICE = 'twice, the second time only for whether it is safe';
  for (const [files, how, says] of [
    [calm, undefined, 'once.'],
    [unclear, 'when_it_matters', `once.${MISSING}`],
    [risky, 'when_it_matters', `${TWICE}.`],
    [calm, 'always_twice', `${TWICE}.`],
    [risky, 'always_once', 'once, because you chose one reading for every change.'],
  ] as [Record<string, string>, HowOftenRead | undefined, string][]) {
    const { result } = await runOwnJob(t, {
      ...{ files, script: { edits: EDITS } },
      options: how ? { how_often_read: how } : {},
    });
    const done = outcome({ result }, 'written');
    assert.equal(done.accepted, true);
    assert.equal(aboutTheReadings(done), `Your AI read this change ${says}`);
  }
});

test('both readers look before a change goes back, and the author gets one list', async (t) => {
  let written = 0;
  const found = (summary: string): SimulatedScript => ({
    review: { ...OBJECTS, findings: [{ ...OBJECTS.findings[0]!, path: 'src/sum.js', summary }] },
  });
  const script = (job: AgentJob): SimulatedScript => {
    if (isAuthor(job)) return { edits: { ...EDITS, 'src/sum.js': `${FIX}// ${++written}\n` } };
    if (written > 1) return {};
    return found(job.role === 'final' ? 'It is slow.' : 'It leaks.');
  };
  const { result, told } = await runOwnJob(t, {
    ...{ files: PROJECT, script, options: { how_often_read: 'always_twice' } },
  });
  const round = ['implementer', 'final', 'security'];
  assert.deepEqual(
    told.map(({ role }) => role),
    [...round, ...round],
  );
  assert.match(told[3]!.prompt, /: It is slow\.\n- high in src\/sum\.js:1: It leaks\.\n/);
  assert.ok(outcome({ result }, 'written').accepted);
});

test('a no never takes away an earlier change that could be read', async (t) => {
  let written = 0;
  const script = (job: AgentJob): SimulatedScript =>
    isAuthor(job)
      ? { edits: written++ === 0 ? EDITS : { ...EDITS, [FLOW]: 'on: push\n' } }
      : { review: { ...OBJECTS, findings: [{ ...OBJECTS.findings[0]!, path: 'src/sum.js' }] } };
  const first = await runOwnJob(t, { files: PROJECT, script });
  const done = outcome(await answer(t, first, { yes: [], no: [FLOW] }, script), 'written');
  assert.deepEqual([done.accepted, done.allowed_files, done.changeset.files.length], [false, [], 2]);
});

test('a pull request of a member is read once', async (t) => {
  const repo = laterRepo(t, PROJECT, { ...PROJECT, 'src/sum.js': FIX });
  const pull = {
    ...{ title: 'Faster sum', body: 'No change.', user: { login: 'friend' }, author_association: 'MEMBER' },
    ...{ base: { ref: 'main', sha: 'a'.repeat(40) }, head: { sha: repo.commit } },
  };
  const github = hub({ pulls: { 45: pull }, merge_base: repo.before });
  const { result } = await runOwnJob(t, { request: { kind: 'check', number: 45 }, github, repo });
  assert.equal(outcome({ result }, 'checked').readings.length, 1);
});
