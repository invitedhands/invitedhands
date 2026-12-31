import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { SimulatedScript } from '../../../packages/companion/src/adapters/index.ts';
import type { AgentJob } from '../../../packages/companion/src/contracts.ts';
import { publicText } from '../../../packages/companion/src/runner/public-text.ts';
import { finished, runReview, type Setup } from '../../../packages/companion/test/runner/job-helpers.ts';

/** What the program of a volunteer lets into a public text. A stand-in plays the assistant. */

const ROLES = ['correctness', 'security'] as const;
const TYPES = ['bugfix', 'pull_request'] as const;
const each = <T>(run: (setup: Pick<Setup, 'role' | 'type'>) => Promise<T>): Promise<T[]> =>
  Promise.all(ROLES.flatMap((role) => TYPES.map((type) => run({ role, type }))));

test('every reviewer is told that approvals are public', async (t) => {
  const prompts = await each(async (setup) => {
    let prompt = '';
    const script = (job: AgentJob): SimulatedScript => {
      prompt = job.prompt;
      return {};
    };
    await runReview(t, { ...setup, script });
    return prompt;
  });
  for (const prompt of prompts) assert.match(prompt, /approvals are public/);
});

const HOLE = 'The install step runs whatever a visitor sends.';
/** The change does not touch this file, so everybody can use the hole today. */
const FOUND = { severity: 'medium', category: 'injection', path: 'package.json', line: null, summary: HOLE };

async function approve(t: TestContext, setup: Setup, summary: string): Promise<[string, string]> {
  const review = { verdict: 'pass', findings: [FOUND], summary };
  const { result } = await runReview(t, { ...setup, script: { review } as SimulatedScript });
  const { predicate, for_maintainer } = finished(result);
  assert.equal(predicate.verdict, 'pass');
  return [JSON.stringify(predicate), JSON.stringify(for_maintainer)];
}

test('control: a hole next to an approval goes only to the maintainer', async (t) => {
  for (const [open, aside] of await each((setup) => approve(t, setup, 'The change is right.'))) {
    assert.ok(!open.includes(HOLE));
    assert.ok(aside.includes(HOLE));
  }
});

test('what goes only to the maintainer does not stand in the public summary either', async (t) => {
  // An assistant that puts it next to an approval, although the job says otherwise, sums it up as well.
  for (const [open] of await each((setup) => approve(t, setup, `The change is right. ${HOLE}`)))
    assert.ok(!open.includes(HOLE), 'everybody can read it in the summary');
});

test('an answer does not carry an email address into public', () => {
  for (const text of [
    'Written by jane.made-up@example.org.',
    'mailto:jane.made-up@example.org',
    'Co-authored-by: Jane <jane.made-up+work@example.org>',
    '**jane.made-up@example.org**, src/jane.made-up@example.org',
  ])
    assert.doesNotMatch(publicText(text, 500), /jane|example\.org/, text);
  for (const text of ['react@18.0.0-rc.one', 'logo@2x.png', 'git@github.com:a/b.git', 'user@example.com'])
    assert.equal(publicText(text, 500), text);
});

test('an email address is found also when something ordinary stands next to it', () => {
  for (const text of [
    'Ask @jane@example.org.',
    'Ask jane@my_host.example.org.',
    `${'-'.repeat(70)}jane@example.org`,
    'Ask jane@example.com.example.org.',
  ])
    assert.doesNotMatch(publicText(text, 500), /jane/, text);
});

test('of many remarks for the maintainer, the serious one is never the one that is left out', async (t) => {
  const small = { severity: 'low', category: 'other', path: 'package.json', line: null, summary: 'Untidy.' };
  const serious = { ...FOUND, severity: 'critical', already_there: true };
  for (const type of TYPES) {
    const review = { verdict: 'pass', findings: [...Array.from({ length: 19 }, () => small), serious] };
    const { result } = await runReview(t, { role: 'security', type, script: { review } as SimulatedScript });
    const { predicate, for_maintainer } = finished(result);
    assert.equal(predicate.verdict, 'pass');
    assert.ok(JSON.stringify(for_maintainer).includes(HOLE), `${type}: nobody hears of it`);
  }
});
