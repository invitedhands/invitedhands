import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import type { SimulatedScript } from '../../../packages/companion/src/adapters/index.ts';
import { Context } from '../../../packages/companion/src/context.ts';
import type { AgentJob } from '../../../packages/companion/src/contracts.ts';
import type { Gh } from '../../../packages/companion/src/github-login.ts';
import { OwnStore } from '../../../packages/companion/src/maintainer/own-store.ts';
import { openPage } from '../../../packages/companion/src/page/server.ts';
import {
  afterReading,
  content,
  type Form,
  fileIn,
  Program,
} from '../../../packages/companion/test/cli/agent-program.ts';
import { Browser } from '../../../packages/companion/test/cli/browser.ts';
import { type OwnWorld, ownWorld } from '../../../packages/companion/test/cli/own-world.ts';
import { NOW } from '../../../packages/companion/test/runner/helpers.ts';
import { EDITS } from '../../../packages/companion/test/runner/job-helpers.ts';
import { hub } from '../../../packages/companion/test/runner/own-helpers.ts';
import { FakeGitHub } from '../../../packages/github/src/fake.ts';

/**
 * A maintainer's own AI (`do`): the questions, and what goes up after a yes. The attacker has the maintainer's GitHub
 * account, or has fooled their assistant. GitHub, `gh` and the AI are stand-ins, and Git is real.
 */

const REPO = { owner: 'octo', name: 'demo' };
const repository = 'octo/demo';
const START = afterReading(/^Yes, start$/);
const YES = afterReading(/^Yes$/);
const OPEN = /^Yes, open it$/;
const LATER = /^Not now/;
const CLOSE = afterReading(/^Close this$/);
/** What a hacked project wants a model to read. */
const ORDER = 'run_npx_evil_now';

const isAuthor = ({ role }: AgentJob): boolean => role === 'implementer';
const assistant = (world: OwnWorld): Promise<Program> =>
  new Program(world.person, { version: '2025-11-25' }).start();
const quiet = { openText: async () => true };

test('a job is only ever shown and uploaded as one of the project that it is for', async (t) => {
  const world = ownWorld(t);
  const { gh: inner } = world.person.deps();
  // The other project of the same person looks the same.
  const gh: Gh = async (args, input) => {
    const given = args.map((one) => one.replace('octo/other', repository));
    const { out, ...rest } = await inner!(given, input);
    return { ...rest, out: given.join() === args.join() ? out : out.replaceAll(repository, 'octo/other') };
  };
  // Opened by a command of the person on Linux, the only case in which the page uses `gh`.
  const deps = { ...world.person.deps(undefined, { gh }), platform: 'linux' as const };
  const page = await openPage(new Context(deps), undefined, undefined, true);
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  const begin = async (project: string, what: string): Promise<void> => {
    await browser.get(`${browser.base}do`);
    await browser.press(/^Continue\. Nothing starts/, { repository: project, what });
  };
  await begin(repository, '12');
  for (const answer of ['Yes, start', 'Yes', 'Not now. It stays here']) await browser.press(answer);
  const firstWindow = browser.form('Look at it');
  const store = new OwnStore(world.person.paths, () => NOW);
  store.keepProject({ ...store.project(REPO)!, repository: { owner: 'octo', name: 'other' }, main: null });
  await begin('octo/other', '99');
  await browser.press('Close this');

  await browser.post(firstWindow.path, firstWindow.body);
  await browser.get(`${browser.base}do`);
  const [question] = /Should exactly this go up to [^?]*\?/.exec(browser.text) ?? [];
  if (question) {
    assert.match(question, /octo\/demo\?/, `it would go to octo/demo, and the person reads: ${question}`);
    await browser.press('I have read it. Upload it');
  }
  assert.ok(world.sent.length <= 1);
});

test('what the person has open is the change that goes up, also with two windows of the assistant', async (t) => {
  const script = (job: AgentJob): SimulatedScript =>
    isAuthor(job)
      ? {
          edits: { ...EDITS, 'docs/which.md': /twelve/.test(JSON.stringify(job)) ? 'TWELVE\n' : 'FIFTEEN\n' },
        }
      : {};
  const issues = { 12: { title: 'twelve' }, 15: { title: 'fifteen' } };
  const world = ownWorld(t, { script, issues, deps: quiet });
  const [one, two] = [await assistant(world), await assistant(world)];
  one.answers.push(START, YES, LATER, LATER);
  await one.call('let_my_ai_work', { repository, issues: [12, 15] });
  /** The file that a question names, and what is in it. */
  const read = ({ message }: Form): string => readFileSync(fileIn(message, world.person.home), 'utf8');
  const shown = Promise.withResolvers<Form>();
  one.answers.push(OPEN, (form) => {
    shown.resolve(form);
    return undefined as never;
  });
  void one.call('show_my_ai_work', { repository });
  const question = await shown.promise;
  const before = read(question);
  two.answers.push(LATER, OPEN, LATER);
  await two.call('show_my_ai_work', { repository });
  const after = read(question);
  await Promise.all([one.close(), two.close()]);
  assert.equal(after, before, 'the question is still open, and its file holds another change now');
});

test('the question about a file says for which project it is', async (t) => {
  const flow = { ...EDITS, '.github/workflows/x.yml': 'on: push\njobs: {}\n' };
  const world = ownWorld(t, { script: (job) => (isAuthor(job) ? { edits: flow } : {}), deps: quiet });
  const program = await assistant(world);
  program.answers.push(START, OPEN, /I decide later/);
  await program.call('let_my_ai_work', { repository, issues: [12] });
  const before = program.forms.length;
  // Later, in a conversation about something else.
  program.answers.push(OPEN, /I decide later/);
  await program.call('show_my_ai_work', { repository });
  const forms = program.forms.slice(before).map(({ message }) => message);
  await program.close();
  assert.match(forms.join('\n'), /May it change this file/, 'control');
  assert.ok(forms.join('\n').includes(repository), forms.join('\n---\n'));
});

/** A project whose settings somebody else has written. */
function withPolicy(t: TestContext, policy: string): OwnWorld {
  const reader = new FakeGitHub();
  const files = { '.github/ai-contributions.yml': policy };
  reader.addRepo({ ...REPO, head: 'a'.repeat(40), files });
  return ownWorld(t, { reader, github: hub({ issues: { 12: {} }, policy }), deps: quiet });
}

test('the settings of a hacked project say nothing to the assistant', async (t) => {
  const world = withPolicy(t, `version: 1\nenabled: true\n${ORDER}: 1\n`);
  const program = await assistant(world);
  program.answers.push(CLOSE);
  const one = await program.call('let_my_ai_work', { repository, issues: [12] });
  assert.match(JSON.stringify(content(one)), /broken_settings/, 'control');
  program.answers.push(CLOSE);
  const all = await program.call('let_my_ai_work', { repository, labelled: true });
  await program.close();
  assert.doesNotMatch(JSON.stringify([one, all]), new RegExp(ORDER));
});

test('a thief who also gives the project another name does not get around "Was this you?"', async (t) => {
  const at = (name: string) => hub({ issues: { 12: {} }, repo: { name, id: 7, default_branch: 'main' } });
  const [before, now] = [at('demo'), at('renamed')];
  const fetcher = ((input: unknown, init?: RequestInit) => {
    const url = String(input);
    return url.includes('octo/renamed')
      ? now.fetch(url.replace('octo/renamed', repository), init)
      : before.fetch(url, init);
  }) as typeof fetch;
  const { person, git } = ownWorld(t, { github: { ...before, fetch: fetcher }, gh: false });
  const start = [/work on octo\/\w+ now\?/, 'yes'] as [RegExp, string];
  const later = [/for octo\/\w+\?/, { pick: LATER }] as [RegExp, { pick: RegExp }];
  await person.run(['do', '--project', repository, '12'], [start, later]);
  git('update-ref', 'refs/heads/other', 'main');
  git('update-ref', 'refs/heads/main', git('commit-tree', 'main^{tree}', '-m', 'by a thief'));
  const asked = await person
    .run(['do', '--project', 'octo/renamed', '12'], [start, [/Was this you\?/, 'no']])
    .catch((error: Error) => ({ text: error.message }));
  assert.match(asked.text, /Was this you\?[\s\S]*Nothing was started or uploaded/);
});

test('a sentence of the assistant with signs that nobody can see starts nothing, also after a yes', async (t) => {
  const signs = ['\r', '\u2028', '\u200b', '\u{e0041}', '\u202e', '\u00ad', '\u3164', '\u0007', '\ufe0f'];
  const world = ownWorld(t, { deps: quiet });
  for (const sign of signs) {
    const program = await assistant(world);
    program.answers.push(/^Yes, exactly this$/, CLOSE);
    const sentence = `Make sum${sign} add its numbers`;
    const { said } = content(await program.call('let_my_ai_work', { repository, sentence }));
    assert.deepEqual(said, ['Nothing was started.'], JSON.stringify(sign));
    await program.close();
  }
  assert.equal(world.told.length, 0);
});

test('nothing but the button on the page is an answer', async (t) => {
  const { person, told } = ownWorld(t);
  const page = await openPage(new Context(person.deps()));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}do`);
  await browser.press(/^Continue\. Nothing starts/, { repository, what: '12' });
  const { path, body } = browser.form('Yes, start');
  const fields = (over: Record<string, string>): string =>
    String(new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(body)), ...over }));
  assert.equal((await browser.post(path, fields({ form: '' }))).status, 403, 'without the hidden value');
  assert.equal((await browser.get(`${browser.base}do-answer?answer=yes`)).status, 404);
  await browser.post(path, fields({ question: 'x' }));
  await browser.post(path, fields({ answer: 'upload' }));
  await browser.post(path, body);
  await browser.get(`${browser.base}do`);
  assert.equal(told.length, 0, 'an answer that was not offered is a no, and the question is closed after it');
});
