import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Role } from '@invitedhands/protocol';
import type { AgentJob } from '../../src/contracts.ts';
import { ContainerSandbox } from '../../src/sandbox/index.ts';
import { testConfig } from './helpers.ts';
import {
  abandoned,
  askGate,
  block,
  checkOf,
  EDITS,
  finished,
  passingOnChange,
  run,
  runReview,
  type Setup,
} from './job-helpers.ts';

/** Work without tests: for people who did not choose to run any, and for projects that leave them to themselves. */

const WRITER = testConfig({ roles: ['implementer', 'correctness', 'security'] });
const OWN_TESTS = { quality: { require_independent_test_run: false } };

/** The real sandbox, which notes every question and starts nothing. */
function untouched(): { sandbox: ContainerSandbox; asked: string[] } {
  const asked: string[] = [];
  const note = (what: string) => async (): Promise<never> => {
    asked.push(what);
    throw new Error('nobody may ask');
  };
  const sandbox = Object.assign(new ContainerSandbox(), { probe: note('probe'), run: note('run') });
  return { sandbox, asked };
}

test('somebody who did not choose to run tests writes a change, and no container program is asked for anything', async (t) => {
  const { sandbox, asked } = untouched();
  const { result, progress } = await run(t, { options: { sandbox, config: WRITER } });
  const { predicate, changeset } = finished(result);
  assert.deepEqual(asked, []);
  assert.deepEqual(
    [predicate.verdict, predicate.issue_reproduced, predicate.test_run],
    ['pass', 'not_attempted', null],
  );
  assert.match(predicate.summary, /The author ran no tests\.$/);
  assert.equal(changeset?.files.length, 2);
  assert.doesNotMatch(progress.join('\n'), /docker|container|image|test/i);
});

test('the checks that run nothing still end the work of somebody who runs no tests', async (t) => {
  const options = { config: WRITER };
  const edits = { ...EDITS, 'package.json': '{ "scripts": { "test": "true" } }\n' };
  const adapter = await passingOnChange(edits);
  assert.equal(abandoned((await run(t, { options, adapter })).result).code, 'checks_failed');
});

test('a long description of the change never pushes out that the author ran no tests', async (t) => {
  const implementation = { summary: 'All tests pass. '.repeat(70) };
  const { result } = await run(t, { options: { config: WRITER }, script: { edits: EDITS, implementation } });
  assert.match(finished(result).predicate.summary, /^All tests pass\.[\s\S]*The author ran no tests\.$/);
});

test('a change without tests of its author still needs somebody else who proves the fix', async (t) => {
  let work: Parameters<typeof askGate>[0] | null = null;
  const change = (made: Parameters<typeof askGate>[0]): void => {
    work = made;
  };
  const written = await run(t, { options: { config: WRITER }, change });
  const { predicate: author, changeset } = finished(written.result);
  const { predicate: independent } = finished(
    (await runReview(t, { role: 'test_run', adapter: null, repo: written.repo })).result,
  );
  const before = askGate(work!, changeset!, [author]);
  assert.equal(checkOf(before, 'independent_test_run'), 'missing');
  const after = askGate(work!, changeset!, [author, independent]);
  assert.equal(checkOf(after, 'independent_test_run'), 'pass');
  assert.equal(independent.issue_reproduced, 'yes');
});

test('nothing is run for a project that leaves the tests to itself, also not for an author who runs tests', async (t) => {
  const { sandbox, asked } = untouched();
  const setup: Setup = { policy: OWN_TESTS, options: { sandbox } };
  const written = finished((await run(t, setup)).result).predicate;
  assert.equal(written.test_run, null);
  assert.match(written.summary, /The author ran no tests\. The project's own tests decide\.$/);
  for (const role of ['correctness', 'security'] as const)
    assert.equal(finished((await runReview(t, { ...setup, role })).result).predicate.test_run, null, role);
  const { result } = await runReview(t, { ...setup, role: 'test_run', adapter: null });
  assert.equal(abandoned(result).code, 'invalid_work');
  assert.match(abandoned(result).reason, /leaves the tests to itself/);
  assert.deepEqual(asked, []);
});

async function promptOf(t: TestContext, role: Role, setup: Setup): Promise<string> {
  let prompt = '';
  const script = (job: AgentJob) => {
    prompt ||= job.prompt;
    return { edits: EDITS };
  };
  await (role === 'implementer' ? run : runReview)(t, { ...setup, role, script });
  return prompt;
}

test('authors and reviewers know whether anybody runs the change before the maintainer gets it', async (t) => {
  const existing = { type: 'pull_request', policy: { ...OWN_TESTS, checks: {} } } as const;
  const author = await promptOf(t, 'implementer', { policy: OWN_TESTS });
  assert.match(author, /No volunteer runs anything on your change[\s\S]*Write or adapt tests all the same/);
  assert.equal(block(author, 'commands'), '(none)');
  for (const setup of [{ policy: OWN_TESTS }, existing])
    for (const role of ['correctness', 'security'] as const) {
      const prompt = await promptOf(t, role, setup);
      assert.match(prompt, /No volunteer has run anything on this change[\s\S]*look harder than usual/, role);
      assert.doesNotMatch(prompt, /run on the change in another place/, role);
      assert.equal(block(prompt, 'commands'), '(none)', role);
    }
  assert.match(await promptOf(t, 'implementer', {}), /run on your change after you finish/);
  const usual = await promptOf(t, 'correctness', {});
  assert.match(usual, /run on the change in another place/);
  assert.doesNotMatch(usual, /No volunteer has run/);
});
