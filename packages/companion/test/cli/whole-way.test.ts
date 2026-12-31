import assert from 'node:assert/strict';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { buildFileChange, type Evidence, type Finding, type Work } from '@invitedhands/protocol';
import type { Pages } from '../../../github/test/signed-evidence.ts';
import type { JobResult } from '../../src/runner-port.ts';
import { ANY, FakeGh, helper, MY_LOGIN, ONLY_MINE, YES_BY_ITSELF } from './by-itself.ts';
import {
  DAY,
  fakeGit,
  finished,
  HEAD,
  NOW,
  Person,
  type PersonOptions,
  POLICY,
  put,
  REPO,
  World,
} from './helpers.ts';

/**
 * Everything that the program and the service say to each other on the way of one change, and of one check of a pull
 * request that existed before. `test/two-versions.test.ts` runs this file once more with a service that is newer than
 * the program, and once with one that is older. So it asks only for what matters, and for no sentence of the service.
 */

/** Everybody but the author can have another version of the program. */
const from = process.env.OTHER_PEOPLE ?? new URL('helpers.ts', import.meta.url).href;
const others = (await import(from)) as typeof import('./helpers.ts');
/** What GitHub shows, with a commit by the program of the others. A project keeps one version of our check for years. */
const { pullPages } = (await import(
  new URL('../../../github/test/signed-evidence.ts', from).href
)) as typeof import('../../../github/test/signed-evidence.ts');

/** So often the service is asked. */
const LOOK = DAY / 6;
const project = `${REPO.owner}/${REPO.name}`;
const at = (world: World): PersonOptions => ({ fetch: world.fetch, now: () => world.now });
const trust = ({ config }: World): string[] => [
  '--board',
  config.origin,
  '--board-key',
  config.key.publicKey,
];

/** Anybody, with what GitHub shows of a pull request. */
const reader = (t: TestContext, world: World, pages: Pages = new Map()): Person =>
  new Person(t, 'reader', {
    now: () => world.now,
    fetch: async (input, init) => {
      const { origin, pathname, search } = new URL(input instanceof Request ? input.url : input);
      const page =
        origin === world.config.origin ? undefined : (pages.get(pathname + search) ?? pages.get(pathname));
      return page === undefined ? world.fetch(input, init) : Response.json(page);
    },
  });

/** The first version goes back with one serious problem. */
async function goesBack(t: TestContext, world: World): Promise<void> {
  const against: Finding = {
    ...{ severity: 'high', category: 'correctness', path: 'docs/guide.md', line: 3 },
    summary: 'The third line is wrong too.',
  };
  const mona = await new others.Person(t, 'mona', at(world)).join(world);
  await mona.run(['projects', 'register', project]);
  await others.contribute(mona, 'implementer');
  await others.contribute(await new others.Person(t, 'first', at(world)).join(world), 'test_run');
  const critic = new others.Person(t, 'critic', {
    ...at(world),
    runner: { run: (work) => others.finished(work, world.now, { verdict: 'fail', findings: [against] }) },
  });
  await others.contribute(await critic.join(world), 'correctness');
  await others.contribute(await new others.Person(t, 'second', at(world)).join(world), 'security');
}

async function bothLines(work: Work, now: number): Promise<JobResult> {
  const result = await finished(work, now);
  const file = await buildFileChange('docs/guide.md', 'one\ntwo\nthree\n', 'one\nTWO\nTHREE\n');
  assert.ok(result.outcome === 'finished' && result.changeset && file);
  // A model that no list of ours has.
  const predicate = { ...result.predicate, agent: { ...result.predicate.agent, model: 'made-up-1' } };
  return { ...result, predicate, changeset: { ...result.changeset, files: [file] } };
}

test('a change goes back once, is written again, becomes a pull request, and anybody can check it', async (t) => {
  const world = await World.create();
  await goesBack(t, world);

  const gh = new FakeGh(world);
  const git = { prepared: [], pushed: 0, cleaned: 0 };
  // The first version was by `mona`, whom the project knows.
  gh.known.add('mona');
  const { person, timer } = helper(t, world, 'author', {
    deps: { ...fakeGit(git), gh: gh.run },
    runner: { run: (work) => bothLines(work, world.now) },
  });
  await person.join(world, [], [YES_BY_ITSELF, ANY, MY_LOGIN, ONLY_MINE]);
  const next = async (): Promise<string> => {
    world.now += LOOK;
    await timer.start();
    return (await person.run(['schedule'], [], false)).text;
  };
  const wrote = await next();
  assert.equal(person.history().at(-1)?.outcome, 'uploaded', wrote);
  assert.equal(person.runs[0]?.work.feedback?.length, 1, 'control: it is the second version');

  const listed = await person.run(['projects'], [], false);
  assert.match(listed.text, /acme\/widgets/);
  const inbox = ['inbox', project, '--board', world.config.origin];
  assert.equal((await reader(t, world).run(inbox, [], false)).code, 0);

  await others.othersAgree(t, world, at(world));
  assert.match(await next(), /Pull request #77 was opened/);
  assert.equal((await person.run(['status'], [], false)).code, 0);

  const [pull] = gh.pulls as { body: string }[];
  assert.match(pull!.body, /accounts worked on this|about the accounts/);
  const { candidate } = person.history().at(-1)!;
  const published = await world.fetch(`${world.config.origin}/v1/evidence/${candidate}`);
  const text = await published.text();
  const pages = await pullPages(JSON.parse(text) as Evidence, {
    ...{ number: 77, body: pull!.body, user: { login: 'author' }, rules: POLICY },
  });
  const maintainer = reader(t, world, pages);
  const file = put(path.join(maintainer.home, 'evidence.json'), text);
  const verified = await maintainer.run(['verify', file, ...trust(world).slice(2)], [], false);
  assert.equal(verified.code, 0, verified.text);
  const link = `https://github.com/${project}/pull/77`;
  const checked = await maintainer.run(['check', link, ...trust(world)], [], false);
  assert.equal(checked.code, 0, checked.text);
  assert.match(checked.text, /^Genuine/);
});

test('three people check a pull request that existed before, and anybody can read the report', async (t) => {
  const world = await World.create();
  const rules = `${POLICY}checks: {}\n`;
  const commit = 'c'.repeat(40);
  world.addProject(REPO, rules);
  await world.github.addPullRequest(REPO, {
    ...{ number: 5, head_commit: commit, merge_base: HEAD, author: { login: 'dana', is_bot: false } },
    before: { 'docs/guide.md': 'one\ntwo\nthree\n' },
    after: { 'docs/guide.md': 'one\nTWO\nthree\n' },
    snapshot: {
      title: 'Correct the guide',
      labels: ['ai-check-welcome'],
      label_events: [{ label: 'ai-check-welcome', actor: 'maintainer', at: NOW - DAY }],
    },
  });
  world.github.repo(REPO).pulls.set(5, {
    ...{ number: 5, state: 'open', author: 'dana', head_ref: 'change', head_commit: commit },
    ...{ head_owner: 'dana', base_ref: 'main' },
  });
  await reader(t, world).run(['projects', 'register', project, '--board', world.config.origin], [], false);
  await others.othersAgree(t, world, at(world));
  const report = await world.fetch(`${world.config.origin}/v1/checks/${project}/5/${commit}`);
  const pages = await pullPages((await report.json()) as Evidence, {
    ...{ number: 5, body: 'Just a fix.', user: { login: 'dana' }, rules },
  });
  const link = `https://github.com/${project}/pull/5`;
  const { code, text } = await reader(t, world, pages).run(['check', link, ...trust(world)], [], false);
  assert.equal(code, 0, text);
  assert.match(text, /^Checked\.[\s\S]*nobody objected/);
});
