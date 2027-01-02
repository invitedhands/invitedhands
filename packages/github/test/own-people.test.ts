import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestOf, type Evidence, generateKey, toldIn } from '@invitedhands/protocol';
import { type Confirmation, type ConfirmOptions, confirmSigners, notVolunteers } from '../src/confirm.ts';
import {
  BOARD,
  bundleOf,
  certified,
  DECIDED,
  gistPath,
  HEAD,
  type Pages,
  pages,
  signer,
  taskFor,
} from './signed-evidence.ts';

/** Checks that the project made itself because no volunteer came: what GitHub shows about who did them, and when. */

const DAY = 24 * 60 * 60_000;
const ISSUE = '/repos/org/project/issues/7';
const board = (await generateKey()).key;

interface Case {
  /** Who did both reviews. */
  by?: string;
  /** Somebody else for the security review. */
  second?: string;
  /** Who had the last look. */
  last?: string;
  /** How many days before the decision they finished. */
  finished?: number;
  /** Who wrote an earlier version of this change. */
  writers?: string[];
  /** What the reviewers signed about the words of the project. */
  told?: string[];
  /** Whom the board named in the job. */
  people?: string[];
  rules?: string;
  approvers?: string[];
  /** Who put the label on, how many days before, and who opened the issue. */
  labelled?: { by: string; days: number; app?: object; name?: string } | null;
  opened?: { by: string; days: number };
  change?: (github: Pages) => void;
  /** Who has no proof at GitHub any more, in a change that is merged. */
  left?: string;
  /** For a task about a pull request: what GitHub shows about it. */
  pull?: ConfirmOptions['pull'] | 'not shown';
}
async function confirm({
  by = 'maintainer',
  second = by,
  last,
  finished = 0,
  writers = [],
  told,
  people = ['org', 'maintainer'],
  rules = '',
  approvers = [],
  labelled = { by: 'maintainer', days: 8 },
  opened = { by: 'reporter', days: 30 },
  change = () => {},
  left,
  pull,
}: Case = {}): Promise<Confirmation> {
  const about = pull && {
    type: 'pull_request' as const,
    pull_request: { head_commit: HEAD, author: 'dana' },
  };
  const task = await taskFor({ own_checks: { from: DECIDED - DAY, people }, ...about }, rules);
  task.policy.tasks.approvers = approvers;
  task.policy_digest = await digestOf(task.policy);
  const [author, reviewer, other] = [await signer('dana'), await signer(by), await signer(second)];
  const signed = {
    ...(finished === 0
      ? {}
      : { finished_at: DECIDED - finished * DAY, started_at: DECIDED - finished * DAY - 1 }),
    ...(told ? { told } : {}),
  };
  const evidence = await certified(
    board,
    await bundleOf({
      task,
      seats: [
        { by: author, role: 'implementer' },
        { by: reviewer, role: 'correctness', signed },
        { by: other, role: 'security', signed },
        ...(last === undefined ? [] : [{ by: await signer(last), role: 'final' as const }]),
      ],
      ...(writers.length > 0 ? { over: { earlier: earlierBy(writers) } } : {}),
    }),
  );
  const at = (days: number): string => new Date(DECIDED - days * DAY).toISOString();
  const github = pages();
  github.set(ISSUE, { created_at: at(opened.days), user: { login: opened.by, type: 'User' } });
  github.set(
    `${ISSUE}/events?per_page=100&page=1`,
    labelled
      ? [
          {
            ...{ event: 'labeled', created_at: at(labelled.days), label: { name: labelled.name ?? label } },
            ...{
              actor: { login: labelled.by, type: 'User' },
              performed_via_github_app: labelled.app ?? null,
            },
          },
        ]
      : [],
  );
  change(github);
  if (left !== undefined) github.delete(gistPath(await signer(left)));
  const ask = async (path: string): Promise<unknown> => github.get(path) ?? null;
  const shown = pull === 'not shown' ? undefined : pull;
  const gone_counts = left !== undefined;
  return confirmSigners(evidence, { board: BOARD, gone_counts, until: DECIDED, ask, pull: shown });
}
const earlierBy = (writers: string[]): Evidence['earlier'] => ({
  versions: writers.length,
  writers: writers.map((owner) => ({ owner, part: true })),
  never_right: [],
  said: [{ by: 'maintainer', words: 'The old word stays.', tests: [] }],
});
const label = (await taskFor()).policy.tasks.eligible_labels[0]!;
const LATE = 'by the times at GitHub, volunteers did not have the days that the policy gives them';
const unknown = (who: string): string => `GitHub does not show that ${who} may do checks for this project`;

test('one account of the project can do both reviews, and the lines never call them independent', async () => {
  const { result, problems, signers, own } = await confirm();
  assert.deepEqual([result, problems], ['confirmed', []]);
  assert.deepEqual(own, { accounts: [(await signer('maintainer')).proof.account], all: true });
  assert.match(
    signers!,
    / 2 of 2 checks were made by the project itself, for `maintainer`, so they are no independent reviews\. That no volunteer took them is only known from us\.$/,
  );
});

test('the owner and the trusted reviewers of the policy need no label of their own', async () => {
  assert.equal((await confirm({ by: 'org' })).result, 'confirmed');
  const rules = 'quality: {trusted_reviewers: [Helper]}\n';
  assert.equal((await confirm({ by: 'helper', rules })).result, 'confirmed');
});

test('a board cannot name a friend of the author, whatever it writes into the job', async () => {
  const friend = await confirm({ by: 'friend', people: ['org', 'friend'] });
  assert.deepEqual([friend.result, friend.problems], ['unconfirmed', [unknown('friend')]]);
  assert.equal(friend.signers, null);
});

test('a label counts by the same rules as on the board', async () => {
  const wrong: [string, Case][] = [
    [
      'from a template, by whoever opened the issue',
      { labelled: { by: 'maintainer', days: 30 }, opened: { by: 'maintainer', days: 30 } },
    ],
    ['somebody whom the policy does not name', { approvers: ['boss'] }],
    ['put on by an app', { labelled: { by: 'maintainer', days: 8, app: { id: 1 } } }],
    ['another label', { labelled: { by: 'maintainer', days: 8, name: 'bug' } }],
    ['no label', { labelled: null }],
  ];
  for (const [name, over] of wrong) {
    const { result, problems } = await confirm(over);
    assert.equal(result, 'unconfirmed', name);
    assert.ok(problems.includes(unknown('maintainer')), name);
  }
  assert.equal((await confirm({ approvers: ['Maintainer'] })).result, 'confirmed');
  const own_issue = { labelled: { by: 'maintainer', days: 8 }, opened: { by: 'maintainer', days: 9 } };
  assert.equal(
    (await confirm(own_issue)).result,
    'confirmed',
    'a label that was put on later is no template',
  );
});

test('an event without a word about an app was made by a person, a label too', async () => {
  const events = `${ISSUE}/events?per_page=100&page=1`;
  const at = new Date(DECIDED - 9 * DAY).toISOString();
  const with_others = await confirm({
    change: (github) =>
      github.set(events, [
        { event: 'mentioned', created_at: at, actor: null },
        ...(github.get(events) as unknown[]),
      ]),
  });
  assert.equal(with_others.result, 'confirmed');
  const silent = await confirm({
    change: (github) => {
      const [{ performed_via_github_app: _, ...event }] = github.get(events) as [Record<string, unknown>];
      github.set(events, [event]);
    },
  });
  assert.equal(silent.result, 'confirmed');
  // The board leaves whoever put that label on out of the job, so that their check looks independent.
  const hidden = await confirm({
    people: [],
    change: (github) => {
      const [{ performed_via_github_app: _, ...event }] = github.get(events) as [Record<string, unknown>];
      github.set(events, [event]);
    },
  });
  const marked = await confirm({ people: [] });
  assert.deepEqual([hidden.result, hidden.problems], [marked.result, marked.problems]);
  assert.notEqual(hidden.result, 'confirmed');
});

test('only whom the policy names does the security review, and they count as people of the project', async () => {
  const rules = 'quality: {security_reviewers: [Sam, dana]}\n';
  const named = await confirm({ rules, by: 'ann', second: 'sam' });
  assert.deepEqual([named.result, named.own], ['confirmed', { accounts: [], all: false }]);
  assert.equal(named.chosen, true);
  assert.match(named.signers!, / The security review was made for `sam`, whom the project named for it\./);
  assert.equal(notVolunteers(named), 'people whom the project named');
  for (const second of ['bob', 'org', 'maintainer'])
    assert.equal((await confirm({ rules, by: 'ann', second })).result, 'misfit', second);
  // Dana wrote the change, so her own review is one by the project, which had to wait for the days.
  const herself: Case = { rules, people: ['org', 'dana'], by: 'ann', second: 'dana' };
  const own = await confirm(herself);
  assert.deepEqual([own.result, own.problems], ['confirmed', []]);
  assert.match(own.signers!, / 1 of 2 checks were made by the project itself, for `dana`, /);
  const early = await confirm({ ...herself, labelled: { by: 'maintainer', days: 6 } });
  assert.deepEqual([early.result, early.problems], ['unconfirmed', [LATE]]);
  // No volunteer was there, so nothing may sound like one.
  const both = await confirm({ rules, by: 'sam' });
  const { accounts } = both.own;
  assert.deepEqual([both.result, both.own.all, accounts.length], ['confirmed', true, 1]);
  assert.equal(notVolunteers(both), 'the project itself with people whom it named');
});

test('it says whether somebody who is not of the project reviewed the change', async () => {
  const rules = 'quality: {security_reviewers: [Sam]}\n';
  const cases: [Case, boolean][] = [
    [{ by: 'ann', second: 'bob' }, true],
    [{}, false],
    [{ second: 'bob', finished: 2, labelled: { by: 'maintainer', days: 3 } }, true],
    // Whom the project named is no stranger, whatever they looked at.
    [{ rules, by: 'ann', second: 'sam' }, true],
    [{ rules, by: 'sam' }, false],
  ];
  for (const [over, outside] of cases) {
    const found = await confirm(over);
    assert.deepEqual([found.result, found.outside ?? false], ['confirmed', outside], JSON.stringify(over));
  }
});

test('a board cannot shorten the days', async () => {
  const early = await confirm({ labelled: { by: 'maintainer', days: 6 } });
  assert.deepEqual([early.result, early.problems], ['unconfirmed', [LATE]]);
  const longer = await confirm({ rules: 'quality: {own_checks_after_days: 10}\n' });
  assert.deepEqual([longer.result, longer.problems], ['unconfirmed', [LATE]]);
  const at_once = {
    rules: 'quality: {own_checks_after_days: 0}\n',
    labelled: { by: 'maintainer', days: 0 },
  };
  assert.equal((await confirm(at_once)).result, 'confirmed');
});

test('somebody of the project who checked before the days were over counts like a volunteer, and is named', async () => {
  // Nobody has to show that the days are over.
  const early: Case = { second: 'bob', finished: 2, labelled: { by: 'maintainer', days: 3 } };
  const { result, problems, signers, own } = await confirm(early);
  assert.deepEqual([result, problems], ['confirmed', []]);
  assert.deepEqual(own, { accounts: [(await signer('maintainer')).proof.account], all: false });
  assert.match(signers!, / 1 of 2 checks were made by the project itself, for `maintainer`, /);
  assert.doesNotMatch(signers!, /no volunteer took them/);
  const friend = await confirm({ ...early, labelled: { by: 'org', days: 3 } });
  assert.deepEqual([friend.result, friend.problems], ['unconfirmed', [unknown('maintainer')]]);
  const alone = await confirm({ finished: 2 });
  assert.equal(alone.result, 'misfit', 'one account does not fill two places before the days are over');
});

test('a review before that time takes more than a name on the list, and the sentence says who did it', async () => {
  const early: Case = {
    ...{ by: 'bob', second: 'maintainer', last: 'maintainer', finished: 2 },
    rules: 'quality: {trusted_reviewers: [maintainer, helper]}\n',
    labelled: { by: 'maintainer', days: 3 },
  };
  const { result, problems, twice } = await confirm(early);
  assert.deepEqual([result, problems], ['confirmed', []]);
  assert.equal(
    twice,
    ' The account `maintainer` of this project did the security review and the final check, so only one independent account reviewed this change.',
  );
  // The board says that this person put the label on, and GitHub shows somebody else.
  const listed = await confirm({ ...early, labelled: { by: 'org', days: 3 } });
  assert.deepEqual([listed.result, listed.problems], ['unconfirmed', [unknown('maintainer')]]);
  const others = await confirm({ ...early, second: 'cleo' });
  assert.deepEqual([others.result, others.twice], ['confirmed', undefined]);
});

test('whoever wrote an earlier version does not count as its reviewer at GitHub either', async () => {
  const volunteers = { by: 'ann', second: 'bob' };
  assert.equal((await confirm({ ...volunteers, writers: ['cleo'] })).result, 'confirmed');
  assert.equal((await confirm({ ...volunteers, writers: ['cleo', 'Bob'] })).result, 'misfit');
});

test('a board cannot show other words afterwards than the ones that reviewers were told', async () => {
  const told = (words: string) => toldIn({ explained: [words] });
  const volunteers = { by: 'ann', second: 'bob', writers: ['cleo'] };
  const right = await confirm({ ...volunteers, told: await told('The old word stays.') });
  assert.equal(right.result, 'confirmed');
  assert.doesNotMatch(right.signers!, /made without/);
  // They can have begun before the project said it. That is no reason to refuse the change.
  const before = await confirm(volunteers);
  assert.equal(before.result, 'confirmed');
  assert.match(before.signers!, / 2 of 2 reviews were made without the last thing that this project said, /);
  const { result, problems } = await confirm({ ...volunteers, told: await told('The token stays.') });
  assert.equal(result, 'misfit');
  assert.match(problems.join(), /was shown words in the name of the project that this file does not have/);
});

test('what GitHub does not show is not confirmed', async () => {
  for (const page of [ISSUE, `${ISSUE}/events?per_page=100&page=1`]) {
    const { result, problems } = await confirm({ change: (github) => void github.delete(page) });
    assert.deepEqual([result, problems], ['unconfirmed', ['GitHub does not show who asked for this work']]);
  }
});

test('only a pull request that the policy itself asks about needs no label', async () => {
  const standing = (mode: string) => `checks: {pull_requests: ${mode}}\n`;
  const ask = (mode: string, pull: Case['pull']) =>
    confirm({ by: 'org', rules: standing(mode), labelled: null, pull });
  const outside = { draft: false, author_kind: 'outside' } as const;
  const member = { draft: false, author_kind: 'member' } as const;
  for (const [mode, pull] of [
    ['outside', outside],
    ['all', outside],
    ['all', member],
  ] as const)
    assert.equal((await ask(mode, pull)).result, 'confirmed', `${mode} ${pull.author_kind}`);
  for (const [name, mode, pull] of [
    ['labelled only', 'labelled', outside],
    ['a member', 'outside', member],
    ['a bot', 'all', { draft: false, author_kind: 'bot' }],
    ['a draft', 'all', { draft: true, author_kind: 'outside' }],
    ['draft not shown', 'all', { author_kind: 'outside' }],
    ['author not shown', 'all', { draft: false }],
    ['nothing shown', 'all', 'not shown'],
  ] as const) {
    const { result, problems } = await ask(mode, pull);
    assert.deepEqual([result, problems], ['unconfirmed', [LATE]], name);
  }
});

test('somebody of the project whose proof is gone is still of the project, by the name that they signed with', async () => {
  // The board leaves them out of the job, so only the label at GitHub shows who they are.
  const hidden = await confirm({ second: 'bob', people: [], left: 'maintainer' });
  assert.deepEqual(
    [hidden.result, hidden.problems],
    ['unconfirmed', ['maintainer belongs to this project, so their check is not an independent review']],
  );
  const listed = await confirm({ second: 'bob', left: 'maintainer' });
  assert.deepEqual([listed.result, listed.problems], ['confirmed', []]);
  assert.match(listed.signers!, / 1 of 2 checks were made by the project itself, /);
});
