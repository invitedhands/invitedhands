import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Predicate, ResultListSchema, type ReviewRole, type TaskStatus } from '@invitedhands/protocol';
import { BoardClient } from '../../companion/src/client.ts';
import type { Context } from '../../companion/src/context.ts';
import { type Enrolled, preview, sendToCopy } from '../../companion/src/flow/release.ts';
import { addPart, POLICY, planned, start } from './planned.ts';
import { DAY, HOUR, MINUTE, type Person, policyText, REPO, World } from './world.ts';

/**
 * The text that goes out is always the one that the program made itself, and the board makes the same one. Each side
 * collects the facts for it in its own way, so every kind of work goes through both here: a difference between two sides
 * of the same version is a mistake. Git and GitHub are made up.
 */

interface Scene {
  w: World;
  /** Who opens the pull request. */
  by: Person;
  task: string;
  /** Somebody else wrote the change, and this is how the board gave it to `by`. */
  opening?: TaskStatus;
  /** The project wants a person who signs or confirms something. */
  person?: true;
}
interface Row {
  name: string;
  scene: () => Promise<Scene>;
  /** What only this kind of work says. Without it a scene could prove nothing. */
  says: RegExp[];
  never?: RegExp;
  /** Only the board knows that no other part is left. It says so in the permission. */
  no_part_left?: true;
}

const PICK = { repositories: [REPO] };
const PLACE = '/v1/repos/acme/widgets';
const COMMIT = 'c'.repeat(40);
const SPONSOR = { read_diff: true, can_explain: true, will_respond: true } as const;
const AUTHOR = { name: 'Somebody', email: 'somebody@example.com' };
const COMES = /This is one part of #10\. A security review of all parts together comes with the last one/;
const NEVER = /This is one part of #10, and no other part is left .* Nobody has looked at the whole\./;

// ---------------------------------------------------------------- scenes

async function reviews(w: World, all: [string, ReviewRole, Partial<Predicate>?][]): Promise<void> {
  for (const [login, role, over] of all) await w.review(await w.person(login), role, over);
}
async function ordinary(policy?: string): Promise<Scene> {
  const w = await World.create(policy === undefined ? {} : { policy });
  const { author, task } = await w.qualified();
  return { w, by: author, task };
}

/** A goal with these parts. */
async function split(...parts: number[]): Promise<World> {
  const policy = POLICY.replace('per_week: 1', 'per_week: 5, max_open_pull_requests: 5');
  const w = await start(policy.replace('[documentation]', '[documentation], max_active: 5'));
  await planned(w);
  for (const number of parts) addPart(w, number);
  return w;
}
async function merge(w: World, issue: number, pull: number, login: string, path: string): Promise<void> {
  const after = { [path]: `${path}\n` };
  await w.addPull(pull, { state: 'merged', author: { login, is_bot: false }, before: {}, after });
  w.github.closeIssue(REPO, issue, [pull]);
}
/** `outside`: what happens to the other part after this one is ready. */
async function onePart(outside: (w: World) => Promise<void> = async () => {}): Promise<Scene> {
  const w = await split(21, 22);
  const { author, task } = await w.qualified(21);
  await outside(w);
  w.now += 11 * MINUTE;
  return { w, by: author, task };
}
async function lastPart(unread: string[]): Promise<Scene> {
  const w = await split(21, 22, 23);
  await merge(w, 21, 101, 'ann', 'docs/a21.md');
  await merge(w, 22, 102, 'Ben', 'docs/b22.md');
  const { author, task, work } = await w.candidate(23);
  assert.deepEqual(work.task.part!.last!.files, ['docs/a21.md', 'docs/b22.md'], 'it is the last one');
  await reviews(w, [
    ['cleo', 'correctness'],
    ['dan', 'security', { unread }],
    ['tim', 'test_run'],
  ]);
  return { w, by: author, task };
}

async function explain(w: World, words: string): Promise<void> {
  const { body } = await w.send(null, 'GET', `${PLACE}/results`);
  const { versions } = ResultListSchema.parse(body).went_back![0]!;
  const boss = await w.person('maintainer');
  const said = { issue: 1, version: versions, answer: 'explain', words };
  const answer = await w.send(boss.key, 'POST', `${PLACE}/answers`, said);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  w.now += 1000;
}
/** It went back once, and somebody else wrote the second version. */
async function secondVersion(): Promise<Scene> {
  const w = await World.create();
  const { task } = await w.candidate();
  await w.sendBack(task);
  const by = await w.person('Ben');
  await w.nextVersion(by, 'Second');
  return { w, by, task };
}
async function withWords(before: (w: World) => Promise<void>): Promise<Scene> {
  const scene = await secondVersion();
  await before(scene.w);
  await explain(scene.w, 'Use the word from the glossary.');
  await scene.w.restOfRound(scene.task);
  return scene;
}

/** An objection counts no more, because its author was blocked. */
async function setAside(): Promise<Scene> {
  const w = await World.create();
  const { author, task } = await w.candidate();
  const maya = await w.person('maya');
  const work = await w.mustClaim(maya, ['security']);
  w.github.outage = 'down';
  await w.submitReview(maya, work, { verdict: 'fail' });
  w.github.outage = null;
  await w.admin({ action: 'revoke_owner', login: 'maya' });
  await reviews(w, [
    ['ann', 'correctness'],
    ['sam', 'security'],
    ['tim', 'test_run'],
    ['dan', 'security'],
  ]);
  return { w, by: author, task };
}

async function openedByBob(): Promise<Scene> {
  const { w, task } = await ordinary();
  const by = await w.person('bob');
  w.now += DAY + HOUR;
  const { body } = await w.send<{ opening: { task: TaskStatus } | null }>(by.key, 'POST', '/v1/openings', {
    repositories: [],
  });
  assert.equal(body.opening?.task.task_id, task);
  return { w, by, task, opening: body.opening.task };
}

async function namedPeople(): Promise<Scene> {
  const w = await World.create({
    policy: policyText('quality: {security_reviewers: [Sam], trusted_reviewers: [maya]}\n'),
  });
  const { author, task } = await w.candidate();
  await reviews(w, [
    ['ann', 'correctness'],
    ['tim', 'test_run'],
    ['sam', 'security'],
    ['maya', 'final'],
  ]);
  return { w, by: author, task };
}

/** No volunteer came for a week. */
async function byTheProject(): Promise<Scene> {
  const w = await World.create();
  const { author, task } = await w.candidate();
  const boss = await w.stranger('maintainer');
  w.now += 7 * DAY + 2 * HOUR;
  for (const role of ['correctness', 'security', 'test_run'] as const) {
    const work = await w.mustClaim(boss, [role], { ...PICK, finish: { issue: 1 } });
    assert.equal((await w.submitReview(boss, work)).status, 200);
  }
  return { w, by: author, task };
}

const ASKS = `---
version: 1
help_docs: {enabled: true, scope: "label:documentation", output: pr, require: ['a changelog entry']}
limits: {max_open_agent_contributions: 9, max_per_contributor_per_week: 9, cooldown_hours: 0}
---

# For agents
`;
async function signedByPerson(): Promise<Scene> {
  const w = await World.create({ policy: policyText().replace('mode: verified_only', '$&, sign_off: dco') });
  w.github.repo(REPO).files['AGENTS-CONTRIBUTING.md'] = ASKS;
  const { author, task } = await w.qualified();
  return { w, by: author, task, person: true };
}

// ---------------------------------------------------------------- the table

const MILD: Partial<Predicate> = {
  findings: [
    {
      severity: 'low',
      category: 'other',
      path: 'docs/guide.md',
      line: 2,
      summary: 'A shorter word would do.',
    },
  ],
};
const ROWS: Row[] = [
  {
    name: 'an ordinary change',
    scene: () => ordinary(),
    says: [/, and the assistants of other volunteers checked it\. We asked no person to read it/],
    never: /This is one part of|went back|\*\*Worth a look/,
  },
  {
    name: 'a change with a mild finding',
    scene: async () => {
      const w = await World.create();
      const { author, task } = await w.candidate();
      await reviews(w, [
        ['ann', 'correctness', MILD],
        ['sam', 'security'],
        ['tim', 'test_run'],
      ]);
      return { w, by: author, task };
    },
    says: [/\*\*Worth a look\.\*\*.*A shorter word would do/s],
  },
  {
    name: 'one part of a goal while another one is left',
    scene: () => onePart(),
    says: [COMES],
    never: NEVER,
  },
  {
    name: 'one part of a goal when somebody else finished the other one',
    scene: () => onePart((w) => merge(w, 22, 102, 'friend', 'src/hidden.ts')),
    says: [NEVER],
    never: COMES,
    no_part_left: true,
  },
  {
    name: 'one part of a goal when the other one was closed without a change',
    scene: () => onePart(async (w) => w.github.closeIssue(REPO, 22, [])),
    says: [NEVER],
    never: COMES,
    no_part_left: true,
  },
  {
    name: 'the last part, when the security review read all parts together',
    scene: () => lastPart([]),
    says: [/^Closes #23, /m],
    never: /This is one part of|left out \d+ of the changed files/,
  },
  {
    name: 'the last part, when the security review left out a file of another part',
    scene: () => lastPart(['docs/a21.md']),
    says: [
      /the security review of all parts of goal 10 together left out 1 of the changed files: docs\/a21\.md/,
    ],
    never: /This is one part of/,
  },
  {
    name: 'a second version with words of the project',
    scene: () => withWords(async () => {}),
    says: [
      /One version before this went back after reviews\. Another account wrote a part of it with AI: \W*author1/,
      /\*\*Said in the name of this project,\*\*.*maintainer.*Use the word from the glossary\./,
    ],
    never: /without the last thing that this project said/,
  },
  {
    name: 'a second version with a review that was made before the project said something',
    scene: () => withWords(async (w) => void (await w.review(await w.person('eve'), 'correctness'))),
    says: [/1 of 2 reviews was made without the last thing that this project said/],
  },
  {
    name: 'a change with an objection that counts no more',
    scene: setAside,
    says: [/One objection was set aside, because its author was blocked/],
  },
  {
    name: 'a change that somebody else opens',
    scene: openedByBob,
    says: [/wrote it for the account \W*author1\W+The account \W*bob\W* opened it and did not write it\./],
  },
  {
    name: 'a change with a named security reviewer and a last check',
    scene: namedPeople,
    says: [
      /the security review was made for \W*sam\W*, whom you named for it/,
      /the last check was made for \W*maya\W*, whom you trust/,
    ],
  },
  {
    name: 'a change that the project checked itself',
    scene: byTheProject,
    says: [/\*\*Checked by the project itself\.\*\* No volunteer came within 7 days\./],
    never: /other volunteers/,
  },
  {
    name: 'a change that a person signs and confirms',
    scene: signedByPerson,
    says: [
      /I have read it, can explain it, and will answer review comments/,
      /I was also asked to confirm, and did:\n\n- .*changelog/,
    ],
  },
];

// ---------------------------------------------------------------- both sides

/** What the program does with a finished change, up to the branch. That one is not made. */
async function program({ w, by, task, opening, person }: Scene) {
  const fetch: typeof globalThis.fetch = (input, init) => w.handle(new Request(input, init));
  const now = () => w.now;
  const client = new BoardClient({ origin: w.config.origin, key: by.key, fetch, now });
  const account = w.accountOf(by)!;
  const board_key = w.keys.board.publicKey;
  const enrolled = { login: by.login, standing: 'verified', at: w.now, board_key, account } as const;
  const identity: Enrolled = { key: by.key, board: w.config.origin, enrolled, by_gh: null };
  const shown = await preview(client, identity, opening ?? (await client.task(task)), {
    for_others: opening !== undefined,
  });
  assert.equal(shown.person, person ?? false);
  const pushed: string[] = [];
  const branch = {
    push: async () => {
      pushed.push(shown.branch);
      return COMMIT;
    },
    cleanup: async () => {},
    compare_url: 'https://github.com/',
    paste_body: false,
  };
  const ctx = { deps: { now, prepareBranch: async () => async () => branch } } as unknown as Context;
  const signed = person && { sponsor: SPONSOR, confirmed: shown.status.confirmations, author: AUTHOR };
  const send = (text: Partial<typeof shown> = {}) =>
    sendToCopy(
      ctx,
      client,
      identity,
      { ...shown, ...text },
      { copy: 'widgets', author: AUTHOR, signed: signed ?? null, ask: false, stillAllowed: () => {} },
    );
  return { shown, send, pushed };
}

for (const { name, scene, says, never, no_part_left = false } of ROWS)
  test(`the board and the program make the same text for ${name}`, async () => {
    const { shown, send, pushed } = await program(await scene());
    const { release, text } = await send();
    assert.deepEqual(text, { title: release.title, body: release.body });
    assert.equal(release.no_part_left, no_part_left);
    if (!COMES.test(shown.body)) assert.equal(shown.body_when_last, shown.body);
    for (const sentence of says) assert.match(release.body, sentence);
    if (never) assert.doesNotMatch(release.body, never);
    assert.deepEqual(pushed, [shown.branch]);
  });

test('another text of the board neither stops the program nor goes out', async () => {
  const { shown, send, pushed } = await program(await onePart());
  const own = { title: `${shown.title}!`, body: `${shown.body}\n\nOne sentence more.` };
  const { release, text } = await send(own);
  assert.notEqual(release.title, own.title);
  assert.notEqual(release.body, own.body);
  assert.deepEqual(text, own);
  assert.deepEqual(pushed, [shown.branch]);
});
