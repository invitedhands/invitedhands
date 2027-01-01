import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeGitHub } from '../src/fake.ts';
import { GraphqlGitHub, UpstreamError } from '../src/index.ts';

/** Answers are constructed from the public schema and documentation. They were not recorded from GitHub. */

const REPO = { owner: 'org', name: 'project' };
const ABOUT = { issues: [10], login: 'maya' };
const OPENED = Date.UTC(2026, 0, 1);
const at = (minutes: number): string => new Date(OPENED + minutes * 60_000).toISOString();
const user = (login: string, databaseId: number | null) => ({ __typename: 'User', login, databaseId });
const labeled = (minutes: number, actor: object | null, more: object = {}) => ({
  ...{ __typename: 'LabeledEvent', createdAt: at(minutes), label: { name: 'plan-wanted' }, actor },
  ...more,
});
const answered = (events: object[], more: object = {}, older = false) => ({
  data: {
    repository: {
      databaseId: 42,
      owner: { __typename: 'Organization', login: 'org' },
      assignableUsers: { nodes: [] },
      i0: {
        createdAt: at(0),
        author: { __typename: 'User', login: 'reporter' },
        labelEvents: { pageInfo: { hasPreviousPage: older }, nodes: events },
      },
      ...more,
    },
  },
});
function ask(answer: object) {
  const sent: { query: string; variables: Record<string, unknown> }[] = [];
  const github = new GraphqlGitHub({
    token: () => 'test-token',
    fetch: (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(answer));
    }) as typeof fetch,
  });
  return { sent, facts: github.approvalFacts(REPO, ABOUT) };
}

test('who has a say comes with account numbers, and only people do', async () => {
  const { sent, facts } = ask(
    answered(
      [
        labeled(5, user('maya', 7)),
        labeled(6, { __typename: 'Bot', login: 'helper' }),
        labeled(7, null),
        labeled(8, user('zoe', 9), { intent: { intentId: 'x' } }),
        labeled(1, user('Reporter', 3)),
        labeled(3, user('reporter', 3)),
      ],
      {
        owner: user('Org', 1),
        assignableUsers: { nodes: [user('maya', 7), user('maya-2', null)] },
      },
    ),
  );
  assert.deepEqual(await facts, {
    project_id: 42,
    owner: { login: 'Org', id: 1 },
    assignable: [{ login: 'maya', id: 7 }],
    labelled_truncated: false,
    labelled: [
      { label: 'plan-wanted', by: { login: 'maya', id: 7 } },
      // Two minutes later nobody but a person who may label can have done it.
      { label: 'plan-wanted', by: { login: 'reporter', id: 3 } },
    ],
  });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0]!.variables, { ...REPO, login: 'maya', i0: 10 });
  assert.ok(!sent[0]!.query.includes('maya'), 'names travel as variables');
  assert.match(sent[0]!.query, /i0: issueOrPullRequest\(number: \$i0\)/, 'both kinds have labels');
});

test('an organization has no owner who could sign, and a missing issue has no labels', async () => {
  assert.equal((await ask(answered([])).facts)!.owner, null);
  const gone = {
    ...answered([], { i0: null }),
    errors: [{ type: 'NOT_FOUND', path: ['repository', 'i0'] }],
  };
  assert.deepEqual((await ask(gone).facts)!.labelled, []);
  const nowhere = { data: { repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'] }] };
  assert.equal(await ask(nowhere).facts, null);
});

test('an answer with a gap is an error and not a "no"', async () => {
  for (const answer of [
    { data: { repository: { databaseId: 42, owner: user('Org', 1) } } },
    { data: { repository: { owner: user('Org', 1), assignableUsers: { nodes: [] } } } },
    { data: { repository: { databaseId: null, owner: user('Org', 1), assignableUsers: { nodes: [] } } } },
    { ...answered([]), errors: [{ type: 'FORBIDDEN', path: ['repository', 'assignableUsers'] }] },
    { ...answered([]), errors: [{ type: 'RATE_LIMITED' }] },
    answered([], { i0: undefined }),
  ])
    await assert.rejects(ask(answer).facts, UpstreamError);
});

test('the fake answers in the same shape', async () => {
  const github = new FakeGitHub();
  const repo = github.addRepo({ ...REPO, head: 'a'.repeat(40), collaborators: ['maya'] });
  const label_events = [{ label: 'plan-wanted', actor: 'zoe', at: 1 }];
  github.addIssue(REPO, { number: 10, label_events });
  const maya = { login: 'maya', id: 1000 };
  const zoe = { login: 'zoe', id: 1001 };
  assert.deepEqual(await github.approvalFacts(REPO, ABOUT), {
    project_id: 1,
    owner: null,
    assignable: [maya],
    labelled_truncated: false,
    labelled: [{ label: 'plan-wanted', by: zoe }],
  });
  repo.owned_by_person = true;
  const facts = await github.approvalFacts(REPO, { issues: [11], login: 'org' });
  assert.deepEqual(facts!.assignable, [facts!.owner]);
  assert.deepEqual(facts!.labelled, []);
  assert.equal(github.calls, 2);
  assert.equal(await github.approvalFacts({ owner: 'org', name: 'other' }, ABOUT), null);

  await github.addPullRequest(REPO, { number: 12, snapshot: { label_events } });
  assert.deepEqual((await github.approvalFacts(REPO, { issues: [11, 12], login: 'zoe' }))!.labelled, [
    { label: 'plan-wanted', by: zoe },
  ]);
});

test('it is said when an issue has older label events than were read', async () => {
  const { sent, facts } = ask(answered([labeled(5, user('maya', 7))], {}, true));
  assert.equal((await facts)!.labelled_truncated, true);
  assert.match(sent[0]!.query, /pageInfo \{ hasPreviousPage \}/);
});
