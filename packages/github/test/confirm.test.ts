import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canonicalJson,
  EnvelopeSchema,
  type Evidence,
  generateKey,
  openEnvelope,
  signEnvelope,
  URI,
} from '@invitedhands/protocol';
import { type Confirmation, type ConfirmOptions, confirmSigners, NewerForm } from '../src/confirm.ts';
import { proofText } from '../src/index.ts';
import {
  BOARD,
  bundleOf,
  certified,
  gistPage,
  gistPath,
  type Made,
  type Pages,
  pages,
  type Seat,
  signer,
  taskFor,
  team,
  userPath,
} from './signed-evidence.ts';

/** Who signed, by what GitHub shows. Real keys and signatures, and a made-up GitHub. */

const board = (await generateKey()).key;
const [ann, bob, dana] = [await signer('ann'), await signer('bob'), await signer('dana')];

type Asked = Confirmation & { asked: string[] };
async function confirm(
  made: Made | Evidence = {},
  change: (pages: Pages) => void = () => {},
  options: Partial<ConfirmOptions> = {},
): Promise<Asked> {
  const evidence = 'certificate' in made ? made : await certified(board, await bundleOf(made));
  const github = pages();
  change(github);
  const asked: string[] = [];
  const ask = async (path: string): Promise<unknown> => {
    asked.push(path);
    return github.get(path) ?? null;
  };
  return {
    ...(await confirmSigners(evidence, {
      board: BOARD,
      gone_counts: false,
      until: Date.now(),
      ask,
      ...options,
    })),
    asked,
  };
}
/** The author and two reviewers, with something else about some of them. */
const seats = async (
  author: Partial<Seat>,
  first: Partial<Seat> = {},
  second: Partial<Seat> = {},
): Promise<Made> => {
  const usual = await team('ann', 'bob');
  return { seats: [author, first, second].map((over, index) => ({ ...usual[index]!, ...over })) };
};

test('reviews by accounts that GitHub confirms are named with their age, and nobody is called a person', async () => {
  const { result, problems, signers, author, asked } = await confirm();
  assert.deepEqual([result, problems, author], ['confirmed', [], dana.proof.account]);
  assert.equal(
    signers,
    'Checked at GitHub, not with us: two accounts signed for exactly this change. `ann` (since 2015) and `bob` (since 2016). Nobody can show that they are two different people.',
  );
  assert.deepEqual(
    asked.sort(),
    [
      ...[ann, bob, dana].flatMap((one) => [gistPath(one), userPath(one)]),
      '/repos/org/project/issues/7',
      '/repos/org/project/issues/7/events?per_page=100&page=1',
    ].sort(),
  );
});

test('an account that has another name now is the same account, and is called by its name of today', async () => {
  const { result, signers } = await confirm({}, (github) => {
    github.set(userPath(ann), { ...(github.get(userPath(ann)) as object), login: 'ann-new' });
  });
  assert.equal(result, 'confirmed');
  assert.match(signers!, /`ann-new` \(since 2015\) and `bob`/);
});

test('a proof that is gone does not count while the maintainer decides, and turns nothing red later', async () => {
  for (const [name, remove] of [
    ['the text', gistPath],
    ['the account', userPath],
  ] as const) {
    const gone = (github: Pages): void => void github.delete(remove(bob));
    const open = await confirm({}, gone);
    assert.deepEqual(
      [open.result, open.problems, open.signers],
      ['unconfirmed', ['the proof of `bob` is not at GitHub, or not any more'], null],
      name,
    );
    const closed = await confirm({}, gone, { gone_counts: true });
    assert.equal(closed.result, 'confirmed', name);
    assert.equal(
      closed.signers,
      'Checked at GitHub, not with us: 1 of 2 accounts confirmed. `ann` (since 2015). The proof of `bob` is not there any more, which happens when somebody leaves.',
    );
  }
  const author = await confirm({}, (github) => void github.delete(gistPath(dana)), { gone_counts: true });
  assert.deepEqual([author.result, author.author], ['confirmed', null]);
});

test('a writer statement without proof does not stand in front of the confirmed one', async () => {
  const eve = await signer('eve');
  const unproven = {
    by: eve,
    role: 'implementer' as const,
    says: { proof: undefined },
    signed: { account: undefined, finished_at: 1 },
  };
  const made: Made = { seats: [unproven, ...(await team('ann', 'bob'))] };
  for (const gone_counts of [false, true]) {
    const { result, problems, author, writer } = await confirm(made, () => {}, { gone_counts });
    assert.equal(result, 'confirmed', problems.join());
    assert.deepEqual(
      [author, writer?.login, writer?.account],
      [dana.proof.account, 'dana', dana.proof.account],
    );
    assert.notEqual(writer?.finished_at, 1);
  }
});

test('what GitHub shows has to fit to the account, the key and the board', async () => {
  const other = (await generateKey()).key;
  const right = proofText(ann.key.deviceId, BOARD);
  for (const [name, page] of [
    [
      'the right key, but the text of another account',
      { ...gistPage(ann), owner: { login: 'ann', id: 999 } },
    ],
    ['nobody owns the text', { ...gistPage(ann), owner: null }],
    ['another key', gistPage(ann, proofText(other.deviceId, BOARD))],
    ['another board', gistPage(ann, proofText(ann.key.deviceId, 'https://other.example'))],
    ['the words inside of another text', gistPage(ann, `I like this:\n${right}`)],
    ['the words in a quotation', gistPage(ann, right.replaceAll(/^/gm, '> '))],
    ['more words behind them', gistPage(ann, `${right}\nnot mine`)],
    ['a second file', { ...gistPage(ann), files: { a: { content: right }, b: { content: 'x' } } }],
    ['an empty text', gistPage(ann, '')],
  ] as const) {
    for (const gone_counts of [false, true]) {
      const { result, problems, signers } = await confirm(
        {},
        (pages) => void pages.set(gistPath(ann), page),
        {
          gone_counts,
        },
      );
      assert.equal(result, 'misfit', name);
      assert.deepEqual(problems, ['what GitHub shows does not fit to the review of `ann`'], name);
      assert.equal(signers, null, name);
    }
  }
  const swapped = await confirm({}, (pages) => void pages.set(userPath(ann), pages.get(userPath(bob))));
  // Not only because one name would then have both seats.
  assert.deepEqual(swapped.problems, ['what GitHub shows does not fit to the review of `ann`']);
  const windows = await confirm({}, (pages) => {
    pages.set(gistPath(ann), gistPage(ann, `${right.replaceAll('\n', '\r\n')}\r\n`));
  });
  assert.equal(windows.result, 'confirmed', 'line ends of Windows are the same text');
});

test('a review counts only for the account that signed its own number', async () => {
  const other = await confirm(await seats({}, { signed: { account: 999 } }));
  assert.equal(other.result, 'misfit');
  // The board could name any account whose text holds this key.
  const silent = await seats({}, { signed: { account: undefined } });
  const missing = await seats({}, { says: { proof: undefined } });
  for (const made of [silent, missing])
    for (const gone_counts of [false, true]) {
      const { result, problems } = await confirm(made, () => {}, { gone_counts });
      assert.deepEqual([result, problems], ['unconfirmed', ['there is no proof that `ann` signed']]);
    }
});

test('the names that the board wrote decide nothing', async () => {
  // One account has both seats, and the board calls it by two names.
  const twice = await seats({}, {}, { by: ann, says: { owner: 'bob' } });
  const { result, problems, signers } = await confirm(twice);
  assert.deepEqual([result, signers], ['misfit', null]);
  assert.match(problems.join('; '), /release rules do not allow it.*1 of 2 distinct reviewers/);
  // The author reviews their own change under another name.
  const own = await seats({}, { by: dana, says: { owner: 'ann' } });
  assert.equal((await confirm(own)).result, 'misfit');
  const renamed = await seats({}, { says: { owner: 'famous-person' } });
  assert.match((await confirm(renamed)).signers!, /`ann` \(since 2015\)/);
  const nonsense = await seats({}, { says: { owner: '<b>x</b>' } });
  const unproven = await confirm(nonsense, (github) => void github.delete(gistPath(ann)));
  assert.deepEqual(unproven.problems, ['the proof of an account is not at GitHub, or not any more']);
});

test('one computer cannot sign for two accounts', async () => {
  const carol = await signer('carol');
  const shared = { ...carol, key: ann.key };
  const made = await seats({}, {}, { by: shared });
  const { result, problems, asked } = await confirm(made, (github) => {
    github.set(gistPath(carol), gistPage(shared));
  });
  assert.deepEqual([result, problems], ['misfit', ['one computer signed for two accounts']]);
  assert.deepEqual(asked, [], 'and nobody has to be asked for that');
});

test('a rule that names somebody means the account that has the name today', async () => {
  const task = await taskFor({}, 'quality: {trusted_reviewers: [cem]}\n');
  const cem = await signer('cem');
  const last = [...(await team('ann', 'bob')), { by: cem, role: 'final' as const }];
  const fine = await confirm({ task, seats: last });
  assert.equal(fine.result, 'confirmed', fine.problems.join());
  assert.match(fine.signers!, /three accounts signed.*`cem`/);
  const taken = await confirm({ task, seats: last }, (github) => {
    github.set(userPath(cem), { ...(github.get(userPath(cem)) as object), login: 'cem-old' });
  });
  assert.equal(taken.result, 'misfit');
});

test('statements that do not fit to the change are found before anybody is asked', async () => {
  const good = await certified(board, await bundleOf());
  const [first, ...others] = good.attestations;
  const elsewhere = await bundleOf({
    changeset: { ...good.changeset, files: good.changeset.files.slice(1) },
  });
  for (const [name, bad, words] of [
    ['reviews of another change', { attestations: elsewhere.attestations }, /is about another change/],
    [
      'another key next to it',
      { attestations: [{ ...first!, public_key: board.publicKey }, ...others] },
      /no valid/,
    ],
    ['the same review twice', { attestations: [...good.attestations, others[0]!] }, /reuses the job/],
    [
      'another role',
      { attestations: [{ ...first!, assigned_role: 'security' as const }, ...others] },
      /another role/,
    ],
  ] as const) {
    const { result, problems, asked } = await confirm({ ...good, ...bad });
    assert.equal(result, 'misfit', name);
    assert.match(problems.join('; '), words, name);
    assert.deepEqual(asked, [], name);
  }
});

test('an objection names whoever made it only when GitHub confirms the account', async () => {
  const made: Made = {
    ...(await seats({}, { signed: { verdict: 'fail' } })),
    gate: { decision: 'changes_requested' },
  };
  const sure = await confirm(made);
  assert.deepEqual([sure.result, sure.problems], ['objections', []]);
  assert.match(sure.signers!, /one account objected to exactly this change\. `ann` \(since 2015\)\.$/);
  const gone = await confirm(made, (github) => void github.delete(gistPath(ann)));
  assert.deepEqual(
    [gone.result, gone.signers, gone.problems],
    ['objections', null, ['the proof of `ann` is not at GitHub, or not any more']],
    'it still stands, because hiding one is worse than making one up',
  );
  // The board says that all is well, and one of the statements says something else.
  const hidden = await confirm({ ...made, gate: { decision: 'qualified' } });
  assert.equal(hidden.result, 'misfit');
});

test('a simulation, and an answer that is none, are never a confirmation', async () => {
  const pretended = await seats({}, { signed: { mode: 'simulated' } });
  const { result, problems } = await confirm(pretended);
  assert.deepEqual([result, problems[0]], ['misfit', 'some of it is a simulation']);
  const away = (): Promise<unknown> => Promise.reject(new Error('away'));
  await assert.rejects(
    confirm({}, () => {}, { ask: away }),
    /away/,
  );
  await assert.rejects(confirm({}, (github) => void github.set(gistPath(ann), { hello: 1 })));
});

test('a review in a newer form is not called a forgery', async () => {
  const good = await certified(board, await bundleOf());
  const [first, ...others] = good.attestations;
  const opened = await openEnvelope(first!.envelope, URI.payloadType, first!.public_key);
  const newer = { ...(JSON.parse(opened as string) as object), added_later: true };
  const sign = async (key: typeof board) =>
    EnvelopeSchema.parse(await signEnvelope(key, URI.payloadType, canonicalJson(newer)));
  const seat = async (key: typeof board): Promise<Evidence> => ({
    ...good,
    attestations: [{ ...first!, envelope: await sign(key) }, ...others],
  });
  await assert.rejects(confirm(await seat(dana.key)), NewerForm);
  assert.equal((await confirm(await seat(ann.key))).result, 'misfit', 'signed by another key it is one');
});

test('how the AI reviewers worked is one line that says who reports it, and never a word like "proven"', async () => {
  const worked = (files_opened: number, parts = 3): Partial<Seat> => ({
    signed: {
      activity: {
        ...{ log: `sha256:${'7'.repeat(64)}`, shown: { parts, of: 3 } },
        ...{ files_opened, searches: 2, sent_back: 0 },
      },
    },
  });
  const both = await confirm(await seats(worked(90), worked(14), worked(3)));
  assert.equal(
    both.reported,
    'Reported by their own programs: 2 AI reviews, both were shown the whole job, and they opened 3 and 14 other files.',
  );
  assert.equal(
    (await confirm(await seats({}, worked(1)))).reported,
    'Reported by their own program: 1 AI review, it was shown the whole job, and it opened 1 other file.',
  );
  assert.equal((await confirm()).reported, null, 'older programs say nothing about it');
  const person = { signed: { ...worked(3).signed, performed_by: 'person' as const } };
  assert.equal((await confirm(await seats({}, person))).reported, null);
});

test('more statements than any change has are not looked up at all', async () => {
  const made = await certified(board, await bundleOf());
  const attestations = Array.from({ length: 33 }, () => made.attestations[0]!);
  const { result, problems, asked } = await confirm({ ...made, attestations });
  assert.equal(result, 'unconfirmed');
  assert.match(problems.join(), /more than 32 statements/);
  assert.deepEqual(asked, []);
});

test('each text and account is asked for once, and only a few at the same time', async () => {
  const reviewers = Array.from({ length: 10 }, (_, index) => `many-${index}`);
  const usual = await team('ann', 'bob');
  const more = await Promise.all(
    reviewers.map(async (name) => ({ by: await signer(name), role: 'correctness' as const })),
  );
  const seats = [...usual, ...more, ...more];
  const evidence = await certified(board, await bundleOf({ seats }));
  const github = pages();
  const asked: string[] = [];
  let [open, most] = [0, 0];
  await confirmSigners(evidence, {
    ...{ board: BOARD, gone_counts: false, until: Date.now() },
    ask: async (path) => {
      asked.push(path);
      most = Math.max(most, ++open);
      await new Promise((done) => setTimeout(done, 1));
      open--;
      return github.get(path) ?? null;
    },
  });
  const lookups = asked.filter((path) => /^\/(gists|user)\//.test(path));
  assert.equal(lookups.length, new Set(lookups).size);
  assert.ok(most <= 8, `${most} at once`);
});

test('a merged change needs at least one reviewer whom GitHub confirms, not only its writer', async () => {
  const { result, problems } = await confirm(
    {},
    (github) => {
      github.delete(gistPath(ann));
      github.delete(gistPath(bob));
    },
    { gone_counts: true },
  );
  assert.deepEqual(
    [result, problems],
    [
      'unconfirmed',
      [
        'the proof of `ann` is not at GitHub, or not any more',
        'the proof of `bob` is not at GitHub, or not any more',
      ],
    ],
  );
});

test('a proof that is gone never stands for an account that the policy names', async () => {
  const task = await taskFor({}, 'quality: {trusted_reviewers: [cem]}\n');
  const cem = await signer('cem');
  const last = [...(await team('ann', 'bob')), { by: cem, role: 'final' as const }];
  for (const remove of [gistPath, userPath]) {
    const { result } = await confirm({ task, seats: last }, (github) => void github.delete(remove(cem)), {
      gone_counts: true,
    });
    assert.equal(result, 'unconfirmed');
  }
});

test('one account does not count twice because one of its proofs is gone', async () => {
  const carol = await signer('carol');
  const second = { ...carol, proof: { ...carol.proof, account: ann.proof.account } };
  const made = await seats({}, {}, { by: second, says: { owner: 'carol' } });
  const { result } = await confirm(made, (github) => void github.delete(gistPath(carol)), {
    gone_counts: true,
  });
  assert.notEqual(result, 'confirmed');
});

test('after a merge one reviewer who left still counts, and several of them do not', async () => {
  const task = await taskFor({}, 'quality: {trusted_reviewers: [cem]}\n');
  const cem = await signer('cem');
  const last = [...(await team('ann', 'bob')), { by: cem, role: 'final' as const }];
  const without =
    (...gone: Parameters<typeof gistPath>[0][]) =>
    (github: Pages): void => {
      for (const one of gone) github.delete(gistPath(one));
    };
  const one = await confirm({ task, seats: last }, without(bob), { gone_counts: true });
  assert.equal(one.result, 'confirmed', one.problems.join());
  const two = await confirm({ task, seats: last }, without(ann, bob), { gone_counts: true });
  assert.deepEqual(
    [two.result, two.problems],
    [
      'unconfirmed',
      [
        'the proof of `ann` is not at GitHub, or not any more',
        'the proof of `bob` is not at GitHub, or not any more',
      ],
    ],
  );
  // Where the others are enough, those who left change nothing.
  const many = [...(await team('ann', 'bob', 'many-0', 'many-1'))];
  for (const name of ['many-0', 'many-1']) await signer(name);
  const enough = await confirm({ seats: many }, without(await signer('many-0'), await signer('many-1')), {
    gone_counts: true,
  });
  assert.equal(enough.result, 'confirmed', enough.problems.join());
});

test('a review that does not count does not stand for the confirmed reviewer either', async () => {
  const carol = await signer('carol');
  const second = { ...carol, proof: { ...carol.proof, account: dana.proof.account } };
  const made = await seats({}, {}, { by: second });
  const { result } = await confirm(
    made,
    (github) => {
      github.delete(gistPath(dana));
      github.delete(gistPath(ann));
      github.set(userPath(second), {
        id: dana.proof.account,
        login: 'dana',
        created_at: '2015-03-01T00:00:00Z',
      });
      github.set(gistPath(second), { ...gistPage(second), owner: { login: 'dana', id: dana.proof.account } });
    },
    { gone_counts: true },
  );
  assert.equal(result, 'unconfirmed');
});
