import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { SimulatedScript } from '../../src/adapters/index.ts';
import type { AgentJob } from '../../src/contracts.ts';
import { PROJECT } from './helpers.ts';
import { block, EDITS, FIXED, finished, type Outcome, run, runReview, type Setup } from './job-helpers.ts';

/** What the maintainer says about the project itself, and what an answer may say in public. */

const ABOUT = {
  purpose: 'Counts the visitors of a club house.',
  risk: 'low',
  threats: 'Nobody may read who was there.',
  threat_model: 'docs/threats.md',
  stage: 'maintenance',
  priorities: ['simplicity', 'performance'],
  supports: ['Node 24'],
  standards: ['WCAG 2.2'],
  not_wanted: ['Dark mode', 'Reports about passwords'],
  examples: ['src/sum.js'],
};
const DOCS = { 'docs/threats.md': '# Threats\nThe list on the wall.\n' };
const FILES = { ...PROJECT, ...DOCS };

type Role = 'implementer' | 'correctness' | 'security';

async function asked(
  t: TestContext,
  role: Role,
  about: object,
  setup: Setup = {},
): Promise<{ prompt: string; outcome: Outcome }> {
  let prompt = '';
  const script = (job: AgentJob): SimulatedScript => {
    prompt = job.prompt;
    return role === 'implementer' ? { edits: EDITS } : {};
  };
  const all = { role, files: FILES, policy: { about }, script, ...setup };
  const outcome =
    role === 'implementer' ? await run(t, all) : await runReview(t, { ...all, to: { ...FIXED, ...DOCS } });
  return { prompt, outcome };
}

test('everybody learns what the project is for, and whoever looks for harm never hears that little is at stake', async (t) => {
  const [author, correctness, security] = await Promise.all(
    (['implementer', 'correctness', 'security'] as const).map((role) => asked(t, role, ABOUT)),
  );
  for (const { prompt } of [author!, correctness!, security!]) {
    const said = block(prompt, 'about-the-project');
    assert.match(said, /^What it is for, who uses it and where it runs: Counts the visitors/);
    assert.match(said, /^- Dark mode$/m);
    assert.match(prompt, /Nothing that works today may change, only repairs are welcome/);
    assert.match(prompt, /File docs\/threats\.md:\n# Threats\nThe list on the wall\./, 'with the guidelines');
  }
  assert.match(author!.prompt, /choose the simplest thing that works/);
  assert.match(correctness!.prompt, /a missing defence that this project does not need is no fault/);
  assert.doesNotMatch(security!.prompt, /How much is at stake|Little happens|no fault/);

  assert.match(author!.prompt, /Read the files that show how work should look first/);
  for (const { prompt } of [correctness!, security!]) {
    assert.doesNotMatch(prompt, /Files that show how work should look/, 'examples are for authors');
    assert.match(prompt, /What is not wanted is never a reason to keep quiet\. Report every problem/);
  }
});

test('a lot at stake is said to everybody, and nothing is made up for a maintainer who said nothing', async (t) => {
  const high = await asked(t, 'security', { risk: 'high' });
  assert.match(high.prompt, /Expect skilled attackers with time and money/);
  const silent = await run(t, { role: 'implementer', script: { edits: EDITS } });
  assert.match(silent.log, /\(The maintainer said nothing about the project itself\.\)/);
});

test('a file that the maintainer names and that does not exist is noted, and the job goes on', async (t) => {
  const { outcome } = await asked(t, 'implementer', {
    threat_model: 'docs/none.md',
    examples: ['src/gone.js'],
  });
  finished(outcome.result);
  assert.match(outcome.log, /and not found\ndocs\/none\.md\nsrc\/gone\.js\n/);
});

test('every reviewer hears what is public, and that is more for a pull request that exists already', async (t) => {
  for (const role of ['correctness', 'security'] as const) {
    const ordinary = await asked(t, role, ABOUT);
    assert.match(ordinary.prompt, /approvals are public\. A flaw that was in the project before this change/);
    assert.doesNotMatch(ordinary.prompt, /an objection is as well/);
    const existing = await asked(t, role, ABOUT, { type: 'pull_request' });
    assert.match(existing.prompt, /approvals are public, and an objection is as well/);
    for (const { prompt } of [ordinary, existing])
      assert.match(prompt, /only (?:the maintainer reads|to the maintainer)/);
  }
});

const found = (path: string | null, severity = 'medium'): object => ({
  ...{ severity, category: 'injection', path, line: null, summary: `Open today: ${path}.` },
});

/** The flaw is in line 20, far enough from line 1, which the change touches. */
const OLD_SUM = `export const sum = (a, b) => a - b;${'\n'.repeat(19)}export const run = (text) => eval(text);\n`;
/** Longer than one remark may be. */
const SUMMARY = `The change is right. ${'The other file is open today. '.repeat(30)}`.trim();

test('a remark about code outside of the change goes only to the maintainer, unless an author has to learn from it', async (t) => {
  for (const type of ['bugfix', 'pull_request'] as const)
    for (const [verdict, public_, aside] of [
      ['pass', ['src/sum.js'], ['package.json', null]],
      ['inconclusive', ['src/sum.js'], ['package.json', null]],
      // Everybody reads the report about a pull request, and only the author reads why the work of a volunteer failed.
      type === 'pull_request'
        ? ['fail', ['src/sum.js'], ['package.json', null]]
        : ['fail', ['src/sum.js', 'package.json', null], []],
    ] as const) {
      // Without something serious in the change, a "fail" would be none.
      const first = found('src/sum.js', verdict === 'fail' ? 'high' : 'medium');
      const findings = [first, found('package.json'), found(null, 'low')];
      const script = { review: { verdict, findings, summary: SUMMARY } } as SimulatedScript;
      const { result, log, progress } = await runReview(t, { role: 'security', type, script });
      const { predicate, for_maintainer = [] } = finished(result);
      assert.equal(predicate.verdict, verdict);
      // After the findings comes what the reviewer wrote in the summary.
      const words = for_maintainer.slice(aside.length).map(({ summary }) => summary);
      assert.deepEqual(
        [predicate.findings, for_maintainer.slice(0, aside.length)].map((list) =>
          list.map(({ path }) => path),
        ),
        [public_, aside],
      );
      assert.equal(words.join(' '), aside.length > 0 ? SUMMARY : '');
      assert.equal(predicate.summary.includes(SUMMARY), aside.length === 0);
      assert.equal(/only for the maintainer[\s\S]*Open today: package\.json/.test(log), aside.length > 0);
      assert.equal(/goes only to the maintainer/.test(progress.join()), aside.length > 0);
    }
  const script = {
    review: { verdict: 'pass', findings: [found('package.json', 'high')], summary: SUMMARY },
  } as SimulatedScript;
  const serious = async (type: 'bugfix' | 'pull_request') =>
    finished((await runReview(t, { role: 'security', type, script })).result);
  const { predicate, for_maintainer } = await serious('bugfix');
  assert.deepEqual([predicate.verdict, for_maintainer], ['fail', []], 'something serious always objects');
  const report = await serious('pull_request');
  assert.deepEqual([report.predicate.verdict, report.predicate.findings], ['fail', []]);
  assert.match(report.predicate.summary, /objects to this change/, 'and still does when nobody may read why');
  assert.equal(report.for_maintainer![0]!.severity, 'high');
});

test('the word of a reviewer decides who reads about a flaw, and its place whether that stops the change', async (t) => {
  const setup = { role: 'security', files: { ...PROJECT, 'src/sum.js': OLD_SUM } } as const;
  const to = { ...FIXED, 'src/sum.js': OLD_SUM.replace('a - b', 'a + b') };
  const answer = async (finding: object, rest: object = {}) => {
    const findings = [{ ...found('src/sum.js', 'critical'), already_there: true, ...finding }];
    const script = { review: { verdict: 'pass', findings, summary: SUMMARY, ...rest } } as SimulatedScript;
    return finished((await runReview(t, { ...setup, to, script })).result);
  };
  const [below, elsewhere, onlyOld, another, changed, noLine, noSuchLine, unsure, small, notSaid] =
    await Promise.all([
      answer({ line: 20 }),
      answer({ path: 'package.json', line: null }),
      answer({ line: 20 }, { verdict: 'fail' }),
      answer({ line: 20 }, { verdict: 'fail', issue_reproduced: 'no' }),
      answer({ line: 1 }),
      answer({ line: null }),
      answer({ line: 22 }),
      answer({ line: 1 }, { verdict: 'inconclusive' }),
      answer({ line: 1, severity: 'medium' }),
      answer({ line: 20, already_there: false }),
    ]);
  for (const [{ predicate, for_maintainer }, verdict, place] of [
    [below!, 'pass', ['src/sum.js', 20]],
    [elsewhere!, 'pass', ['package.json', null]],
    // It is no reason against the change. But nobody turns the "fail" of a reviewer into an approval.
    [onlyOld!, 'inconclusive', ['src/sum.js', 20]],
    [another!, 'fail', ['src/sum.js', 20]],
    // The service takes no private remark about a line that is new, so there the place stands in the words.
    [changed!, 'fail', [null, null]],
    [noLine!, 'fail', [null, null]],
    [noSuchLine!, 'fail', [null, null]],
    [unsure!, 'fail', [null, null]],
    [small!, 'pass', [null, null]],
  ] as const) {
    assert.deepEqual([predicate.verdict, predicate.findings], [verdict, []]);
    assert.doesNotMatch(JSON.stringify(predicate), /open today/i);
    const [first] = for_maintainer!;
    assert.deepEqual([first!.path, first!.line], place);
    assert.match(first!.summary, place[0] === null ? /^src\/sum\.js(:1|:22)?: Open today/ : /^Open today/);
    assert.equal('already_there' in first!, false);
  }
  assert.deepEqual([notSaid!.predicate.verdict, notSaid!.for_maintainer], ['fail', []]);
  assert.equal(notSaid!.predicate.findings[0]!.path, 'src/sum.js');
});

test('when the maintainer cannot get every remark, the least serious ones are missing and it says so', async (t) => {
  const old = (severity: string) => ({ ...found('package.json', severity), already_there: true });
  const findings = [...Array.from({ length: 18 }, () => old('low')), old('medium'), old('critical')];
  const script = { review: { verdict: 'pass', findings, summary: 'One hole.' } } as SimulatedScript;
  const { predicate, for_maintainer } = finished((await runReview(t, { role: 'security', script })).result);
  assert.equal(predicate.verdict, 'pass');
  assert.deepEqual(
    for_maintainer!.map(({ severity }) => severity),
    ['critical', 'medium', ...Array(17).fill('low'), 'info'],
  );
  assert.match(for_maintainer!.at(-1)!.summary, /^Not every remark had room here\.[^\n]*\nOne hole\./);
});

test('next to an objection, the author still learns which statement does not hold, and everybody else does not', async (t) => {
  const review_checklist = { security: ['Nobody gets in.', 'It is short.', 'It is fast.'] };
  const checklist = [
    { number: 1, holds: 'no', note: 'Too slow for a list.' },
    { number: 2, holds: 'yes', note: 'Open today, too.' },
  ];
  const third = { number: 3, holds: 'yes', note: 'Quick.' };
  const answer = async (type: 'bugfix' | 'pull_request', entries: object[]) => {
    const findings = [{ ...found('package.json', 'high'), already_there: true }];
    const script = { review: { verdict: 'fail', findings, checklist: entries } } as SimulatedScript;
    const setup = { role: 'security', type, policy: { review_checklist }, script } as const;
    return finished((await runReview(t, setup)).result);
  };
  for (const entries of [[...checklist, third], checklist]) {
    const [work, report] = await Promise.all([answer('bugfix', entries), answer('pull_request', entries)]);
    for (const { predicate, for_maintainer } of [work, report]) {
      assert.equal(predicate.verdict, 'fail');
      assert.doesNotMatch(JSON.stringify(predicate), /Open today/);
      const words = JSON.stringify(for_maintainer);
      assert.match(words, /Statement 1: Too slow for a list\..*Statement 2: Open today, too\./);
    }
    assert.match(JSON.stringify(work.predicate), /Too slow/);
    assert.doesNotMatch(JSON.stringify(report.predicate), /Too slow/);
  }
});

test('next to such a remark, the notes on the checklist go to the maintainer as well', async (t) => {
  const review_checklist = { security: ['Nobody gets in.', 'It is short.'] };
  const checklist = [1, 2].map((number) => ({ number, holds: 'yes', note: `Open today, ${number}.` }));
  const answer = async (findings: object[]) => {
    const script = { review: { verdict: 'pass', findings, checklist } } as SimulatedScript;
    const setup = { role: 'security', policy: { review_checklist }, script } as const;
    return finished((await runReview(t, setup)).result);
  };
  const [quiet, aside] = [await answer([]), await answer([found('package.json')])];
  assert.match(quiet.predicate.checklist![0]!.note, /Open today, 1/);
  assert.equal(aside.predicate.verdict, 'pass');
  assert.deepEqual(
    aside.predicate.checklist!.map(({ holds }) => holds),
    ['yes', 'yes'],
  );
  assert.doesNotMatch(JSON.stringify(aside.predicate), /Open today/);
  assert.match(
    JSON.stringify(aside.for_maintainer),
    /Statement 1: Open today, 1\..*Statement 2: Open today, 2\./,
  );
});

test('every signed statement says for which account the work is done, and none is made up', async (t) => {
  const options = { account: 4321 };
  const [author, reviewer, unknown] = await Promise.all([
    run(t, { role: 'implementer', script: { edits: EDITS }, options }),
    runReview(t, { role: 'security', options }),
    runReview(t, { role: 'security' }),
  ]);
  assert.deepEqual(
    [author, reviewer].map(({ result }) => finished(result).predicate.account),
    [4321, 4321],
  );
  assert.equal('account' in finished(unknown.result).predicate, false);
});

test('statements about the law come on top of all twenty that a maintainer may write', async (t) => {
  const security = Array.from({ length: 20 }, (_, index) => `Statement ${index + 1} holds.`);
  const policy = { cra: true, review_checklist: { security } };
  const { prompt, outcome } = await asked(t, 'security', ABOUT, { policy });
  const numbers = block(prompt, 'checklist').match(/^\d+\. /gm)!;
  assert.ok(numbers.length > 25, `${numbers.length}`);
  assert.equal(finished(outcome.result).predicate.checklist?.length, numbers.length);
});
