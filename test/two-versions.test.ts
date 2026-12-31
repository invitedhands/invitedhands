import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { newFolder } from '../packages/companion/test/system.ts';
import { CHANGES, makeNewer, replaceOnce } from './two-versions/newer.ts';

/**
 * The service changes at once for everybody, and a program only days later. So here a program meets a service that is
 * one version further, people with two versions work on one change, and a newer program reads what is from before.
 * Two copies of our code in a temporary folder do the whole way of a change, with a stand-in for GitHub.
 */

const ROOT = fileURLToPath(new URL('../', import.meta.url));
/** After the first release, this is the source of the version that people have. */
const OLDER = ROOT;

const PACKAGES = ['board', 'companion', 'github', 'interop', 'protocol'];
const HELPERS = 'packages/companion/test/cli/helpers.ts';
const folder = newFolder('two-versions-', after);
const [older, newer] = [join(folder, 'older'), join(folder, 'newer')];

const link = (to: string, from: string): void => symlinkSync(to, from, 'junction');

/** One version of our code, and next to it the service of the other version. */
function copy(from: string, to: string, other: string): void {
  for (const name of PACKAGES)
    for (const part of ['package.json', 'src', 'test'])
      cpSync(join(from, 'packages', name, part), join(to, 'packages', name, part), { recursive: true });
  const modules = join(to, 'node_modules');
  mkdirSync(join(modules, '@invitedhands'), { recursive: true });
  for (const name of readdirSync(join(ROOT, 'node_modules')))
    if (!name.startsWith('.') && name !== '@invitedhands')
      link(join(ROOT, 'node_modules', name), join(modules, name));
  for (const name of PACKAGES)
    link(join(name === 'board' ? other : to, 'packages', name), join(modules, '@invitedhands', name));
  // The stand-ins for GitHub belong to the service.
  for (const name of ['github', 'interop'])
    replaceOnce(
      join(to, HELPERS),
      `'@invitedhands/${name}/fake'`,
      JSON.stringify(pathToFileURL(join(other, 'packages', name, 'src/fake.ts')).href),
    );
}

copy(OLDER, older, newer);
copy(ROOT, newer, older);
makeNewer(newer);

/** The whole way in one of the copies. Fails with what the tests there said. */
function wholeWay(where: string, change: string, people = where): Promise<void> {
  const env = {
    ...process.env,
    NEWER_VERSION: change,
    OTHER_PEOPLE: pathToFileURL(join(people, HELPERS)).href,
    NODE_TEST_CONTEXT: undefined,
  };
  const args = [
    '--disable-warning=ExperimentalWarning',
    '--test',
    '--test-reporter=spec',
    'packages/companion/test/cli/whole-way.test.ts',
  ];
  return new Promise((resolve, reject) => {
    execFile(process.execPath, args, { cwd: where, env, maxBuffer: 2 ** 26 }, (error, out) => {
      if (error) reject(new Error(out.slice(out.indexOf('failing tests:'))));
      else if (/pass 2\b/.test(out)) resolve();
      else reject(new Error(`the tests did not run: ${out}`));
    });
  });
}

// Each run is a process of its own.
describe('two versions', { concurrency: 2 }, () => {
  test("today's program does its work with a newer service", async (t) => {
    const failure = await wholeWay(older, 'everything').catch((error: Error) => error);
    if (!failure) return;
    for (const [name, change] of Object.entries(CHANGES)) await t.test(name, () => wholeWay(older, change));
    throw failure;
  });

  test("today's program and today's check read what people with a newer program signed and wrote", () =>
    wholeWay(older, 'people', newer));

  test('a newer program works with an older service', () => wholeWay(newer, 'everything'));

  test('a newer program and a newer check read what people with an older program signed and wrote', () =>
    wholeWay(newer, 'everything', older));

  test('control: the copies work when nothing is newer', () => wholeWay(older, 'nothing', newer));
});
