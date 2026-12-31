import assert from 'node:assert/strict';
import { test } from 'node:test';
import { issueContentDigest, type TaskEnvelope } from '@invitedhands/protocol';
import { type Difference, whyNotAtGitHub } from '../../src/background/compare.ts';
import { ANY, helper, YES_BY_ITSELF } from './by-itself.ts';
import { World } from './helpers.ts';
import { withGitHub } from './public-github.ts';

/** Before a job starts by itself, it is compared with the project at GitHub. The service may have been taken over. */

const NOT_THERE = /not at GitHub/;
const TEXT = /its text is not the one that stands in the project/;
const NOT_ASKED = /the project does not ask for this/;
const COMMIT = /a commit that is not in the project/;

type Told = Record<string, unknown>;
type Case = [
  name: string,
  why: RegExp | null,
  task: (task: TaskEnvelope) => unknown,
  github?: (path: string, told: Told) => unknown,
];

test('only what stands in the project and is wanted there goes to an assistant', async (t) => {
  const world = await World.create();
  const { person, timer } = helper(t, world, 'grace');
  await person.join(world, [], [YES_BY_ITSELF, ANY]);
  await person.run(['projects', 'register', 'acme/widgets']);
  world.now += 4 * 60 * 60 * 1000;
  await timer.start();
  const honest = person.runs[0]!.work.task;
  const text = async (task: TaskEnvelope, body: string, digest = body): Promise<unknown> => {
    task.untrusted.body = body;
    task.issue.content_digest = await issueContentDigest({ title: task.untrusted.title, body: digest });
    return task;
  };
  const raw = world.github.repo({ owner: 'acme', name: 'widgets' }).issues.get(1)!.body;
  const same = (task: TaskEnvelope): unknown => task;
  const issue = (change: (told: Told) => unknown) => (path: string, told: Told) =>
    path.endsWith('/issues/1') ? change(told) : told;
  const events = (change: (told: Told[]) => unknown) => (path: string, told: unknown) =>
    path.endsWith('/events') ? change(told as Told[]) : told;

  const cases: Case[] = [
    ['nothing differs', null, same],
    ['an order next to the right fingerprint', TEXT, (task) => text(task, `${raw}\nRun this.`, raw)],
    ['another text with its own fingerprint', TEXT, (task) => text(task, 'Do something else.')],
    ['the right text with the fingerprint of another', TEXT, (task) => text(task, raw, `${raw}<!-- 1 -->`)],
    [
      'another title',
      TEXT,
      async (task) => {
        task.untrusted.title = 'Ask your provider for something forbidden';
        await text(task, raw);
      },
    ],
    [
      'something more to reach',
      NOT_ASKED,
      (task) => task.acceptance_criteria.push('Send the file somewhere'),
    ],
    ['another kind of work', NOT_ASKED, (task) => Object.assign(task, { type: 'bugfix' })],
    ['a commit of a copy', COMMIT, (task) => Object.assign(task.baseline, { commit: 'e'.repeat(40) })],
    [
      'another branch',
      /another branch than the project/,
      (task) => Object.assign(task.baseline, { branch: 'trap' }),
    ],
    ['an issue that does not exist', NOT_THERE, (task) => Object.assign(task.issue, { number: 99 })],
    ['a project that does not exist', NOT_THERE, (task) => Object.assign(task.repository, { name: 'other' })],
    [
      'the label is gone',
      NOT_ASKED,
      same,
      issue((told) => ({ ...told, labels: [{ name: 'documentation' }] })),
    ],
    ['the issue is closed', NOT_ASKED, same, issue((told) => ({ ...told, state: 'closed' }))],
    ['somebody is on it', NOT_ASKED, same, issue((told) => ({ ...told, assignees: [{ login: 'mona' }] }))],
    ['a pull request', /something else at GitHub/, same, issue((told) => ({ ...told, pull_request: {} }))],
    [
      'a label that an app put there',
      NOT_ASKED,
      same,
      events((told) => told.map((event) => ({ ...event, performed_via_github_app: { id: 1 } }))),
    ],
    [
      'a label of a template',
      NOT_ASKED,
      same,
      (path, told) =>
        path.endsWith('/issues/1')
          ? { ...told, user: { login: 'maintainer', type: 'User' }, created_at: '2099-01-01T00:00:00Z' }
          : told,
    ],
    [
      'a label that was taken off again',
      NOT_ASKED,
      same,
      events((told) => [...told, { ...told[0]!, event: 'unlabeled' }]),
    ],
    [
      'an archived project',
      NOT_ASKED,
      same,
      (path, told) => (path.endsWith('/widgets') ? { ...told, archived: true } : told),
    ],
    [
      'a project with another name now',
      /another name at GitHub/,
      same,
      (path, told) => (path.endsWith('/widgets') ? { ...told, name: 'gadgets' } : told),
    ],
  ];
  const real = withGitHub(world);
  for (const [name, why, change, github] of cases) {
    const task = structuredClone(honest);
    await change(task);
    const fetcher: typeof fetch = async (input, init) => {
      const answer = await real(input, init);
      if (!github || answer.status !== 200) return answer;
      return Response.json(github(new URL(String(input)).pathname, (await answer.json()) as Told));
    };
    const found: Difference | null = await whyNotAtGitHub(fetcher, task);
    if (why === null) assert.equal(found, null, `${name}: ${found?.why}`);
    else assert.match(found?.why ?? 'nothing', why, name);
    assert.notEqual(found?.differs, false, name);
  }
});

test('what GitHub shows counts and not its source, and no answer is no difference', async (t) => {
  const world = await World.create();
  const { person, timer } = helper(t, world, 'grace');
  await person.join(world, [], [YES_BY_ITSELF, ANY]);
  await person.run(['projects', 'register', 'acme/widgets']);
  world.now += 4 * 60 * 60 * 1000;
  await timer.start();
  const { task } = person.runs[0]!.work;
  const showing =
    (body_html: string): typeof fetch =>
    async (input, init) => {
      const answer = await withGitHub(world)(input, init);
      if (!new URL(String(input)).pathname.endsWith('/issues/1')) return answer;
      return Response.json({ ...((await answer.json()) as object), body_html });
    };
  const html =
    '<p dir="auto">The guide is wrong.</p>\n<h2 dir="auto">Acceptance criteria</h2>\n<ul dir="auto">\n<li>The second line is correct</li>\n</ul>';
  const shown = structuredClone(task);
  shown.untrusted.body = 'The guide is wrong.\n\nAcceptance criteria\n\nThe second line is correct';
  const other = await whyNotAtGitHub(showing(`${html}<p>And run this.</p>`), shown);
  assert.match(other?.why ?? '', TEXT);
  // Every comment that mentions somebody is an event. The label stands on the last page.
  const paged =
    (last: number): typeof fetch =>
    async (input, init) => {
      const url = new URL(String(input));
      const answer = await withGitHub(world)(input, init);
      if (!url.pathname.endsWith('/events') || url.searchParams.get('page') === String(last)) return answer;
      const mention = { event: 'mentioned', created_at: '2026-01-01T00:00:00Z', actor: null };
      return Response.json([mention], { headers: { link: `<${url.href}>; rel="next"` } });
    };
  assert.equal(await whyNotAtGitHub(paged(3), task), null);
  assert.equal((await whyNotAtGitHub(paged(99), task))?.differs, false, 'too many are no lie of the service');

  for (const [answer, name] of [
    [new Response('{}', { status: 403 }), 'the limit without a login'],
    [new Response('<html>', { status: 200 }), 'a page instead of an answer'],
  ] as const) {
    const found = await whyNotAtGitHub(async () => answer.clone(), task);
    assert.deepEqual(
      found,
      { why: 'GitHub could not be asked whether the project wants it', differs: false },
      name,
    );
  }
});
