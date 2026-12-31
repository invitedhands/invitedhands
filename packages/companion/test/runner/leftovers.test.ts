import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Work } from '@invitedhands/protocol';
import { createRunner } from '../../src/runner/index.ts';
import type { RunJobOptions } from '../../src/runner/job.ts';
import { tidyUp, writeTrace } from '../../src/runner/leftovers.ts';
import { provenBefore, rememberProof } from '../../src/runner/proven.ts';
import { standardRecipeDigest } from '../../src/runner/recipe.ts';
import { ContainerSandbox } from '../../src/sandbox/container.ts';
import { markOf } from '../../src/sandbox/pulled-images.ts';
import { restoreEnvironment, standIn } from '../system.ts';
import { tempDir } from './helpers.ts';

/** What earlier jobs left behind. Docker is a stand-in here; `leftovers.docker.ts` uses the real one. */

const DAY = 24 * 60 * 60 * 1000;
const SESSION = '0123456789abcdef';
const IMAGE = `docker.io/library/tools@sha256:${'a'.repeat(64)}`;
/** Its download had begun, and nothing else is known. */
const CUT_OFF = { session: SESSION, images: [IMAGE], ended: false };
const ID = 'c'.repeat(64);

/** Keeps its containers and images as files, and knows the few commands that cleaning needs. */
const DOCKER = `
import { appendFileSync, existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const at = (...name) => join(import.meta.dirname, ...name);
const args = process.argv.slice(2);
appendFileSync(at('calls.txt'), args.join(' ') + '\\n');
const file = (name) => at('images', encodeURIComponent(name));
const all = (folder) => (existsSync(at(folder)) ? readdirSync(at(folder)).map(decodeURIComponent) : []);
const [what, verb] = args;
if (what === 'info' && !existsSync(at('stopped')))
  console.log(JSON.stringify({ ServerVersion: '29', OSType: 'linux', KernelVersion: '6', Architecture: 'x86_64' }));
else if (what === 'ps') for (const name of all('containers')) console.log('${ID} ' + name + ' 9999999999999');
else if (what === 'rm') for (const name of all('containers')) rmSync(at('containers', name));
else if (what === 'network') process.exitCode = 0;
else if (what === 'image' && verb === 'ls') console.log(all('images').join('\\n'));
else if (what === 'image' && verb === 'tag') writeFileSync(file(args[3]), '');
else if (what === 'image' && verb === 'rm' && existsSync(file(args[2]))) rmSync(file(args[2]));
else if (what === 'image' && verb === 'inspect' && existsSync(file(args.at(-1))))
  console.log(JSON.stringify({ Size: 1, RepoTags: all('images'), RepoDigests: [] }));
else process.exitCode = 1;
`;

interface Computer {
  state_dir: string;
  calls: () => string[];
  containers: () => string[];
  images: () => string[];
  image: (name: string) => void;
  docker: string;
}

function computer(t: TestContext): Computer {
  restoreEnvironment((restore) => t.after(restore));
  const docker = tempDir(t);
  standIn(docker, 'docker', DOCKER);
  for (const name of ['containers', 'images']) mkdirSync(join(docker, name));
  process.env.PATH = docker;
  const names = (folder: string) => (): string[] =>
    readdirSync(join(docker, folder)).map(decodeURIComponent).sort();
  return {
    docker,
    state_dir: tempDir(t),
    calls: () =>
      existsSync(join(docker, 'calls.txt'))
        ? readFileSync(join(docker, 'calls.txt'), 'utf8').split('\n')
        : [],
    containers: names('containers'),
    images: names('images'),
    image: (name) => writeFileSync(join(docker, 'images', encodeURIComponent(name)), ''),
  };
}

const traces = (state_dir: string): string[] =>
  existsSync(join(state_dir, 'leftovers')) ? readdirSync(join(state_dir, 'leftovers')) : [];

test('a start after a job that ended by itself asks no container program', async (t) => {
  const { state_dir, calls } = computer(t);
  assert.deepEqual(await tidyUp({ state_dir, keep_images: false }), []);
  assert.deepEqual(calls(), []);
});

test('logs go after 30 days, those with a signed fingerprint after a year, and nothing else does', async (t) => {
  const { state_dir } = computer(t);
  const now = Date.now();
  const logs = join(state_dir, 'job-logs');
  mkdirSync(logs, { recursive: true });
  const add = (name: string, days: number): void => {
    const path = join(logs, name);
    writeFileSync(path, '');
    utimesSync(path, new Date(now - days * DAY), new Date(now - days * DAY));
  };
  add('job-2026-11-01T10-00-00-0a1b2c3d.log', 31);
  add('job-2026-12-01T10-00-00-0a1b2c3d.log', 29);
  add('job-2025-12-20T10-00-00-0a1b2c3d.log', 366);
  add('job-2025-12-20T10-00-00-0a1b2c3d.signed.log', 366);
  add('job-2026-01-10T10-00-00-0a1b2c3d.log', 364);
  add('job-2026-01-10T10-00-00-0a1b2c3d.signed.log', 364);
  add('job-2026-11-02T10-00-00-0a1b2c3d.log', 31);
  add('job-2026-11-02T10-00-00-0a1b2c3d.after.log', 31);
  add('mine.txt', 99);
  await tidyUp({ state_dir, keep_images: false, now });
  assert.deepEqual(readdirSync(logs), [
    'job-2026-01-10T10-00-00-0a1b2c3d.log',
    'job-2026-01-10T10-00-00-0a1b2c3d.signed.log',
    'job-2026-12-01T10-00-00-0a1b2c3d.log',
    'mine.txt',
  ]);
});

test('what a job that was cut off left in the container program goes at the next start', async (t) => {
  const { state_dir, docker, containers, images, image } = computer(t);
  writeFileSync(join(docker, 'containers', `invitedhands-${SESSION}-1`), '');
  // Its download ended after the job, so nobody noted that the image is ours.
  image(IMAGE);
  writeTrace(state_dir, CUT_OFF);
  const said = await tidyUp({ state_dir, keep_images: false });
  assert.match(said.join(), /^Removed what earlier jobs/);
  assert.deepEqual([containers(), images(), traces(state_dir)], [[], [], []]);
});

test('images stay for a person who keeps them, and go when this person changes that', async (t) => {
  const { state_dir, images, image, calls } = computer(t);
  image(IMAGE);
  writeTrace(state_dir, CUT_OFF);
  await tidyUp({ state_dir, keep_images: true });
  const kept = [IMAGE, markOf(IMAGE)].sort();
  assert.deepEqual(images(), kept);
  const before = calls().length;
  assert.deepEqual(await tidyUp({ state_dir, keep_images: true }), []);
  assert.equal(calls().length, before, 'there is nothing to ask');
  await tidyUp({ state_dir, keep_images: false });
  assert.deepEqual([images(), traces(state_dir)], [[], []]);
});

test('an image that the person removed and fetched again is theirs', async (t) => {
  const { state_dir, images, image } = computer(t);
  image(IMAGE);
  writeTrace(state_dir, { ...CUT_OFF, ended: true });
  await tidyUp({ state_dir, keep_images: false });
  assert.deepEqual([images(), traces(state_dir)], [[IMAGE], []]);
});

test('nothing is forgotten while the container program is off or a download may still arrive', async (t) => {
  const { state_dir, docker, images, image } = computer(t);
  writeTrace(state_dir, CUT_OFF);
  writeFileSync(join(docker, 'stopped'), '');
  assert.match((await tidyUp({ state_dir, keep_images: false })).join(), /can only be removed while/);
  assert.equal(traces(state_dir).length, 1);
  rmSync(join(docker, 'stopped'));
  assert.deepEqual(await tidyUp({ state_dir, keep_images: false }), []);
  assert.equal(traces(state_dir).length, 1, 'the download may still run');
  image(IMAGE);
  await tidyUp({ state_dir, keep_images: false });
  assert.deepEqual([images(), traces(state_dir)], [[], []]);
  writeTrace(state_dir, CUT_OFF);
  await tidyUp({ state_dir, keep_images: false, now: Date.now() + 11 * 60_000 });
  assert.deepEqual(traces(state_dir), [], 'by then it has ended');
});

/** Never called. The check of the types fails when the runner of the program takes a project from this computer. */
export const notFromHere = (work: Work, options: Omit<RunJobOptions, 'log_dir' | 'rehearse_with'>): unknown =>
  // @ts-expect-error `rehearse_with` is only for `runJob`, which the practice world calls itself.
  createRunner({ state_dir: '' }).run(work, { ...options, rehearse_with: 'file:///somewhere' });

test('looking at the list of downloaded images removes none of them', async (t) => {
  const { state_dir, images, image } = computer(t);
  image(IMAGE);
  image(markOf(IMAGE));
  const runner = createRunner({ state_dir });
  const store = (await runner.sandbox()) as unknown as { pulledImages(): Promise<unknown[]> };
  assert.equal((await store.pulledImages()).length, 1);
  await runner.close();
  assert.equal(images().length, 2);
});

test('a proof counts only for the container program with which it was made, and a failure is not remembered as one', async (t) => {
  const { state_dir, docker } = computer(t);
  const profiles = async (): Promise<string[]> => {
    const runner = createRunner({ state_dir });
    const found = await runner.profiles();
    await runner.close();
    return found;
  };
  // This container program starts nothing, so only what needs no container is offered.
  assert.deepEqual(await profiles(), ['docs-only']);
  assert.equal(existsSync(join(state_dir, 'proven.json')), false);

  const sandbox = new ContainerSandbox();
  const engine = await sandbox.describeEngine();
  await sandbox.close();
  rememberProof(
    state_dir,
    `${await standardRecipeDigest()} ${engine}`,
    ['docs-only', 'node-test'],
    Date.now(),
  );
  assert.deepEqual(await profiles(), ['docs-only', 'node-test']);
  standIn(docker, 'docker', DOCKER.replace("ServerVersion: '29'", "ServerVersion: '30'"));
  assert.deepEqual(await profiles(), ['docs-only']);
});

test('a note about an earlier job that nobody can read stops nothing and removes nothing', async (t) => {
  const { state_dir, containers, calls } = computer(t);
  writeTrace(state_dir, CUT_OFF);
  const [name] = traces(state_dir);
  for (const text of ['{', '{"session":"../x","images":[],"ended":false}', '']) {
    writeFileSync(join(state_dir, 'leftovers', name!), text);
    assert.deepEqual(await tidyUp({ state_dir, keep_images: false }), [], text);
  }
  assert.deepEqual([containers(), calls()], [[], []]);
});

test('what was proven counts for the same engine and setup only, and not for ever', (t) => {
  const state_dir = tempDir(t);
  const all = ['docs-only', 'node-test', 'custom'] as const;
  assert.equal(provenBefore(state_dir, 'a', 0), null);
  rememberProof(state_dir, 'a', all, 0);
  assert.deepEqual(provenBefore(state_dir, 'a', 29 * DAY), all);
  assert.equal(provenBefore(state_dir, 'b', 0), null);
  assert.equal(provenBefore(state_dir, 'a', 30 * DAY), null);
  rememberProof(state_dir, 'a', ['docs-only', 'node-test'], 0);
  assert.equal(provenBefore(state_dir, 'a', DAY), null, 'something was missing, so it is soon tried again');
  writeFileSync(join(state_dir, 'proven.json'), '{');
  assert.equal(provenBefore(state_dir, 'a', 0), null);
});
