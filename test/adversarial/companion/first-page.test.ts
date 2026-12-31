import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { askToHelpAlone } from '../../../packages/companion/src/background/ask.ts';
import type { Config } from '../../../packages/companion/src/config.ts';
import { Context } from '../../../packages/companion/src/context.ts';
import type { Person as Asker, Question } from '../../../packages/companion/src/flow/person.ts';
import { elicitation, firstPage } from '../../../packages/companion/src/mcp/ask.ts';
import { addProject } from '../../../packages/companion/src/repositories.ts';
import {
  CLOSED,
  type Form,
  Program,
  type Response,
  typed,
} from '../../../packages/companion/test/cli/agent-program.ts';
import { free, helper } from '../../../packages/companion/test/cli/by-itself.ts';
import {
  ASKING,
  contribute,
  fakeGit,
  installAgent,
  Person,
  POLICY,
  qualified,
  REPO,
  reviewWaiting,
  World,
} from '../../../packages/companion/test/cli/helpers.ts';
import { copiesOf, withGitHub } from '../../../packages/companion/test/cli/public-github.ts';

/**
 * A form of an assistant has four rows, and what does not fit is behind "Read on". Nobody has to press that. So what a
 * person has to know before a yes stands on the first page, also when a project does something to push it away.
 */

const words = (message: string): string => message.replace(/\s+/g, ' ');
const pageOf = (question: Question): string =>
  words(String(elicitation(firstPage({ kind: 'question', id: 'x', question }), true).message));

/** The forms that somebody sees who presses these choices and never "Read on". */
async function forms(person: Person, tool: string, input: object, answers: Response[]): Promise<string[]> {
  const program = await new Program(person).start();
  program.answers.push(...answers, ...Array.from({ length: 5 }, () => CLOSED));
  await program.call(tool, input as Record<string, unknown>).catch(() => null);
  await program.close();
  return program.forms.map(({ message }: Form) => words(message));
}

const helpsAlone = (person: Person): void => {
  const change = (old: Config): Config => ({
    ...old,
    schedule: { ...old.schedule, enabled: true },
    consent: { ...old.consent, unattended: old.consent.network },
  });
  new Context(person.deps()).configs.update(change);
};

/** What somebody is asked who lets the computer help by itself. */
async function byItself(
  t: TestContext,
  { own = false, method = 'api_key' }: { own?: boolean; method?: 'plan' | 'api_key' } = {},
): Promise<string> {
  const world = await World.create();
  const adapter = free({ authStatus: async () => ({ state: 'signed_in', method }) });
  const support = { ...adapter.support, unattended_logins: [method] };
  const runner = { adapters: async () => [{ ...adapter, support }] };
  const { person } = helper(t, world, 'grace', { runner });
  await person.join(world, [], [[/Should this computer help by itself\?/, { pick: /No, ask me/ }]]);
  const ctx = new Context(person.deps());
  if (own) ctx.configs.update((old) => addProject(old, { owner: 'grace', name: 'tools' }, 'manual'));
  const asked: Question[] = [];
  const asker = {
    choose: async (question: Question) => {
      asked.push(question);
      return null;
    },
    tell: () => {},
  } as unknown as Asker;
  await askToHelpAlone(ctx, asker);
  assert.match(asked[0]?.ask ?? '', /help by itself/, 'control');
  return pageOf(asked[0]!);
}

test('whoever lets the computer work alone with an API key reads that each job costs money', async (t) => {
  assert.match(await byItself(t), /dollar|money/i);
});

test('the number of jobs on the first page is the most there can be', async (t) => {
  assert.match(await byItself(t, { own: true }), /final check|25/);
});

test('with a plan and projects of their own, somebody who writes changes reads that they go out under their name', async (t) => {
  const asked = [await byItself(t, { method: 'plan' }), await byItself(t, { own: true, method: 'plan' })];
  assert.match(asked[0]!, /could limit your account.*under your GitHub name/, 'control');
  for (const part of [
    /without asking you/,
    /could limit your account/,
    /25 checks in your own projects/,
    /any paid credits/,
    /under your GitHub name/,
  ])
    assert.match(asked[1]!, part);
});

test('nobody is told that they see each job first when jobs start by themselves', async (t) => {
  const { person } = await reviewWaiting(t);
  helpsAlone(person);
  const program = await new Program(person).start();
  const all: string[] = [];
  const read =
    (then: Response) =>
    (form: Form): Record<string, unknown> => {
      all.push(words(form.message));
      return then as Record<string, unknown>;
    };
  const on = { action: 'accept', content: { answer: 'read_on' } };
  program.answers.push(read(on), read(on), read(on), read(on), read(CLOSED));
  await program.call('offer_contribution', { repository: 'acme/widgets' });
  await program.close();
  assert.match(all[0] ?? '', /Would you like to help\?/, 'control');
  assert.doesNotMatch(all.join(' '), /You see the job before it starts/);
});

test('a long name of a project pushes nothing off the first page', async (t) => {
  const { person } = await reviewWaiting(t);
  helpsAlone(person);
  const said = async (repository: string) => (await forms(person, 'choose_project', { repository }, []))[0]!;
  assert.match(await said('nobody/here'), /without asking you/, 'control');
  assert.match(await said(`${'a'.repeat(39)}/${'b'.repeat(100)}`), /without asking you/);
});

test('whoever starts a job in which code of the project runs here reads that', async (t) => {
  const world = await World.create();
  world.addProject(REPO, POLICY);
  world.addIssue(1);
  const options = { fetch: world.fetch, now: () => world.now };
  const person = await new Person(t, 'author', options).join(world);
  await person.run(['projects', 'register', 'acme/widgets']);
  const seen = await forms(person, 'offer_contribution', { repository: 'acme/widgets' }, [/^One job now$/]);
  assert.match(seen.at(-1)!, /Do this job now\?/, 'control');
  assert.match(seen.at(-1)!, /container|sealed|tests run/i);
});

test('whoever sends a change to their copy reads that programs of the project can run there', async (t) => {
  const world = await World.create();
  copiesOf(world).set('widgets', { actions: true, created_at: '', parent: 'acme/widgets' });
  const git = fakeGit({ prepared: [], pushed: 0, cleaned: 0 });
  const { author } = await qualified(t, world, { ...git, fetch: withGitHub(world) });
  const seen = await forms(author, 'open_finished_change', {}, []);
  assert.match(seen[0] ?? '', /Send it to your copy\?/, 'control');
  assert.match(seen[0]!, /Actions/);
});

test('whoever sets it up reads that an employer who pays has to agree', async (t) => {
  const person = new Person(t, 'ada');
  installAgent(person.home);
  const [short] = await forms(person, 'set_up_helping', {}, []);
  assert.match(short!, /help open source\?.*employer/, 'one yes for everything');
  const seen = await forms(person, 'set_up_helping', {}, [
    /^Let me choose the details/,
    /^Wherever help is needed/,
    typed({ review: true, write: false }),
    /^One, at most 15 minutes$/,
  ]);
  assert.match(seen.at(-1)!, /Is this right\?/, 'control');
  assert.match(seen.join(' '), /employer/);
});

test('whoever sends a result reads that its words become public', async (t) => {
  const { person } = await reviewWaiting(t);
  const answers = [/^One job now$/, /^Yes, start$/];
  const seen = await forms(person, 'offer_contribution', { repository: 'acme/widgets' }, answers);
  assert.match(seen.at(-1)!, /Send this result/, 'control');
  assert.match(seen.at(-1)!, /public/);
});

test('that the words become public stands on the first page, also with a long address and a long name', async (t) => {
  const world = await World.create({ origin: 'https://invitedhands-board.name-of-an-account.workers.dev' });
  world.addProject(REPO, ASKING());
  world.addIssue(1);
  const options = { fetch: world.fetch, now: () => world.now };
  const author = await new Person(t, 'mona', options).join(world);
  await author.run(['projects', 'register', 'acme/widgets']);
  await contribute(author, 'implementer');
  const person = await new Person(t, 'a'.repeat(39), options).join(world);
  const answers = [/^One job now$/, /^Yes, start$/];
  const seen = await forms(person, 'offer_contribution', { repository: 'acme/widgets' }, answers);
  assert.match(seen.at(-1)!, /Send this .*workers\.dev\?/, 'control');
  assert.match(seen.at(-1)!, /become public/);
});
