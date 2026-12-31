import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proofText } from '@invitedhands/github';
import {
  type DeviceKey,
  DeviceSchema,
  type Evidence,
  EvidenceSchema,
  generateKey,
  InfoSchema,
  openAttestation,
} from '@invitedhands/protocol';
import { createHandler } from '../src/http.ts';
import { LIMITS } from '../src/index.ts';
import { HEAD, type Person, REPO, World } from './world.ts';

const refusedText = async (w: World, body: Record<string, unknown>, key: Parameters<World['send']>[0]) => {
  const answer = await w.send<{ error: { message: string } }>(key, 'POST', '/v1/devices', body);
  assert.equal(answer.status, 403, JSON.stringify(answer.body));
  return answer.body.error.message;
};

const NO_PROOF = 'connection_refused';

test('connecting needs a gist that proves the account, and nobody has to be invited', async () => {
  const w = await World.create();
  const { key } = await generateKey();
  const { deviceId } = key;
  const { origin } = w.config;
  const proof = proofText(deviceId, origin);
  const good = await w.enrolment('alice', key);
  const withGist = (owner: string, text: string, login = 'alice') => ({
    ...good,
    login,
    proof: { kind: 'gist', gist_id: w.gist(owner, text) },
  });
  const attempts = {
    gist_of_another_account: withGist('mallory', proof),
    gist_of_another_computer: withGist('alice', proofText((await generateKey()).key.deviceId, origin)),
    gist_for_another_board: withGist('alice', proofText(deviceId, `${origin}.evil.example`)),
    // Somebody can be talked into writing both down. Only these three lines and nothing else say what they mean.
    gist_that_only_mentions_both: withGist('alice', `${deviceId} at ${origin}`),
    gist_with_more_in_it: withGist('alice', `${proof}\nBut this is not my computer.`),
    gist_as_a_quotation: withGist('alice', proof.replace(/^/gm, '> ')),
    missing_gist: { ...good, proof: { kind: 'gist', gist_id: 'f'.repeat(32) } },
    simulated_proof: { ...good, proof: { kind: 'simulated' } },
    // Whoever cannot prove to be bob does not find out what stands against him.
    blocked_account_of_somebody_else: withGist('mallory', proof, 'bob'),
    new_account_of_somebody_else: withGist('mallory', proof, 'zoe'),
  };
  await w.admin({ action: 'revoke_owner', login: 'bob' });
  w.github.opened.set('zoe', '2026-12-01T00:00:00Z');
  const texts = new Set<string>();
  for (const [name, body] of Object.entries(attempts)) {
    texts.add(await refusedText(w, body, key));
    assert.equal(w.count('devices'), 0, name);
  }
  assert.equal(texts.size, 1, 'every refusal reads the same');

  // Whoever proves the account is told the reason.
  assert.match(await refusedText(w, withGist('bob', proof, 'bob'), key), /have shut this account out/);
  const ok = await w.send(key, 'POST', '/v1/devices', withGist('Alice', proof));
  assert.equal(ok.status, 200);
  assert.equal(DeviceSchema.parse(ok.body).owner, 'alice');
  assert.equal(ok.body.standing, 'verified');
  // A client that lost the answer gets it again for the same key.
  const again = await w.send(key, 'POST', '/v1/devices', good);
  assert.deepEqual(again.body, ok.body);
});

test('strangers who try names use up neither our requests to GitHub nor the chance of everybody else', async () => {
  const w = await World.create();
  const { key } = await generateKey();
  // Mallory's account is too new. So a right proof leads to nothing.
  w.github.opened.set('mallory', '2026-12-01T00:00:00Z');
  let asked = 0;
  const { readGist } = w.github;
  w.github.readGist = (id) => {
    asked += 1;
    return readGist.call(w.github, id);
  };
  const handle = createHandler(w.service, {
    now: () => w.now,
    clientAddress: (request) => request.headers.get('x-test-address'),
  });
  const attempt = async (address: string, login = 'mallory', right = false) => {
    const good = await w.enrolment(login, key);
    const wrong = { ...good, proof: { kind: 'gist', gist_id: 'f'.repeat(32) } };
    const headers = { 'x-test-address': address };
    const answer = await handle(await w.sign(key, 'POST', '/v1/devices', right ? good : wrong, headers));
    const { error } = (await answer.json()) as { error?: { says: string } };
    return error?.says ?? answer.status;
  };
  // Forty people in one room connect in the same minutes.
  const room = await w.people(...Array.from({ length: 40 }, (_, n) => `room${n}`));
  assert.equal(room.length, 40);
  asked = 0;
  // Also a right proof counts when it leads to nothing, or somebody could show the same one for ever.
  for (let n = 0; n < 20; n++) {
    const right = n % 4 === 3;
    assert.equal(await attempt('192.0.2.1', 'mallory', right), right ? 'account_too_young' : NO_PROOF);
  }
  assert.equal(await attempt('192.0.2.1'), 'wait_ten_minutes');
  assert.equal(asked, 20);
  const { together, firstTries, perAddress } = LIMITS.proofs;
  for (let n = 0; n < together - 20; n++)
    assert.equal(await attempt(`198.51.100.${Math.floor(n / perAddress)}`), NO_PROOF);
  // All looks are used up now. Whoever has done nothing wrong gets in, and nobody can try twice.
  assert.equal(await attempt('203.0.113.9', 'alice', true), 200);
  assert.equal(await attempt('203.0.113.10'), NO_PROOF);
  assert.equal(await attempt('203.0.113.10'), 'wait_ten_minutes');
  for (let n = 0; n < firstTries; n++) await attempt(`192.0.2.${n + 2}`);
  assert.equal(await attempt('203.0.113.11', 'bob', true), 'wait_ten_minutes');
  assert.equal(asked, together + firstTries + 1, 'all strangers together get no more than this');
});

test('a person is a GitHub account, whatever its login is at the moment', async () => {
  const w = await World.create();
  const enroll = async (login: string, account: number, key?: DeviceKey) => {
    const own = key ?? (await generateKey()).key;
    w.github.numbers.set(login, account);
    const body = await w.enrolment(login, own);
    return { login, key: own, answer: await w.send(own, 'POST', '/v1/devices', body) };
  };
  const alice = await enroll('alice', 1);
  await w.register(alice);
  const work = await w.mustClaim(alice, ['implementer']);
  assert.equal((await w.submitCandidate(alice, work)).body.state, 'independent_review');

  // The same person under a new name, on another device: still no review of their own change.
  const renamed = await enroll('alice-renamed', 1);
  assert.equal(renamed.answer.status, 200);
  assert.equal((await w.claim(renamed, ['correctness', 'security'])).work, null);
  const own = await w.send<{ device: { owner: string } }>(alice.key, 'GET', '/v1/devices/me');
  assert.equal(own.body.device.owner, 'alice-renamed', 'all devices of a person follow the new name');

  // A stranger who registers the old name is somebody else: nothing is held against them.
  const stranger = await enroll('alice', 2);
  assert.equal(stranger.answer.status, 200);
  assert.ok((await w.claim(stranger, ['correctness'])).work);

  // A block follows the account through renaming and deletion, and does not hit the next holder of the name.
  await w.admin({ action: 'revoke_owner', login: 'alice-renamed' });
  assert.equal((await w.send(alice.key, 'DELETE', '/v1/devices/me')).status, 200);
  assert.equal((await enroll('alice-again', 1)).answer.status, 403);
  assert.equal((await enroll('alice-renamed', 3)).answer.status, 200);
});

test('a device follows its account to a new login, but not to another account', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  const move = async (login: string, owner_id: number | undefined) => {
    const text = proofText(alice.key.deviceId, w.config.origin);
    const gist_id = w.gist(login, text);
    w.github.gists.set(gist_id, { owner: login, text, ...(owner_id ? { owner_id } : {}) });
    // Whoever asks GitHub about the new name gets the number of the same account.
    if (owner_id) w.github.numbers.set(login, owner_id);
    const body = {
      ...(await w.enrolment(login, alice.key)),
      proof: { kind: 'gist', gist_id },
    };
    return { gist_id, ...(await w.send(alice.key, 'POST', '/v1/devices', body)) };
  };
  const { owner_id } = (await w.github.readGist([...w.github.gists.keys()][0]!))!;
  assert.equal((await move('mallory', undefined)).status, 403);
  const moved = await move('alice-renamed', owner_id);
  assert.equal(moved.status, 200);
  assert.equal(moved.body.owner, 'alice-renamed');
  assert.equal(w.count('devices'), 1);
  const [row] = w.driver.exec('SELECT gist FROM devices');
  assert.equal(row!.gist, moved.gist_id, 'the new proof replaces the old one');
});

test('when a login turns out to belong to another account, the devices that claimed it are revoked', async () => {
  for (const released of [false, true]) {
    const w = await World.create();
    const { task, author, digest } = await w.qualified();
    if (released) assert.equal((await w.release(author, task)).status, 200);
    const { key } = await generateKey();
    w.github.numbers.set(author.login, 999);
    const body = await w.enrolment(author.login, key);
    assert.equal((await w.send(key, 'POST', '/v1/devices', body)).status, 200);
    assert.equal(w.state(task), 'cancelled');
    assert.equal((await w.send(author.key, 'POST', '/v1/claims', { roles: ['security'] })).status, 403);
    const gone = await w.send<{ error: { message: string } }>(null, 'GET', `/v1/evidence/${digest}`);
    // A code that nobody has seen does not exist. One that is out there says why it no longer counts.
    assert.equal(gone.status, released ? 410 : 404);
    if (released) assert.match(gone.body.error.message, /belongs to another account/);
  }
});

test("an account connects without anybody's yes when it is a year old, and the refusal says from which day on", async () => {
  const w = await World.create();
  const connect = async (login: string) => {
    const { key } = await generateKey();
    const answer = await w.send<{ error?: unknown; known?: boolean }>(
      ...([key, 'POST', '/v1/devices', await w.enrolment(login, key)] as const),
    );
    return answer.body.error ?? answer.body.known;
  };
  // Opened in the afternoon, so the day after is the first one that is right at any hour.
  w.github.opened.set('young', '2026-05-02T15:00:00Z');
  w.github.past.set('young', []);
  const refused = (await connect('young')) as { code: string; says: string; with: unknown };
  assert.deepEqual([refused.says, refused.with], ['account_too_young', { day: '2027-05-03' }]);
  assert.equal(w.count('devices'), 0);
  w.now = Date.parse('2027-05-03T00:00:00Z');
  assert.equal(await connect('young'), false, 'and is new here');
  assert.equal(await connect('alice'), true);
});

test('somebody is known when others merged their work long ago, in established projects of two owners', async () => {
  const w = await World.create();
  const [hammer, atlas] = [
    { owner: 'old-tools', name: 'hammer' },
    { owner: 'old-books', name: 'atlas' },
  ];
  const made_up = { owner: 'their-second-account', name: 'project' };
  w.github.addRepo({ ...made_up, head: HEAD, files: {} });
  const cases = { none: [], one: [hammer], one_and_a_made_up: [hammer, made_up], two: [hammer, atlas] };
  const found: Record<string, unknown> = {};
  for (const [login, past] of Object.entries(cases)) {
    const name = login.replaceAll('_', '-');
    w.github.past.set(name, past);
    const { key } = await generateKey();
    found[login] = (await w.send(key, 'POST', '/v1/devices', await w.enrolment(name, key))).body.known;
  }
  assert.deepEqual(found, { none: false, one: false, one_and_a_made_up: false, two: true });
});

test('one account cannot connect and leave again and again', async () => {
  const w = await World.create();
  const says: unknown[] = [];
  for (let n = 0; n <= LIMITS.proofs.perAccount; n++) {
    const { key } = await generateKey();
    const answer = await w.send(key, 'POST', '/v1/devices', await w.enrolment('alice', key));
    says.push((answer.body.error as { says: string } | undefined)?.says ?? answer.status);
    if (answer.status === 200) await w.send(key, 'DELETE', '/v1/devices/me');
  }
  assert.deepEqual(says, [...Array(LIMITS.proofs.perAccount).fill(200), 'wait_ten_minutes']);
  assert.equal((await w.person('bob')).login, 'bob');
});

test('an enrolment must be signed by the key it enrols', async () => {
  const w = await World.create();
  const { key } = await generateKey();
  const thief = (await generateKey()).key;
  const answer = await w.send(thief, 'POST', '/v1/devices', await w.enrolment('alice', key));
  assert.equal(answer.status, 401);
  assert.equal((await w.send(null, 'POST', '/v1/devices', await w.enrolment('alice', key))).status, 401);
});

test('one account has at most three devices', async () => {
  const w = await World.create();
  await w.people('alice', 'Alice', 'ALICE');
  const { key } = await generateKey();
  const fourth = await w.send(key, 'POST', '/v1/devices', await w.enrolment('alice', key));
  assert.equal(fourth.status, 409);
  const [first] = w.driver.exec('SELECT device_id FROM devices LIMIT 1');
  await w.admin({ action: 'revoke_device', device_id: first!.device_id });
  assert.equal((await w.send(key, 'POST', '/v1/devices', await w.enrolment('alice', key))).status, 200);
});

test('a block holds for the account under a new name, also for somebody who never connected', async () => {
  const w = await World.create();
  w.github.numbers.set('mallory', 7);
  await w.person('mallory');
  // Somebody else has the old name now.
  w.github.numbers.set('mallory', 8);
  await w.admin({ action: 'revoke_owner', login: 'mallory' });
  assert.equal(w.driver.exec('SELECT * FROM blocked_owners').length, 2);
  w.github.numbers.delete('mallory');
  for (const [login, number] of [['mallory-two', 7] as const, ['other', 8] as const]) {
    w.github.numbers.set(login, number);
    const { key } = await generateKey();
    const { status } = await w.send(key, 'POST', '/v1/devices', await w.enrolment(login, key));
    assert.equal(status, 403, login);
  }
  assert.deepEqual(await w.admin({ action: 'unblock_owner', login: 'mallory' }), { unblocked_accounts: 2 });
});

test('a simulated board says so, and every identity on it is simulated', async () => {
  const w = await World.create({ simulated: true });
  const info = InfoSchema.parse((await w.send(null, 'GET', '/v1/info')).body);
  assert.equal(info.simulated, true);
  assert.equal(info.releases_enabled, false);
  const { key } = await generateKey();
  const byGist = {
    ...(await w.enrolment('alice', key)),
    proof: { kind: 'gist', gist_id: w.gist('alice', proofText(key.deviceId, w.config.origin)) },
  };
  const { body } = await w.send(key, 'POST', '/v1/devices', byGist);
  assert.deepEqual([body.standing, body.account], ['simulated', undefined]);
  assert.equal(body.known, true, 'everybody is made up, so nobody is newer than the others');
});

test('every statement in the evidence says where GitHub shows whose computer signed it', async () => {
  const w = await World.create();
  const { task, author, digest, people } = await w.qualified();
  assert.equal((await w.release(author, task)).status, 200);
  const evidence = EvidenceSchema.parse((await w.send(null, 'GET', `/v1/evidence/${digest}`)).body);
  assert.equal(evidence.attestations.length, 4);
  for (const person of [author, people.correct, people.secure, people.tester]) {
    const { account } = (await w.send(person.key, 'GET', '/v1/devices/me')).body.device as {
      account: number;
    };
    const item = evidence.attestations.find(({ owner }) => owner === person.login)!;
    assert.equal(item.proof!.account, account);
    const gist = (await w.github.readGist(item.proof!.gist))!;
    assert.deepEqual([gist.owner_id, gist.version], [account, item.proof!.version]);
    assert.equal(gist.text, proofText(person.key.deviceId, w.config.origin));
    const { predicate } = (await openAttestation(item.envelope, item.public_key))!;
    assert.equal(predicate.account, account, 'and the signed part names the same account');
  }

  const made_up = await World.create({ simulated: true });
  const other = await made_up.qualified();
  const answer = await made_up.send<Evidence>(null, 'GET', `/v1/evidence/${other.digest}`);
  assert.ok(answer.body.attestations.every((item) => !('proof' in item)));
});

test('everybody signs for their own account, and nobody for somebody else', async () => {
  const w = await World.create();
  const [ann, bob] = (await w.people('ann', 'bob')) as [Person, Person];
  await w.register(ann);
  const work = await w.mustClaim(ann, ['implementer']);
  const change = await w.changeset();
  assert.notEqual(w.accountOf(ann), w.accountOf(bob));
  const refused = await w.submitCandidate(ann, work, change, { account: w.accountOf(bob)! });
  assert.equal(refused.status, 422);
  assert.match(JSON.stringify(refused.body), /names a different account than the one of this computer/);
  // Without a number, the board could put these words under any account.
  const silent = await w.submitCandidate(ann, work, change, { account: undefined });
  assert.equal(silent.status, 422);
  assert.match(JSON.stringify(silent.body), /does not name the account .* connect this computer again/);
  assert.equal((await w.submitCandidate(ann, work, change)).status, 200);
  const review = await w.mustClaim(bob, ['correctness']);
  assert.equal((await w.submitReview(bob, review, { account: undefined })).status, 422);
  assert.equal((await w.submitReview(bob, review, { account: w.accountOf(ann)! })).status, 422);
  assert.equal((await w.submitReview(bob, review)).status, 200);
});

test('export shows everything held about the caller; deletion removes it', async () => {
  const w = await World.create();
  const { author, task, people } = await w.qualified();
  const mine = await w.send<Record<string, never[]>>(author.key, 'GET', '/v1/devices/me');
  assert.equal(mine.status, 200);
  assert.equal(mine.body.candidates!.length, 1);
  assert.equal(mine.body.attestations!.length, 1);
  assert.equal(mine.body.implemented_tasks!.length, 1);
  assert.ok(mine.body.audit!.length >= 3);
  const theirs = await w.send<Record<string, never[]>>(people.correct.key, 'GET', '/v1/devices/me');
  assert.equal(theirs.body.candidates!.length, 0);
  assert.equal(theirs.body.attestations!.length, 1);
  assert.ok(!JSON.stringify(theirs.body).includes(author.key.deviceId), 'a reviewer never learns the author');

  assert.equal((await w.send(author.key, 'DELETE', '/v1/devices/me')).status, 200);
  assert.equal((await w.send(author.key, 'GET', '/v1/devices/me')).status, 401);
  assert.equal(w.driver.exec('SELECT * FROM tasks WHERE id = ?', task).length, 0);
  for (const table of [
    'devices',
    'tasks',
    'documents',
    'candidates',
    'attestations',
    'participation',
    'releases',
  ]) {
    const text = JSON.stringify(w.driver.exec(`SELECT * FROM ${table}`));
    assert.ok(!text.includes(author.login) && !text.includes(author.key.deviceId), table);
  }
});

test('a revoked device can still export and delete its data, but nothing else', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  await w.admin({ action: 'revoke_device', device_id: alice.key.deviceId });
  assert.equal((await w.send(alice.key, 'POST', '/v1/repositories', REPO)).status, 403);
  assert.equal((await w.send(alice.key, 'POST', '/v1/claims', { roles: ['implementer'] })).status, 403);
  const again = await w.enrolment('alice', alice.key);
  const { status, body } = await w.send(alice.key, 'POST', '/v1/devices', again);
  assert.deepEqual([status, (body.error as { says: string }).says], [403, 'disconnected']);
  assert.equal((await w.send(alice.key, 'GET', '/v1/devices/me')).status, 200);
  assert.equal((await w.send(alice.key, 'DELETE', '/v1/devices/me')).status, 200);
});
