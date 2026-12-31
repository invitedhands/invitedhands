import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Sandbox } from '../../src/contracts.ts';
import type { ImageStore } from '../../src/flow/images.ts';
import { SandboxError } from '../../src/sandbox/errors.ts';
import { createSimulatedSandbox } from '../../src/sandbox/index.ts';
import type { RemovedImage } from '../../src/sandbox/pulled-images.ts';
import { standIn } from '../system.ts';
import { content, Program } from './agent-program.ts';
import { type Answer, finished, INIT, NOW, Person, put, reviewWaiting, withRole } from './helpers.ts';
import { queueProject } from './queue-project.ts';

/** Images are the largest thing that comes to a computer, so they leave it again. The container program is made up here. */

const LARGE = { name: 'docker.io/library/big:1', bytes: 3.2e9, disk_bytes: 12.8e9 };
const QUESTION =
  /big:1[\s\S]*Download: 3\.2 GB\. On your disk: about 12\.8 GB\.\s+It is removed again afterwards\.\s+Download 3\.2 GB now\?/;

const digest = `sha256:${'0'.repeat(64)}`;
const image = (name: string, bytes: number, outcome: RemovedImage['outcome'] = 'removed'): RemovedImage => ({
  ...{ image: `docker.io/${name}@${digest}`, bytes, outcome },
});

/** A computer with a container program. `images` is null while that does not run. */
function withImages(t: TestContext, images: RemovedImage[] | null) {
  const store: ImageStore & { removals: number } = {
    removals: 0,
    pulledImages: async () => {
      if (images === null) throw new SandboxError('unavailable', 'Docker is not running');
      return store.removals > 0 ? images.filter(({ outcome }) => outcome === 'in_use') : images;
    },
    removePulledImages: async () => {
      if (images === null) throw new SandboxError('unavailable', 'Docker is not running');
      store.removals++;
      return images;
    },
  };
  const sandbox: Sandbox & ImageStore = { ...createSimulatedSandbox(), ...store };
  const person = new Person(t, 'ada', { runner: { sandbox: async () => sandbox } });
  const programs = path.join(person.home, '.local', 'bin');
  mkdirSync(programs, { recursive: true });
  standIn(programs, 'docker', 'process.exitCode = 1;');
  return { person, store };
}

test('a volunteer is asked before a large image arrives, and only a yes counts', async (t) => {
  const answers: boolean[] = [];
  const { world } = await reviewWaiting(t);
  const person = await new Person(t, 'grace', {
    fetch: world.fetch,
    now: () => world.now,
    runner: {
      run: async (work, { confirm_download }) => {
        answers.push(await confirm_download!(LARGE));
        return answers.at(-1)
          ? finished(work, NOW)
          : {
              outcome: 'abandoned',
              reason: 'the image is a download of 2.0 GB, and you did not agree to that',
              local_log_path: null,
            };
      },
    },
  }).join(world);
  const START: Answer = [/Do this job now/, 'yes'];
  const no = await person.run(['work'], [START, [QUESTION, 'no']]);
  assert.match(no.text, /you did not agree to the large download that it needs/);
  assert.equal(world.sent('POST', '/release'), 1, 'the job goes to somebody else');
  assert.deepEqual(answers, [false]);
});

test('a maintainer who tries the tests is asked the same, and a program never says yes', async (t) => {
  const answers: boolean[] = [];
  const simulated = createSimulatedSandbox();
  const sandbox: Sandbox = {
    ...simulated,
    run: async (profile, tree, options, signal) => {
      answers.push(await options.confirm_download!(LARGE));
      if (!answers.at(-1)) throw new SandboxError('unavailable', 'you did not agree to that');
      return simulated.run(profile, tree, options, signal);
    },
  };
  const { person, repo, file } = queueProject(t, { runner: { sandbox: async () => sandbox } });
  put(
    file,
    `version: 1\nenabled: true\ntasks: {types: [documentation]}\nquality: {test_profile: custom}\ntest_plan:\n  image: ${LARGE.name}@${digest}\n  tests: [go test ./...]\n`,
  );
  const attempt = ['policy', 'try', repo];
  // It may take more than one try, so the image stays for as long as that.
  const question = /It stays until you are finished here, and is then removed\.\s+Download 3\.2 GB now\?/;
  assert.equal((await person.run(attempt, [[question, 'yes']])).code, 0);
  assert.match(
    (await person.run(attempt, [[question, 'no']])).text,
    /Nothing was tried, because you did not agree to the download/,
  );
  assert.notEqual((await person.run(attempt, [], false)).code, 0);
  const env = { ...person.env, CLAUDECODE: '1' };
  assert.notEqual((await person.run(attempt, [], true, { env })).code, 0);
  assert.deepEqual(answers, [true, false, false, false]);
});

const KEEP = [...INIT, '--keep-downloads'];

test('images are kept only for somebody who chose that, who sees their size, and they go when that ends', async (t) => {
  const { person, store } = withImages(t, [
    image('library/golang:1.25', 1.3e9),
    image('library/node:24', 0.4e9, 'in_use'),
    image('library/python:3.13', 0.3e9, 'yours_too'),
  ]);
  await person.run(INIT, [], false);
  assert.equal(person.config().keep_images, false);
  assert.doesNotMatch((await person.run(['status', '--offline'])).text, /Kept for tests/);

  await person.run(KEEP, [], false);
  assert.equal(person.config().keep_images, true);
  const { text } = await person.run(['status', '--offline']);
  assert.match(
    text,
    /Kept for tests: 3 images, together at most 2\.0 GB\. To change that: invitedhands setup/,
  );
  assert.equal(store.removals, 0);

  const change: Answer[] = [
    [/What do you want to change\?/, { pick: /Downloads for tests: stay on this computer/ }],
    [/Do you want to keep what is downloaded for tests\?/, 'no'],
    [/What do you want to change\?/, { pick: /Nothing more/ }],
    [/Is this right\?/, { pick: /Yes, save/ }],
  ];
  const ended = await person.run(['setup'], change);
  assert.match(
    ended.text,
    /Removed 1 container image\.\n.*node:24 stays, because a container still uses it\.\n.*python:3\.13 stays, because you use it yourself/,
  );
  assert.deepEqual([store.removals, person.config().keep_images], [1, false]);
});

test('a container program that does not run stops nobody from changing their answers', async (t) => {
  const { person } = withImages(t, null);
  await person.run(KEEP, [], false);
  assert.match((await person.run(['status', '--offline'])).text, /Kept for tests: unknown, because/);
  const { code, text } = await person.run(INIT, [], false);
  assert.equal(code, 0);
  assert.match(text, /Saved\.[\s\S]*does not answer: Docker is not running/);
  assert.equal(person.config().keep_images, false);
});

test('a job hands the choice to whoever cleans up', async (t) => {
  const { world } = await reviewWaiting(t);
  const closed: unknown[] = [];
  const person = await new Person(t, 'grace', {
    fetch: world.fetch,
    now: () => world.now,
    runner: { close: async (options) => void closed.push(options) },
  }).join(world);
  await person.run(
    ['work'],
    [
      [/Do this job now/, 'yes'],
      [/Send this result/, { pick: /No, throw/ }],
    ],
  );
  assert.deepEqual(closed, [{ keep_images: false }]);
});

test('removing everything includes the images, with the same one question', async (t) => {
  const { person, store } = withImages(t, [image('library/golang:1.25', 1.3e9)]);
  await person.run(INIT, [], false);
  const all: Answer = [/config\.json[\s\S]*golang:1\.25, 1\.3 GB[\s\S]*Remove all of this\?/, 'yes'];
  assert.match((await person.run(['uninstall'], [all])).text, /Removed 1 container image/);
  assert.equal(store.removals, 1);
  assert.ok(!existsSync(person.paths.config));

  const stopped = withImages(t, null).person;
  await stopped.run(INIT, [], false);
  const { code, text } = await stopped.run(['uninstall', '--yes'], [], false);
  assert.equal(code, 0, 'the files can go without it');
  assert.match(text, /Once it runs, "invitedhands uninstall" lists and removes them/);
  assert.ok(!existsSync(stopped.paths.config));

  // The same in the form of an assistant.
  await stopped.run(INIT, [], false);
  const program = await new Program(stopped).start();
  program.answers.push(/^Yes, remove all of it$/);
  assert.equal(content(await program.call('remove_everything')).removed, true);
  await program.close();
  assert.ok(!existsSync(stopped.paths.config));

  await stopped.run(withRole('review,write'), [], false);
  const never = await stopped.run(['uninstall', '--yes'], [], false);
  assert.doesNotMatch(never.text, /container/i, 'nobody else has to know that word');
});

/** A computer whose last job was cut off. `tidied` holds what each command handed over. */
function cutOff(t: TestContext, says: () => Promise<string[]> = async () => ['Removed what was left.']) {
  const tidied: { state_dir: string; keep_images: boolean }[] = [];
  const tidyUp = (settings: (typeof tidied)[number]): Promise<string[]> => {
    tidied.push(settings);
    return says();
  };
  return { ...queueProject(t, { deps: { tidyUp } }), tidied };
}

test('the next command removes what a job left that was cut off, whatever that command is', async (t) => {
  const { person, tidied } = cutOff(t);
  await person.run(['status'], [], false);
  assert.equal(tidied.length, 0, 'nothing was ever kept here, so nothing is looked for');
  await person.run(INIT, [], false);
  tidied.length = 0;
  await person.run(['status', '--help'], [], false);
  assert.equal(tidied.length, 0);
  const { text } = await person.run(['status', '--offline'], [], false);
  assert.match(text, /^Removed what was left\.\n/);
  assert.deepEqual(tidied, [{ state_dir: person.paths.stateDir, keep_images: false }]);
  await person.run(KEEP, [], false);
  await person.run(['history'], [], false);
  assert.equal(tidied.at(-1)?.keep_images, true, 'what somebody wants to keep stays');
});

test('tidying never stops a command, and never takes anything from a job that runs', async (t) => {
  const broken = cutOff(t, async () => {
    throw new Error('the disk is full');
  });
  await broken.person.run(INIT, [], false);
  const { code, text } = await broken.person.run(['status', '--offline'], [], false);
  assert.equal(code, 0);
  assert.doesNotMatch(text, /disk is full/);

  // A maintainer who tries their tests has a container as well, and a second window.
  const { person, repo, file, tidied } = cutOff(t);
  await person.run(INIT, [], false);
  put(file, 'version: 1\nenabled: true\ntasks: {types: [tests]}\nquality: {test_profile: node-test}\n');
  const simulated = createSimulatedSandbox();
  let meanwhile = 0;
  const sandbox: Sandbox = {
    ...simulated,
    run: async (...args) => {
      const before = tidied.length;
      assert.equal((await person.run(['status', '--offline'], [], false)).code, 0);
      assert.equal(tidied.length, before, 'the second window leaves it alone');
      const second = await person.run(['policy', 'try', repo], [], false);
      assert.match(second.text, /Another job is running on this computer/);
      meanwhile++;
      return simulated.run(...args);
    },
  };
  const runner = async () => ({ ...(await person.deps().runner()), sandbox: async () => sandbox });
  await person.run(['policy', 'try', repo], [], false, { runner });
  assert.equal(meanwhile, 1);
});
