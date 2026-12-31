import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKey } from '@invitedhands/protocol';
import { confirmSigners } from '../../../packages/github/src/confirm.ts';
import {
  BOARD,
  bundleOf,
  certified,
  DECIDED,
  pages,
  signer,
  taskFor,
} from '../../../packages/github/test/signed-evidence.ts';

/**
 * A malicious board can omit the repository owner or the label actor from `task.own_checks.people` so their reviews look
 * like independent outside volunteers. `confirmSigners` checks GitHub itself and must catch that.
 */

const DAY = 24 * 60 * 60_000;
const ISSUE = '/repos/org/project/issues/7';
const board = (await generateKey()).key;

test('a malicious board cannot hide the repository owner by omitting them from own_checks.people', async () => {
  const task = await taskFor({ own_checks: { from: null, people: [] } });
  const evidence = await certified(
    board,
    await bundleOf({
      task,
      seats: [
        { by: await signer('dana'), role: 'implementer' },
        { by: await signer('org'), role: 'correctness' },
        { by: await signer('bob'), role: 'security' },
      ],
    }),
  );
  const github = pages();
  const at = (days: number): string => new Date(DECIDED - days * DAY).toISOString();
  const person = (login: string): object => ({ login, type: 'User' });
  github.set(ISSUE, { created_at: at(30), user: person('reporter') });
  github.set(`${ISSUE}/events?per_page=100&page=1`, [
    {
      event: 'labeled',
      created_at: at(8),
      actor: person('maintainer'),
      performed_via_github_app: null,
      label: { name: task.policy.tasks.eligible_labels[0] },
    },
  ]);
  const ask = async (path: string): Promise<unknown> => github.get(path) ?? null;

  const found = await confirmSigners(evidence, { board: BOARD, gone_counts: false, until: DECIDED, ask });
  assert.notEqual(found.result, 'confirmed');
  assert.notEqual(found.outside, true);
  assert.ok(found.problems.some((problem) => problem.includes('org')));
});

test('a malicious board cannot hide the label actor by omitting them from own_checks.people', async () => {
  const task = await taskFor({ own_checks: { from: null, people: [] } });
  const evidence = await certified(
    board,
    await bundleOf({
      task,
      seats: [
        { by: await signer('dana'), role: 'implementer' },
        { by: await signer('maintainer'), role: 'correctness' },
        { by: await signer('bob'), role: 'security' },
      ],
    }),
  );
  const github = pages();
  const at = (days: number): string => new Date(DECIDED - days * DAY).toISOString();
  const person = (login: string): object => ({ login, type: 'User' });
  github.set(ISSUE, { created_at: at(30), user: person('reporter') });
  github.set(`${ISSUE}/events?per_page=100&page=1`, [
    {
      event: 'labeled',
      created_at: at(8),
      actor: person('maintainer'),
      performed_via_github_app: null,
      label: { name: task.policy.tasks.eligible_labels[0] },
    },
  ]);
  const ask = async (path: string): Promise<unknown> => github.get(path) ?? null;

  const found = await confirmSigners(evidence, { board: BOARD, gone_counts: false, until: DECIDED, ask });
  assert.notEqual(found.result, 'confirmed');
  assert.notEqual(found.outside, true);
  assert.ok(found.problems.some((problem) => problem.includes('maintainer')));
});

test('when GitHub returns null for the issue or its events, unmarked reviewers fail closed', async () => {
  const task = await taskFor({ own_checks: { from: null, people: [] } });
  const evidence = await certified(
    board,
    await bundleOf({
      task,
      seats: [
        { by: await signer('dana'), role: 'implementer' },
        { by: await signer('maintainer'), role: 'correctness' },
        { by: await signer('bob'), role: 'security' },
      ],
    }),
  );
  const at = (days: number): string => new Date(DECIDED - days * DAY).toISOString();
  const person = (login: string): object => ({ login, type: 'User' });
  for (const missing of [ISSUE, `${ISSUE}/events?per_page=100&page=1`]) {
    const github = pages();
    github.set(ISSUE, { created_at: at(30), user: person('reporter') });
    github.set(`${ISSUE}/events?per_page=100&page=1`, [
      {
        event: 'labeled',
        created_at: at(8),
        actor: person('maintainer'),
        performed_via_github_app: null,
        label: { name: task.policy.tasks.eligible_labels[0] },
      },
    ]);
    github.delete(missing);
    const ask = async (path: string): Promise<unknown> => github.get(path) ?? null;

    const found = await confirmSigners(evidence, { board: BOARD, gone_counts: false, until: DECIDED, ask });
    assert.deepEqual(
      [found.result, found.problems],
      ['unconfirmed', ['GitHub does not show who asked for this work']],
      missing,
    );
    assert.notEqual(found.outside, true, missing);
  }
});

test('a label event that lies behind five full pages is not silently ignored', async () => {
  const task = await taskFor({ own_checks: { from: null, people: [] } });
  const evidence = await certified(
    board,
    await bundleOf({
      task,
      seats: [
        { by: await signer('dana'), role: 'implementer' },
        { by: await signer('maintainer'), role: 'correctness' },
        { by: await signer('bob'), role: 'security' },
      ],
    }),
  );
  const at = (days: number): string => new Date(DECIDED - days * DAY).toISOString();
  const person = (login: string): object => ({ login, type: 'User' });
  const github = pages();
  github.set(ISSUE, { created_at: at(30), user: person('reporter') });
  for (let page = 1; page <= 5; page++) {
    github.set(`${ISSUE}/events?per_page=100&page=${page}`, [
      ...Array.from({ length: 100 }, () => ({
        event: 'commented',
        created_at: at(5),
        actor: person('reporter'),
      })),
    ]);
  }
  github.set(`${ISSUE}/events?per_page=100&page=6`, [
    {
      event: 'labeled',
      created_at: at(8),
      actor: person('maintainer'),
      performed_via_github_app: null,
      label: { name: task.policy.tasks.eligible_labels[0] },
    },
  ]);
  const ask = async (path: string): Promise<unknown> => github.get(path) ?? null;

  const found = await confirmSigners(evidence, { board: BOARD, gone_counts: false, until: DECIDED, ask });
  assert.deepEqual(
    [found.result, found.problems],
    ['unconfirmed', ['GitHub does not show who asked for this work']],
  );
  assert.notEqual(found.outside, true);
});

test('a security_reviewers member doing correctness with own_checks omitted does not pass as outside', async () => {
  const task = await taskFor({}, 'quality: {security_reviewers: [sam, bob]}\n');
  assert.equal(task.own_checks, undefined);
  const evidence = await certified(
    board,
    await bundleOf({
      task,
      seats: [
        { by: await signer('dana'), role: 'implementer' },
        { by: await signer('sam'), role: 'correctness' },
        { by: await signer('bob'), role: 'security' },
      ],
    }),
  );
  const github = pages();
  const at = (days: number): string => new Date(DECIDED - days * DAY).toISOString();
  const person = (login: string): object => ({ login, type: 'User' });
  github.set(ISSUE, { created_at: at(30), user: person('reporter') });
  github.set(`${ISSUE}/events?per_page=100&page=1`, [
    {
      event: 'labeled',
      created_at: at(8),
      actor: person('maintainer'),
      performed_via_github_app: null,
      label: { name: task.policy.tasks.eligible_labels[0] },
    },
  ]);
  const ask = async (path: string): Promise<unknown> => github.get(path) ?? null;

  const found = await confirmSigners(evidence, { board: BOARD, gone_counts: false, until: DECIDED, ask });
  assert.notEqual(found.result, 'confirmed');
  assert.notEqual(found.outside, true);
  assert.ok(found.problems.some((problem) => problem.includes('sam')));
});
