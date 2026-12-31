import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PolicySchema } from '@invitedhands/protocol';
import { describePolicy } from '../../src/policy/describe.ts';

const about = (quality: object): string =>
  describePolicy(
    PolicySchema.parse({ version: 1, enabled: true, tasks: { types: ['documentation'] }, quality }),
  ).join('\n');

test('the number of people is the one that a change really needs, also when there is nothing to run', () => {
  const overlap = { allow_reviewer_test_overlap: true };
  const three = 'three different accounts: one writes it and two review it.';
  for (const [quality, people] of [
    [
      { test_profile: 'npm-test' },
      'four different accounts: one writes it, two review it and one runs your tests.',
    ],
    [{ test_profile: 'npm-test', ...overlap }, `${three} One of the reviewers also runs your tests.`],
    [{ test_profile: 'docs-only' }, three],
    [{ test_profile: 'docs-only', ...overlap }, three],
    [{ require_independent_test_run: false }, three],
    [
      { independent_reviews: 1, trusted_reviewers: ['ada'] },
      'two different accounts: one writes it and one reviews it.',
    ],
  ] as const)
    assert.ok(about(quality).includes(`Each change needs ${people}\n`), about(quality));
});

test('the questions about the law are only promised where somebody is asked them', () => {
  const said = (switches: object): string =>
    describePolicy(PolicySchema.parse({ version: 1, enabled: true, cra: true, ...switches })).join('\n');
  const documentation = { tasks: { types: ['documentation'] } };
  const promise = /Every security review of code also answers seven questions/;
  for (const nobody of [documentation, { plans: {} }]) {
    assert.doesNotMatch(said(nobody), promise);
    assert.match(
      said(nobody),
      /only asked about code\. With this file volunteers neither change nor check code/,
    );
  }
  for (const asked of [{ ...documentation, checks: {} }, { checks: {} }]) assert.match(said(asked), promise);
});
