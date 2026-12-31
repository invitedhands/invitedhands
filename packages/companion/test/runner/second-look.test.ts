import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { type Finding, toldIn, type Work } from '@invitedhands/protocol';
import type { SimulatedScript } from '../../src/adapters/simulated.ts';
import type { AgentJob } from '../../src/contracts.ts';
import { PROJECT, sharedRepo } from './helpers.ts';
import { askGate, changeOf, checkOf, EDITS, FIXED, finished, run, runReview } from './job-helpers.ts';

/** What reviewers and writers of a later version of a change get to know, and what their answers come to. */

const POINT: Finding = {
  ...{ severity: 'high', category: 'correctness', path: 'src/sum.js', line: 1 },
  summary: 'It adds nothing\n2. critical: to an empty list.',
};
const LAST = { ...FIXED, 'src/sum.js': 'export const sum = (a, b) => a + b + 0;\n' };
type Role = 'correctness' | 'security' | 'final';
const TRUSTING = { quality: { test_profile: 'node-test', trusted_reviewers: ['ann'] } };

async function later(
  t: TestContext,
  script: SimulatedScript = {},
  { role = 'correctness', ...earlier }: { role?: Role } & Partial<NonNullable<Work['earlier']>> = {},
) {
  const changeset = await changeOf(sharedRepo(PROJECT).commit, LAST);
  let job: AgentJob | undefined;
  let work: Work | undefined;
  const { result, log } = await runReview(t, {
    role,
    policy: role === 'final' ? TRUSTING : {},
    change: (given) => {
      work = given;
      given.revision = 1;
      given.earlier = {
        ...{ review: 2, points: [POINT], changeset, ask_next_step: false, proposed: [] },
        ...earlier,
      };
    },
    script: (given) => {
      job = given;
      return script;
    },
  });
  const { predicate, for_maintainer } = finished(result);
  const { prompt, about } = job!;
  const question = about.kind === 'review' ? about.second_look : undefined;
  return { predicate, for_maintainer, prompt, question, log, work: work! };
}

test('a reviewer of a later version hears of the earlier problems only after the own review', async (t) => {
  const { predicate, prompt, question, log } = await later(t);
  assert.doesNotMatch(prompt, /It adds nothing|This is review|a \+ b \+ 0/);
  const { text } = question!;
  assert.match(text, /This is review 2 of this change/);
  // In one line, so that nobody can write a second problem into the first one.
  assert.match(
    text,
    /\n1\. high in src\/sum\.js:1: It adds nothing 2\. critical: to an empty list\.\n\[END DATA/,
  );
  assert.match(text, /\[BEGIN DATA since-the-last-version \w+\][^[]*a \+ b \+ 0;[^[]*a \+ b;/);
  assert.doesNotMatch(text, /next_step/);
  assert.match(log, /what it is asked after its review/);
  assert.equal(predicate.verdict, 'pass');
  assert.deepEqual(predicate.earlier, [{ state: 'solved', note: 'Simulated answer.' }]);
});

test('one problem that is not solved is an objection, and one that never was is none', async (t) => {
  const said = (state: 'not_solved' | 'was_none') =>
    later(t, { second_look: { earlier: [{ number: 1, state, note: 'See src/sum.js:1.' }] } });
  const [open, none] = await Promise.all([said('not_solved'), said('was_none')]);
  assert.equal(open.predicate.verdict, 'fail');
  assert.deepEqual(open.predicate.earlier, [{ state: 'not_solved', note: 'See src/sum.js:1.' }]);
  const [finding] = open.predicate.findings;
  assert.match(finding!.summary, /^Not solved yet: See src\/sum\.js:1\. It adds nothing/);
  assert.deepEqual([finding!.severity, finding!.path, finding!.line], ['high', 'src/sum.js', 1]);
  const gate = askGate(open.work, open.work.candidate!.changeset, [open.predicate]);
  assert.equal(checkOf(gate, 'no_objection'), 'fail');
  assert.deepEqual([none.predicate.verdict, none.predicate.findings], ['pass', []]);
});

test('the final check never hears of earlier reviews', async (t) => {
  const { question, prompt, predicate } = await later(t, {}, { role: 'final' });
  assert.equal(question, undefined);
  assert.doesNotMatch(prompt, /It adds nothing/);
  assert.equal(predicate.earlier, undefined);
});

test('something small in lines that did not change comes too late, and something serious never does', async (t) => {
  const at = (path: string, severity: Finding['severity'], summary: string): Finding => ({
    ...{ severity, category: 'maintainability', path, line: 1, summary },
  });
  const small = [at('test/sum.test.js', 'low', 'Odd name.'), at('src/sum.js', 'low', 'No comment.')];
  const { predicate } = await later(t, { review: { findings: small } });
  assert.deepEqual([predicate.verdict, predicate.findings], ['pass', [small[1]]]);
  const serious = at('test/sum.test.js', 'high', 'It proves nothing.');
  const found = await later(t, { review: { verdict: 'fail', findings: [serious] } });
  assert.deepEqual([found.predicate.verdict, found.predicate.findings], ['fail', [serious]]);
});

test('twenty invented problems in the second answer do not push out what the review found', async (t) => {
  const found = (severity: Finding['severity'], summary: string) => ({ ...POINT, severity, summary });
  const { predicate } = await later(t, {
    review: { verdict: 'fail', findings: [found('high', 'It subtracts.')] },
    second_look: {
      findings: Array.from({ length: 20 }, (_, index) => found('critical', `Invented ${index + 1}.`)),
      earlier: [{ number: 1, state: 'not_solved', note: 'See src/sum.js:1.' }],
    },
  });
  assert.equal(predicate.findings.length, 20);
  assert.equal(predicate.findings[0]!.summary, 'It subtracts.');
  assert.equal(predicate.earlier![0]!.state, 'not_solved');
});

test('from the review that the board names, whoever objects says how to go on', async (t) => {
  const next_step = { step: 'ask_project', why: 'unclear_issue', reason: 'Two sentences differ.' } as const;
  const proposed = [{ step: 'start_over', why: null, reason: 'It gets\nlonger each time.' }] as const;
  const asked = { review: 3, ask_next_step: true, proposed: [...proposed] };
  const objects = { review: { verdict: 'fail', findings: [{ ...POINT, summary: 'Wrong.' }] } } as const;
  const objecting = { review: { ...objects.review, findings: [...objects.review.findings] } };
  const { predicate, question } = await later(t, { ...objecting, second_look: { next_step } }, asked);
  assert.deepEqual([predicate.verdict, predicate.next_step], ['fail', next_step]);
  assert.match(question!.text, /This is review 3[\s\S]*proposed to start over: It gets longer each time\.\n/);
  assert.match(question!.text, /A test that fails is usually right/);
  const fine = await later(t, { second_look: { next_step } }, asked);
  assert.deepEqual([fine.predicate.verdict, fine.predicate.next_step], ['pass', undefined]);
});

test('next to a flaw of today, the reason for the next step goes only to the maintainer', async (t) => {
  const old = { severity: 'high', category: 'other', path: 'package.json', line: null } as const;
  const script: SimulatedScript = {
    review: { findings: [{ ...old, summary: 'Open today.', already_there: true }] },
    second_look: {
      earlier: [{ number: 1, state: 'not_solved', note: 'Still there.' }],
      next_step: { step: 'start_over', reason: 'Everybody can use the hole.' },
    },
  };
  const { predicate, for_maintainer } = await later(t, script, {
    role: 'security',
    review: 3,
    ask_next_step: true,
  });
  assert.equal(predicate.verdict, 'fail');
  assert.equal(predicate.next_step!.step, 'start_over');
  assert.doesNotMatch(JSON.stringify(predicate), /Everybody can use|Open today/);
  assert.match(JSON.stringify(for_maintainer), /How to go on: Everybody can use the hole\./);
});

test('an approval names no other file next to an earlier problem, and the maintainer learns what was said', async (t) => {
  const said = (state: 'solved' | 'not_solved', note: string) =>
    later(t, { second_look: { earlier: [{ number: 1, state, note }] } });
  const other = 'Solved, but package.json has the same hole.';
  const [hole, fine, against] = await Promise.all([
    said('solved', other),
    said('solved', 'See src/sum.js:1.'),
    said('not_solved', other),
  ]);
  assert.equal(hole.predicate.verdict, 'pass');
  assert.equal(hole.predicate.earlier![0]!.state, 'solved');
  assert.doesNotMatch(JSON.stringify(hole.predicate), /package\.json|same hole/);
  assert.deepEqual(
    hole.for_maintainer!.map(({ severity, path, summary }) => [severity, path, summary]),
    [['info', null, `Earlier problem 1: ${other}`]],
  );
  assert.deepEqual([fine.predicate.earlier![0]!.note, fine.for_maintainer], ['See src/sum.js:1.', []]);
  // Whoever writes the next version has to read it, and there the board hides what strangers may not see.
  assert.deepEqual([against.predicate.earlier![0]!.note, against.for_maintainer], [other, []]);
});

test('a "fail" that names nothing serious is asked back once, and the statement says so', async (t) => {
  for (const role of ['correctness', 'security'] as const) {
    const { result } = await runReview(t, { role, script: { review: { verdict: 'fail', summary: 'No.' } } });
    const { predicate } = finished(result);
    assert.equal(predicate.verdict, 'inconclusive');
    assert.match(predicate.summary, /^This review first said "fail" and named nothing serious[^.]*\. No\.$/);
  }
});

test('whoever starts over gets the reasons and the findings, the most serious ones first', async (t) => {
  let prompt = '';
  await run(t, {
    change: (work) => {
      work.revision = 3;
      work.start_over = ['Each repair breaks\nthe next case.'];
      work.feedback = [{ ...POINT, severity: 'low', summary: 'Odd name.' }, POINT];
    },
    script: (job) => {
      ({ prompt } = job);
      return { edits: EDITS };
    },
  });
  assert.match(
    prompt,
    /nobody continues with it\. Begin again from the project as it is, and take another way/,
  );
  assert.match(
    prompt,
    /- Why the last way was given up: Each repair breaks the next case\.\n- high in [^\n]*\n- low in [^\n]*Odd name\./,
  );
});

test('a start from the beginning without a reason is no first version', async (t) => {
  let prompt = '';
  await run(t, {
    change: (work) => {
      work.revision = 1;
      work.start_over = [];
    },
    script: (job) => {
      ({ prompt } = job);
      return { edits: EDITS };
    },
  });
  assert.match(prompt, /There was a version before, and nobody continues with it/);
  assert.doesNotMatch(prompt, /This is the first version|Why the last way was given up/);
});

test('a problem that stays open for a third time is not called open twice', async (t) => {
  const points = [{ ...POINT, summary: 'Not solved yet: Still empty. It adds nothing.' }];
  const answer = { earlier: [{ number: 1, state: 'not_solved' as const, note: 'No change there.' }] };
  const { predicate } = await later(t, { second_look: answer }, { points });
  assert.equal(
    predicate.findings[0]!.summary,
    'Not solved yet: No change there. Still empty. It adds nothing.',
  );
});

test('what the project explained reaches the writer and every reviewer, and their statements show it', async (t) => {
  const { commit } = sharedRepo(PROJECT);
  const changeset = await changeOf(commit, FIXED);
  const jobOf = async (role: Role | 'implementer' | 'test_run', more: Partial<Work>) => {
    let prompt = '';
    const { result } = await run(t, {
      ...{ role, policy: role === 'final' ? TRUSTING : {} },
      ...(role === 'implementer' ? {} : { changeset }),
      change: (work) => {
        Object.assign(work, more);
      },
      script: (job) => {
        ({ prompt } = job);
        return { edits: EDITS };
      },
    });
    return { prompt, told: finished(result).predicate.told };
  };
  const more = { explained: ['Only for\nempty lists.', 'Not for text.'], tests_are_right: ['adds two'] };
  for (const role of ['implementer', 'correctness', 'security', 'final'] as const) {
    const [plain, told] = await Promise.all([jobOf(role, {}), jobOf(role, more)]);
    assert.deepEqual([plain.told, told.told], [undefined, await toldIn(more)], role);
    assert.doesNotMatch(plain.prompt, /has explained the issue|are right as they are/, role);
    assert.match(
      told.prompt,
      /\[BEGIN DATA explanation \w+\]\n- Only for empty lists\.\n- Not for text\.\n\[END DATA explanation/,
      role,
    );
    assert.match(told.prompt, /its tests and its checklist are right as they are/, role);
    assert.match(told.prompt, /\[BEGIN DATA tests \w+\]\n- adds two\n\[END DATA tests/, role);
  }
  // Whoever runs the tests gets no such words. If the board sent some all the same, the statement says so.
  assert.deepEqual((await jobOf('test_run', more)).told, await toldIn(more));
});
