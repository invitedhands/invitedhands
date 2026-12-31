import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CRA_STATEMENTS, parsePolicy, sha256, statementsOf } from '../src/index.ts';

const frozen = async (name: string) => {
  const parsed = await parsePolicy(readFileSync(new URL(`frozen/${name}.yml`, import.meta.url), 'utf8'));
  assert.ok(parsed.ok);
  return parsed.policy;
};

test('the switch adds the questions of the law to the security review of code, behind those of the maintainer', async () => {
  const policy = await frozen('cra');
  const own = 'Nothing is written to the log that names a customer.';
  assert.deepEqual(statementsOf({ policy, type: 'bugfix' }, 'security'), [own, ...CRA_STATEMENTS]);
  assert.deepEqual(statementsOf({ policy, type: 'pull_request' }, 'security'), [own, ...CRA_STATEMENTS]);
  // Seven answers about a changed sentence would only use up what volunteers give.
  assert.deepEqual(statementsOf({ policy, type: 'documentation' }, 'security'), [own]);
  assert.deepEqual(statementsOf({ policy, type: 'plan' }, 'security'), []);
  for (const role of ['correctness', 'test_run', 'implementer'] as const)
    assert.deepEqual(statementsOf({ policy, type: 'bugfix' }, role), []);
  for (const cra of [false, undefined])
    assert.deepEqual(statementsOf({ policy: { ...policy, cra }, type: 'bugfix' }, 'security'), [own]);
});

test('the questions of the law never change, because projects switched on exactly these', async () => {
  // From the launch on, never adjust this number: a better list gets a value of its own for the setting.
  assert.equal(
    await sha256(CRA_STATEMENTS.join('\n')),
    'sha256:a4510e41d39f10ded95500e0f66940c81744e620ee657d08203608070a0c6f74',
  );
});
