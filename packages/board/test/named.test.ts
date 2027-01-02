import assert from 'node:assert/strict';
import { test } from 'node:test';
import { POLICY_PATH, type Role } from '@invitedhands/protocol';
import type { RepoRow, TaskRow } from '../src/rows.ts';
import { Db } from '../src/store/db.ts';
import { familiar, isTheirs } from '../src/store/known.ts';
import { isNamed, isNamedSomewhere, namesThatDoNotCount } from '../src/store/named.ts';
import { isOfProject } from '../src/store/own-checks.ts';
import { DAY, type Person, policyText, REPO, START, World } from './world.ts';

/**
 * A name in a policy means the account that had it when we first read it there. Whoever takes the name over later is
 * somebody else. GitHub is made up.
 */

const PICK = { repositories: [REPO] };
const dbOf = (w: World): Db => new Db(w.driver, () => w.now, { work: true, releases: true });
const only = (logins: string): string => policyText(`volunteers: {only: [${logins}]}\n`);
const gets = async (w: World, by: Person, roles: Role[] = ['implementer']): Promise<boolean> =>
  (await w.claim(by, roles, PICK)).work !== null;
/** What the maintainer reads. Their project has a week to be looked at again. */
const names = async (w: World, maintainer: Person): Promise<unknown> => {
  w.now += 8 * DAY;
  await w.register(maintainer);
  const { status, body } = await w.send<{ names: unknown }>(
    ...([maintainer.key, 'GET', '/v1/repos/acme/widgets/private'] as const),
  );
  assert.equal(status, 200, JSON.stringify(body));
  return body.names;
};

test('whoever takes over a name that a maintainer wrote down gets nothing, and the maintainer reads it', async () => {
  const w = await World.create({ policy: only('Ann, bob') });
  w.github.numbers.set('ann', 5);
  const ann = await w.person('ann');
  const maintainer = await w.person('maintainer');
  await w.register(maintainer);
  assert.deepEqual(await names(w, maintainer), []);
  // Ann has a new name at GitHub, and somebody else took the old one.
  w.github.numbers.set('ann', 6);
  const thief = await w.person('ann');
  assert.notEqual(thief.key.deviceId, ann.key.deviceId);
  assert.equal(await gets(w, thief), false);
  assert.deepEqual(await names(w, maintainer), [{ login: 'ann', account: 'another' }]);
  assert.equal(await gets(w, thief), false, 'also after we looked again');
  assert.equal(await gets(w, await w.person('bob')), true, 'control');
});

test('a name that nobody had yet belongs to nobody, until the maintainer writes it down again', async () => {
  const w = await World.create({ policy: only('ann, typo') });
  w.github.nobody.add('typo');
  const maintainer = await w.person('maintainer');
  await w.register(maintainer);
  assert.deepEqual(await names(w, maintainer), [{ login: 'typo', account: 'none' }]);
  w.github.nobody.delete('typo');
  const quick = await w.person('typo');
  assert.equal(await gets(w, quick), false);
  assert.deepEqual(await names(w, maintainer), [{ login: 'typo', account: 'another' }]);
  for (const text of [only('ann'), only('ann, typo')]) {
    w.github.repo(REPO).files[POLICY_PATH] = text;
    assert.deepEqual(await names(w, maintainer), []);
  }
  assert.equal(await gets(w, quick), true);
});

test('the same holds for the final check', async () => {
  const w = await World.create({ policy: policyText('quality: {trusted_reviewers: [rita]}\n') });
  w.github.numbers.set('rita', 7);
  const maintainer = await w.person('maintainer');
  await w.register(maintainer);
  const { task } = await w.candidate(1);
  for (const role of ['correctness', 'security', 'test_run'] as const) {
    const by = await w.person(`by-${role.replace('_', '-')}`);
    const work = await w.mustClaim(by, [role], PICK);
    assert.equal((await w.submitReview(by, work)).status, 200);
  }
  w.github.numbers.set('rita', 8);
  assert.equal(await gets(w, await w.person('rita'), ['final']), false);
  w.github.numbers.set('rita', 7);
  assert.equal(await gets(w, await w.person('rita'), ['final']), true, w.state(task));
});

test('GitHub is asked about new names at once, and about all of them once a week', async () => {
  const w = await World.create({ policy: only('ann, bob') });
  const asked: string[][] = [];
  const { readAccounts } = w.github;
  w.github.readAccounts = (logins) => {
    asked.push(logins);
    return readAccounts.call(w.github, logins);
  };
  const maintainer = await w.person('maintainer');
  asked.length = 0;
  for (let day = 0; day < 6; day++) {
    await w.register(maintainer);
    w.now += DAY;
  }
  assert.deepEqual(asked, [['ann', 'bob']]);
  w.github.repo(REPO).files[POLICY_PATH] = only('ann, cat');
  await w.register(maintainer);
  assert.deepEqual(asked.slice(1), [['cat']]);
  w.now += 2 * DAY;
  await w.register(maintainer);
  assert.deepEqual(asked.slice(2), [['ann']]);
  const open = await World.create();
  await open.register(await open.person('maintainer'));
  assert.deepEqual(open.driver.exec('SELECT * FROM named_lists'), []);
});

test('a name in a policy also means one account when pull requests are offered', async () => {
  const w = await World.create({ policy: only('ann') });
  w.github.numbers.set('ann', 5);
  const maintainer = await w.person('maintainer');
  await w.register(maintainer);
  const named = (owner: string) => isNamedSomewhere(dbOf(w), ['acme/widgets'], { login: 'ann', owner });
  assert.deepEqual([named('github:5'), named('github:6')], [true, false]);
});

test('whoever takes over the name of the owner of a project is not one of it', async () => {
  const w = await World.create({ policy: policyText() });
  w.github.numbers.set('acme', 5);
  await w.register(await w.person('maintainer'));
  const theirs = (owner: string) =>
    isTheirs(
      dbOf(w),
      { key: 'acme/widgets', asked_by: null, asked_by_account: null },
      { login: 'acme', owner },
    );
  assert.deepEqual([theirs('github:5'), theirs('github:6')], [true, false]);
});

test('a long list of names costs few rows to write, also without an account', async () => {
  const logins = (prefix: string, count: number): string[] =>
    Array.from({ length: count }, (_, n) => `${prefix}${n}`);
  const [only, trusted, security] = [logins('only', 200), logins('trusted', 50), logins('security', 50)];
  const w = await World.create({
    policy: policyText(
      `volunteers: {only: [${only}]}\nquality: {trusted_reviewers: [${trusted}], security_reviewers: [${security}]}\n`,
    ),
  });
  w.github.numbers.set('only0', 5);
  w.github.nobody.add('only1');
  const register = async (): Promise<number> => {
    const before = w.written();
    const { status, body } = await w.send(null, 'POST', '/v1/repositories', REPO);
    assert.equal(status, 200, JSON.stringify(body));
    return w.written() - before;
  };
  assert.ok((await register()) < 10);
  w.now += 8 * DAY;
  assert.ok((await register()) < 10);
  const db = dbOf(w);
  const named = (owner: string) => isNamed(db, 'acme/widgets', ['only0'], { login: 'Only0', owner });
  assert.deepEqual([named('github:5'), named('github:6')], [true, false]);
  assert.deepEqual(namesThatDoNotCount(db, 'acme/widgets'), [{ login: 'only1', account: 'none' }]);
});

test('whoever takes over the name of the person who put the label on is not one of the project', async () => {
  const w = await World.create({ policy: policyText() });
  w.github.numbers.set('lena', 5);
  w.addIssue(1, { label_events: [{ label: 'ai-contribution-welcome', actor: 'Lena', at: START - DAY }] });
  await w.register(await w.person('maintainer'));
  await w.candidate(1);
  const [row] = w.driver.exec('SELECT * FROM repositories') as unknown as RepoRow[];
  const [task] = w.driver.exec('SELECT * FROM tasks') as unknown as TaskRow[];
  assert.deepEqual([row!.asked_by, row!.asked_by_account], ['lena', 5]);
  assert.deepEqual([task!.asked_by, task!.asked_by_account], ['lena', 5]);
  const db = dbOf(w);
  const is = (owner: string) => {
    const person = { login: 'Lena', owner };
    return [isTheirs(db, row!, person), familiar(db, task!, person, false), isOfProject(db, task!, person)];
  };
  assert.deepEqual(is('github:5'), [true, 'own', true]);
  assert.deepEqual(is('github:6'), [false, 'new', false]);
  // Rows from before the number was read have only the login.
  const older = { asked_by_account: null };
  const person = { login: 'Lena', owner: 'github:6' };
  assert.equal(isTheirs(db, { ...row!, ...older }, person), true);
  assert.equal(isOfProject(db, { ...task!, ...older }, person), true);
});

test('a row from before the number was read gets it with the next read of the same login', async () => {
  const w = await World.create({
    policy: policyText().replace('tasks: {', 'tasks: {max_active: 9, ').replace('per_week: 1', 'per_week: 9'),
  });
  w.github.numbers.set('lena', 5);
  const labelled = (number: number, over: object = {}) =>
    w.addIssue(number, {
      label_events: [{ label: 'ai-contribution-welcome', actor: 'Lena', at: START - DAY, ...over }],
    });
  labelled(1);
  await w.register(await w.person('maintainer'));
  await w.candidate(1);
  w.driver.exec('UPDATE repositories SET asked_by_account = NULL');
  w.driver.exec('UPDATE tasks SET asked_by_account = NULL');
  const rows = () => w.driver.exec('SELECT asked_by, asked_by_account, place FROM repositories')[0]!;
  const tasks = () => w.driver.exec('SELECT asked_by_account FROM tasks').map((row) => row.asked_by_account);
  const begin = async (issue: number, login: string): Promise<void> => {
    await w.mustClaim(await w.person(login), ['implementer'], { repositories: [REPO], issue });
  };
  const { place } = rows();

  // GitHub names no account, so nothing changes and the work is handed out as before.
  labelled(2, { actor_id: undefined });
  await begin(2, 'bob');
  assert.deepEqual({ ...rows() }, { asked_by: 'lena', asked_by_account: null, place });
  assert.deepEqual(tasks(), [null, null]);

  labelled(3);
  await begin(3, 'cleo');
  assert.deepEqual({ ...rows() }, { asked_by: 'lena', asked_by_account: 5, place });
  assert.deepEqual(tasks(), [5, 5, 5]);

  // A number that is known stays.
  w.github.numbers.set('lena', 6);
  labelled(4);
  await begin(4, 'dora');
  assert.equal(rows().asked_by_account, 5);

  const [row] = w.driver.exec('SELECT * FROM repositories') as unknown as RepoRow[];
  const [task] = w.driver.exec('SELECT * FROM tasks WHERE issue = 1') as unknown as TaskRow[];
  const db = dbOf(w);
  const is = (owner: string) => {
    const person = { login: 'Lena', owner };
    return [isTheirs(db, row!, person), isOfProject(db, task!, person)];
  };
  assert.deepEqual(is('github:5'), [true, true]);
  assert.deepEqual(is('github:6'), [false, false]);
});
