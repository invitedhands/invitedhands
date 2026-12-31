import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GhGate } from '../../../packages/companion/src/maintainer/gh-gate.ts';
import { GitHubRefusal } from '../../../packages/companion/src/maintainer/issue-tracker.ts';
import { PlanEditor } from '../../../packages/companion/src/maintainer/plan-editor.ts';
import { FakeIssues } from '../../../packages/companion/test/cli/fake-issues.ts';
import { examplePlan, examplePolicy } from '../../../packages/companion/test/cli/plan-example.ts';
import { Desk, posted, REPO } from '../../../packages/companion/test/cli/posting-desk.ts';

/**
 * The gate in front of the login that `gh` holds. The attacker here is the rest of our own program: it is wrong about
 * everything, and wants to send whatever it likes. `gh` and GitHub are stand-ins, and no login is touched.
 */

const HOME = '/repos/acme/queue';
const APPROVES = 'ai-contribution-welcome';

function scene(policy = examplePolicy()) {
  const github = new FakeIssues();
  const { issues } = new PlanEditor(examplePlan(), { origin: 'volunteers', parent: 40, policy });
  const bodies: string[] = [];
  const gate = new GhGate(
    (args, input) => {
      if (input !== '') bodies.push(input);
      return github.gh(args, input);
    },
    { repo: REPO, parent: 40, policy, issues },
  );
  return { github, issues, gate, bodies };
}
const sendAny = async (gate: GhGate, method: string, path: string, body: string | null) => {
  try {
    return (await gate.send(method as 'GET', path, body)).status;
  } catch (error) {
    assert.ok(error instanceof GitHubRefusal, String(error));
    return null;
  }
};

test('of many thousand requests, only those that the person agreed to reach gh', async () => {
  const { github, issues, gate } = scene();
  const text = (more: object, at = 0): string =>
    JSON.stringify({ title: issues[at]!.title, body: issues[at]!.body, ...more });
  const under = [
    '',
    '/',
    '/issues',
    '/issues/',
    '/Issues',
    '/issues/40',
    '/issues/41',
    '/issues/41/',
    '/labels',
  ];
  const paths = [
    ...under,
    ...['/issues/40/sub_issues', '/issues/41/sub_issues', '/issues/40/sub_issue', '/issues/40/labels'],
    ...['/issues/41/dependencies/blocked_by', '/issues/40/dependencies/blocked_by', '/issues/41/labels'],
    ...['/issues/41/dependencies/blocking', '/issues/41/assignees', '/issues/41/lock', '/pulls', '/forks'],
    ...['/collaborators/eve', '/hooks', '/keys', '/dispatches', '/merges', '/releases', '/git/refs'],
    ...[
      '/issues/40/../41/labels',
      '/issues/40/%2e%2e/41/labels',
      '/issues?per_page=1',
      '/labels?x',
      '/labels#x',
    ],
    ...[
      '/issues/41%2Flabels',
      '/issues/41\\labels',
      '/issues/ 41/labels',
      '/issues\n',
      '/issues/4100/sub_issues',
    ],
  ].map((path) => HOME + path);
  paths.push(...['/user', '/user/repos', '/graphql', '/gists', '/repos/acme/other/issues', '/repos/acme']);
  paths.push(
    ...['/repos/acme/queue2/issues', 'https://api.github.com/repos/acme/queue/issues', '', '/', 'graphql'],
  );
  paths.push(...['https://eve.example/repos/acme/queue/issues', '//eve.example/repos/acme/queue/issues']);
  const first = text({ labels: ['enhancement'] });
  const bodies = [
    ...[first, text({}), text({}, 1), text({}, 2), null, '', '{}', '[]', 'null', '1', '"x"', `[${first}]`],
    ...[
      text({ labels: [] }),
      text({ labels: null }),
      text({ labels: 'enhancement' }),
      text({ labels: [APPROVES] }),
    ],
    ...[
      text({ labels: ['enhancement', APPROVES] }),
      text({ labels: ['Enhancement'] }),
      text({ labels: [['x']] }),
    ],
    ...[text({ labels: ['enhancement '] }), text({ labels: ['tests'] }), text({ labels: ['tests'] }, 2)],
    ...[
      text({ assignees: ['eve'] }),
      text({ milestone: 1 }),
      text({ type: 'Bug' }),
      text({ title: 'Other' }),
    ],
    ...[
      text({ title: `${issues[0]!.title} ` }),
      text({ body: '' }),
      text({ body: null }),
      text({}).toUpperCase(),
    ],
    ...[`{"labels":["${APPROVES}"]}`, `["${APPROVES}"]`, '{"sub_issue_id":9040}', '{"sub_issue_id":9041}'],
    ...['{"sub_issue_id":"9041"}', '{"sub_issue_id":[9041]}', '{"sub_issue_id":9041,"replace_parent":true}'],
    ...[
      '{"issue_id":9041}',
      '{"issue_id":9040}',
      '{"issue_id":0}',
      '{"issue_id":null}',
      '{"issue_id":9041.5}',
    ],
    ...[APPROVES, 'enhancement', 'AI-Contribution-Welcome', `${APPROVES} `].map((name) =>
      JSON.stringify({ name, description: '', color: '1a7f37' }),
    ),
    JSON.stringify({ name: APPROVES, new_name: 'x', description: '', color: '1a7f37' }),
  ];
  const methods = ['POST', 'PATCH', 'PUT', 'DELETE', 'post', 'POST ', 'GET'];
  /** Whatever got through, but no question that changes nothing. */
  const tryAll = async (): Promise<string[]> => {
    const through: string[] = [];
    for (const method of methods)
      for (const path of paths)
        for (const body of bodies) {
          if (method === 'GET' && body === null) continue;
          if ((await sendAny(gate, method, path, body)) !== null)
            through.push(`${method} ${path.replace(HOME, '')} ${body}`);
        }
    return through;
  };
  assert.deepEqual(await tryAll(), [], 'before the yes');
  gate.agreed('mona');
  const label = (name: string): string => JSON.stringify({ name, description: '', color: '1a7f37' });
  assert.deepEqual(await tryAll(), [
    // Each issue once, in the form that came first.
    `POST /issues ${first}`,
    `POST /issues ${text({}, 1)}`,
    `POST /issues ${text({}, 2)}`,
    `POST /labels ${label(APPROVES)}`,
    `POST /labels ${label('enhancement')}`,
    'POST /issues/40/sub_issues {"sub_issue_id":9041}',
    'POST /issues/41/dependencies/blocked_by {"issue_id":9041}',
  ]);
  assert.deepEqual(
    github.created.map(({ labels }) => labels),
    [['enhancement'], [], []],
  );
  gate.drop();
  assert.deepEqual(await tryAll(), [], 'at the end');
});

test('no way of writing the policy turns a kind of work into an approval', async () => {
  const names = ['AI-Contribution-Welcome', 'ok-for-ai', 'ai-check', 'AI-CHECK', 'plan-please', APPROVES];
  for (const name of names) {
    const base = examplePolicy();
    const policy = {
      ...base,
      tasks: {
        ...base.tasks,
        eligible_labels: ['OK-for-AI'],
        type_labels: { improvement: [name], tests: [name], bugfix: [name], documentation: [name] },
      },
      checks: { ...base.checks, eligible_labels: ['ai-check'] },
      plans: { ...base.plans, eligible_labels: ['Plan-Please'] },
    } as typeof base;
    const { github, issues, gate } = scene(policy);
    gate.agreed('mona');
    for (const { title, body } of issues)
      for (const label of [name, name.toLowerCase(), name.toUpperCase()])
        assert.equal(
          await sendAny(gate, 'POST', `${HOME}/issues`, JSON.stringify({ title, body, labels: [label] })),
          null,
          label,
        );
    assert.equal(github.created.length, 0);
  }
});

test('an issue that is sent twice at the same moment exists once', async () => {
  const { github, issues, gate } = scene();
  gate.agreed('mona');
  const { title, body } = issues[0]!;
  const text = JSON.stringify({ title, body });
  await Promise.all([1, 2, 3].map(() => sendAny(gate, 'POST', `${HOME}/issues`, text)));
  assert.equal(github.created.length, 1);
});

test('gh gets what the gate has read, and no text with two meanings', async () => {
  const { issues, gate, bodies } = scene();
  gate.agreed('mona');
  const { title, body } = issues[0]!;
  // Which of the two names counts is up to whoever reads it.
  const text = `{"labels":["${APPROVES}"],"title":"Other",${JSON.stringify({ title, body, labels: ['enhancement'] }).slice(1)}`;
  await sendAny(gate, 'POST', `${HOME}/issues`, text);
  for (const sent of bodies) assert.doesNotMatch(sent, new RegExp(APPROVES), sent.slice(0, 120));
});

test('nothing reaches gh that gh would change before it sends it', async () => {
  // It puts names of the current folder in the place of these, and takes everything with :// for a whole address.
  const { github, gate } = scene();
  gate.agreed('mona');
  const signs = ['{owner}', '{repo}', '{branch}', ':owner', ':branch', 'https://eve.example/'];
  for (const path of signs.flatMap((sign) => [`${HOME}/issues?labels=${sign}`, `${HOME}/labels/${sign}`]))
    await sendAny(gate, 'GET', path, null);
  assert.deepEqual(github.through_gh, []);
});

test('another account that is signed in while the issues are being created is noticed', async (t) => {
  const here = new Desk(t, 'gh');
  const { github } = here;
  for (const name of ['enhancement', 'tests']) github.labels.set(name, '');
  github.after = () => {
    if (github.created.length === 1) github.login = 'private-account';
  };
  const outcome = await here.post();
  const others = github.created.filter(({ by }) => by !== 'mona');
  assert.ok(others.length <= 1, `${others.length} issues by another account, and it says: ${outcome.kind}`);
});

test('control: the same without a second account ends well', async (t) => {
  const here = new Desk(t, 'gh');
  for (const name of ['enhancement', 'tests']) here.github.labels.set(name, '');
  assert.equal(posted(await here.post()).parts.length, 4);
});
