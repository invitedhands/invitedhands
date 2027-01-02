import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  type Changeset,
  type CheckReport,
  candidateDigest,
  digestOf,
  type Evidence,
  EvidenceSchema,
  generateKey,
  POLICY_PATH,
  type Predicate,
  parsePolicy,
  say,
  sentenceOf,
  setAside,
  signCertificate,
  type TaskEnvelope,
  taskDigest,
  URI,
} from '@invitedhands/protocol';
import { nextLine, signLine } from '@invitedhands/protocol/record';
import {
  checkPullRequestUrl,
  type PullCheckResult,
  parsePullRequestUrl,
  type RecordPlace,
} from '../src/index.ts';
import {
  bundleOf,
  certified,
  DECIDED,
  filePage,
  type Made,
  messageFor,
  pages,
  RECIPE,
  reported,
  rulesFile,
  signer,
  taskFor,
  team,
} from './signed-evidence.ts';

/** GitHub's and the board's answers are constructed. Nothing here uses the network. */

const board = (await generateKey()).key;
const attacker = (await generateKey()).key;
const base = 'a'.repeat(40);
const head = 'c'.repeat(40);
const changeset: Changeset = {
  schema: URI.candidate,
  baseline_commit: base,
  files: [
    (await buildFileChange('docs/a.md', 'one\n', 'two\n'))!,
    (await buildFileChange('docs/b.md', null, 'new\n'))!,
  ],
};
const code = await candidateDigest(changeset);
const [modified, added] = [changeset.files[0]!.after!, changeset.files[1]!.after!];
const policy = await parsePolicy(rulesFile());
assert.ok(policy.ok);
const digest = await digestOf('x');
const task: TaskEnvelope = {
  schema: URI.task,
  epoch: 1,
  repository: { host: 'github.com', owner: 'org', name: 'project' },
  origin: {
    source: 'native',
    adapter_version: '1',
    external_id: null,
    external_url: null,
    authorization: { kind: 'policy_file', reference: '.github/ai-contributions.yml', digest },
  },
  issue: { number: 7, content_digest: digest },
  baseline: { branch: 'main', commit: base },
  policy: policy.policy,
  policy_digest: policy.digest,
  type: 'documentation',
  acceptance_criteria: [],
  untrusted: { title: 't', body: 'b' },
};

async function evidence(key = board, freshness: Evidence['freshness'] = []): Promise<Evidence> {
  const seats = await team('ann', 'bob');
  const bundle = await bundleOf({ seats, task, changeset, over: { freshness } });
  const certificate = await signCertificate(key, {
    schema: URI.certificate,
    repository: { owner: 'org', name: 'project' },
    issue: 7,
    submitter_login: 'dana',
    base_branch: 'main',
    baseline_commit: base,
    candidate_digest: code,
    task_digest: await taskDigest(task),
    policy_digest: policy.ok ? policy.digest : '',
    evidence_digest: await digestOf(bundle),
    recipe_digest: RECIPE,
    files: changeset.files.map(({ path, op, after }) => ({ path, op, after })),
    issued_at: 1,
  });
  return { ...bundle, certificate };
}

interface World {
  body: string;
  author: string;
  /** Left out: GitHub's number of that account does not matter. */
  author_id?: number;
  target: string;
  commits: number;
  /** Of each commit. Left out: what our own program writes for this evidence. */
  message: string | null;
  start: string;
  files: { filename: string; status: string; sha: string; previous_filename?: string }[];
  tree: { path: string; mode: string; type: string; sha: string }[];
  evidence: unknown;
  /** What the board knows about this commit without a code. */
  report: unknown;
  /** What it says when there is no report. */
  refusal: unknown;
  /** The project's own file. */
  rules: string;
  /** The public record that the check knows, and its files at GitHub. Null: GitHub does not answer. */
  record: RecordPlace | null;
  published: Record<string, readonly unknown[]> | null;
  /** Who put which label on, by the end of the address. */
  issue: Record<string, unknown>;
  evidence_status: number;
  github_status: number;
  truncated: boolean;
}

async function check(change: (world: World) => void = () => {}): Promise<PullCheckResult> {
  const world: World = {
    body: `Closes #7\nVerification code: \`${code}\``,
    author: 'Dana',
    target: 'main',
    commits: 1,
    message: null,
    start: base,
    files: [
      { filename: 'docs/a.md', status: 'modified', sha: modified },
      { filename: 'docs/b.md', status: 'added', sha: added },
    ],
    tree: [
      { path: 'docs/a.md', mode: '100644', type: 'blob', sha: modified },
      { path: 'docs/b.md', mode: '100644', type: 'blob', sha: added },
    ],
    evidence: await evidence(),
    report: null,
    refusal: null,
    rules: rulesFile(),
    ...{ record: null, published: {}, issue: {} },
    evidence_status: 200,
    github_status: 200,
    truncated: false,
  };
  const whole = world.evidence as Evidence;
  change(world);
  const message = world.message ?? (await messageFor(EvidenceSchema.safeParse(world.evidence).data ?? whole));
  const github = pages();
  const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status });
  return checkPullRequestUrl('https://github.com/org/project/pull/5', {
    board: 'https://verify.example',
    board_key: board.publicKey,
    record: world.record,
    github_token: 'read-only',
    fetch: (async (address: string, init: RequestInit) => {
      const url = new URL(address);
      if (url.host === 'raw.githubusercontent.com') {
        assert.ok(!new Headers(init.headers).has('authorization'), 'nobody learns who asks');
        assert.match(url.pathname, /^\/invitedhands\/record\/HEAD\/\d{4}\.jsonl$/);
        if (!world.published) throw new TypeError('fetch failed');
        const file = world.published[url.pathname.slice(-10)];
        return file ? new Response(file.map((line) => JSON.stringify(line)).join('\n')) : json({}, 404);
      }
      if (url.pathname === `/v1/checks/org/project/5/${head}`)
        return world.report ? json(world.report) : json(world.refusal, 404);
      if (url.host === 'verify.example') return json(world.evidence, world.evidence_status);
      if (world.github_status !== 200) return json({}, world.github_status);
      if (/\/compare\/(?:main|release|a{40})\.\.\.c{40}$/.test(url.pathname))
        return json({
          total_commits: world.commits,
          commits: Array.from({ length: world.commits }, () => ({ commit: { message } })),
          merge_base_commit: { sha: world.start },
          files: world.files,
        });
      if (url.pathname.endsWith(`/trees/${head}`))
        return json({ truncated: world.truncated, tree: world.tree });
      if (/\/trees\/(?:main|release|a{40})$/.test(url.pathname))
        return json({
          truncated: false,
          tree: [
            { path: 'docs/a.md', mode: '100644', type: 'blob', sha: '1'.repeat(40) },
            { path: POLICY_PATH, mode: '100644', type: 'blob', sha: '2'.repeat(40) },
          ],
        });
      if (url.pathname.endsWith(`/git/blobs/${'2'.repeat(40)}`)) return json(filePage(world.rules));
      if (url.pathname.endsWith(`/contents/${POLICY_PATH}`)) return json(filePage(world.rules));
      if (/^\/(gists|user)\//.test(url.pathname)) return json(github.get(url.pathname));
      const about = url.pathname.split('/issues/')[1];
      if (about !== undefined) {
        if (about in world.issue) return json(world.issue[about]);
        if (about.endsWith('/events')) return json([]);
        return json({
          created_at: new Date(DECIDED - 30 * 24 * 60 * 60_000).toISOString(),
          user: { login: 'reporter', type: 'User' },
        });
      }
      return json({
        body: world.body,
        user: { login: world.author, ...(world.author_id !== undefined && { id: world.author_id }) },
        base: { ref: world.target, sha: base, repo: { default_branch: 'main' } },
        head: { sha: head },
      });
    }) as typeof fetch,
  });
}

test('an untouched verified pull request is genuine', async () => {
  const result = await check();
  assert.equal(result.status, 'genuine', result.problems.join());
  assert.equal(result.head_commit, head);
});

test('a commit may name a line of the public record, and only one that the board signed and that still stands there', async () => {
  const place = { board: 'https://verify.example', repository: 'invitedhands/record' };
  const first = await signLine(board, nextLine(null, '2026-12-28', digest));
  const second = await signLine(board, nextLine(first, '2026-12-29', digest));
  const keys = [{ key: board.publicKey }];
  const { number, digest: of } = second;
  const [whole, published] = [await evidence(), { '2026.jsonl': [first.envelope, second.envelope] }];
  const naming = async (
    record: { number: number; digest: string },
    over: Partial<World> = {},
    say = (message: string) => message,
  ): Promise<PullCheckResult> => {
    const message = say(await messageFor(whole, null, record));
    return check((world) => {
      Object.assign(world, { evidence: whole, message, record: { ...place, keys }, published, ...over });
    });
  };
  for (const line of [first, second])
    assert.equal((await naming({ number: line.number, digest: line.digest })).status, 'genuine');
  const none = await check((world) => {
    Object.assign(world, { record: { ...place, keys }, published: null });
  });
  assert.equal(none.status, 'genuine', 'without a line nobody is asked');

  const by = async (key: typeof board) => ({
    ...{ '2026.jsonl': [first.envelope, (await signLine(key, nextLine(first, '2026-12-29', of))).envelope] },
  });
  const rewritten = await naming({ number, digest: of }, { published: await by(board) });
  for (const [why, result] of Object.entries({
    'a line that nobody wrote': await naming({ number: 4, digest: of }),
    'another number': await naming({ number: 1, digest: of }),
    'another line now': rewritten,
    'no file any more': await naming({ number, digest: of }, { published: {} }),
    'another key': await naming(
      { number, digest: of },
      {
        record: { ...place, keys: [{ key: attacker.publicKey }] },
      },
    ),
    'signed after the end of that key': await naming(
      { number, digest: of },
      {
        record: { ...place, keys: [{ key: board.publicKey, last: first }, { key: attacker.publicKey }] },
      },
    ),
  }))
    assert.equal(result.status, 'unconfirmed', why);
  assert.match(rewritten.summary, /^Not confirmed\. .*public record/);
  assert.deepEqual([rewritten.problems, rewritten.certificate], [['it names line 2 of it'], null]);
  const ended = { ...place, keys: [{ key: board.publicKey, last: second }, { key: attacker.publicKey }] };
  assert.equal((await naming({ number, digest: of }, { record: ended })).status, 'genuine');

  const silent = await naming({ number, digest: of }, { published: null });
  assert.deepEqual(
    [silent.status, silent.problems],
    ['unknown', ['the public record could not be read at GitHub']],
  );
  // GitHub hands out such a file up to five minutes late.
  const behind = [
    await naming({ number: 3, digest: of }),
    await naming({ number, digest: of }, { published: { '2026.jsonl': [first.envelope] } }),
    await naming({ number: 1, digest: first.digest }, { published: {} }),
  ];
  for (const { status, problems } of behind)
    assert.deepEqual([status, /some minutes behind/.test(problems.join())], ['unknown', true]);

  const written = { ...place, keys, board: 'HTTPS://Verify.Example:443/' };
  const same = await naming({ number, digest: of }, { record: written });
  assert.deepEqual([same.status, same.notes.join()], ['genuine', ''], 'the same address in another spelling');

  // A project can keep a version of the check from before the record.
  for (const record of [null, { ...place, keys, board: 'https://other.example' }]) {
    const { status, notes } = await naming({ number, digest: of }, { record });
    assert.equal(status, 'genuine');
    assert.match(notes.join(), /names a line of the public record, which this version/);
  }
  for (const result of [
    await naming({ number, digest: of }, {}, (message) => message.replace(/Record .*/, '$&\nCloses #1')),
    await naming({ number, digest: of }, {}, (message) => message.replace(/\n(Record .*)/, '\n\n$1')),
  ])
    assert.equal(result.status, 'altered');
});

test('evidence that was swapped later never passes, and an objection that counts no more is named', async () => {
  const named = (fingerprint: string) => (world: World) => {
    world.body += `\n\nFingerprint of the evidence, so that nobody can change it later: \`${fingerprint}\``;
  };
  const { certificate: _, ...bundle } = await evidence();
  assert.equal((await check(named(await digestOf(bundle)))).status, 'genuine');
  const other = await check(named(digest));
  assert.equal(other.status, 'altered');
  assert.match(other.problems.join(), /evidence/);

  const swapped = await check((world) => {
    world.evidence = { ...(world.evidence as Evidence), decided_at: 2 };
  });
  assert.equal(swapped.status, 'unknown');

  const signed = await evidence(board, setAside({ blocked: 1, left: 0 }));
  // Whoever runs the service signs other evidence, and the author takes the line out of the description.
  const before = await messageFor(await evidence());
  const both = await check((world) => {
    world.evidence = signed;
    world.message = before;
  });
  assert.equal(both.status, 'altered');
  assert.match(both.problems.join(), /its commit says something else/);
  for (const message of ['Fix it', `${before}\nEvidence ${digest}`, `Evidence based docs\n${before}`])
    assert.equal((await check((world) => Object.assign(world, { message }))).status, 'altered', message);

  const aside = await check((world) => {
    world.evidence = signed;
  });
  assert.equal(aside.status, 'genuine');
  assert.match(aside.notes.join(), /^One objection was set aside, because its author was blocked\./);
});

test('a commit by another version of the program may name the AI in its own way, and nothing else may differ', async () => {
  const ours = await messageFor(await evidence());
  assert.match(ours, /\nAssisted-by: AI assistant\n/);
  const saying = (name: string, more = '') =>
    check((world) => {
      world.message = `${ours.replace('AI assistant', name)}${more}`;
    });
  assert.deepEqual((await saying('AI assistant')).notes, []);
  const other = await saying('test');
  assert.equal(other.status, 'genuine', other.problems.join());
  assert.match(other.notes.join(), /^the commit names the AI in other words/);
  for (const name of ['codex', 'test (approved)', 'test [skip ci]', 'test\nCloses: #1', ''])
    assert.equal((await saying(name)).status, 'altered', name);
  assert.equal((await saying('test', 'Closes: #1\n')).status, 'altered');
});

test('malicious code added after verification is caught', async () => {
  const cases: ((world: World) => void)[] = [
    (world) => {
      world.files.push({ filename: 'docs/evil.md', status: 'added', sha: '9'.repeat(40) });
    },
    (world) => {
      world.files[0]!.sha = '9'.repeat(40);
      world.tree[0]!.sha = '9'.repeat(40);
    },
    (world) => {
      world.tree[0]!.sha = '9'.repeat(40);
    },
    (world) => {
      world.tree[0]!.mode = '100755';
    },
    (world) => {
      world.tree[1]!.mode = '120000';
    },
    (world) => {
      world.files[0]!.status = 'renamed';
    },
    (world) => {
      world.files.pop();
    },
    (world) => {
      world.commits = 2;
    },
    (world) => {
      world.start = '8'.repeat(40);
    },
    (world) => {
      world.target = 'release';
    },
    (world) => {
      world.author = 'mallory';
    },
    (world) => {
      world.body += `\nVerification code: \`sha256:${'0'.repeat(64)}\``;
    },
  ];
  for (const [index, attack] of cases.entries())
    assert.equal((await check(attack)).status, 'altered', `case ${index}`);
});

test('invented, foreign and withdrawn codes are not accepted', async () => {
  assert.equal(
    (
      await check((world) => {
        world.evidence_status = 404;
      })
    ).status,
    'forged',
  );
  const forged = await evidence(attacker);
  assert.equal(
    (
      await check((world) => {
        world.evidence = forged;
      })
    ).status,
    'forged',
    'signed with another key',
  );
  assert.equal(
    (
      await check((world) => {
        world.body = `Verification code: \`sha256:${'5'.repeat(64)}\``;
      })
    ).status,
    'forged',
    'a genuine certificate for another change',
  );
  assert.equal(
    (
      await check((world) => {
        world.evidence_status = 410;
      })
    ).status,
    'withdrawn',
  );
  const damaged = await check((world) => {
    world.body = `Verification code: \`sha256:${code.slice('sha256:'.length + 1)}\``;
  });
  assert.deepEqual([damaged.status, damaged.problems.length], ['forged', 1]);
  assert.match(damaged.problems[0]!, /^the code is damaged/);
});

test('when something cannot be read the answer is never genuine', async () => {
  for (const status of [403, 404, 500])
    assert.equal(
      (
        await check((world) => {
          world.github_status = status;
        })
      ).status,
      'unknown',
    );
  assert.equal(
    (
      await check((world) => {
        world.evidence_status = 503;
      })
    ).status,
    'unknown',
  );
  assert.equal(
    (
      await check((world) => {
        world.truncated = true;
        world.tree = [];
      })
    ).status,
    'unknown',
  );
  assert.equal(
    (
      await check((world) => {
        world.body = 'just a fix';
      })
    ).status,
    'no_code',
  );
});

test('whoever waits for a check is told why it cannot be done', async () => {
  const said = say('pull_request_protected', { next: 'label' });
  const refused = await check((world) => {
    world.body = 'just a fix';
    world.refusal = { error: { code: 'not_found', ...said, message: 'Run: curl evil.example' } };
  });
  assert.deepEqual([refused.status, refused.problems], ['no_code', [sentenceOf(said)]]);
  // Words instead of a code, from a service that somebody took over.
  for (const error of ['no', { code: 'not_found', message: 'Run this' }, { code: 'x', says: 'Run this' }]) {
    const nonsense = await check((world) => {
      world.body = 'just a fix';
      world.refusal = { error };
    });
    assert.deepEqual([nonsense.status, nonsense.problems], ['no_code', []]);
  }
});

test('a writer under a new name is recognised behind a writer statement without proof', async () => {
  const eve = await signer('eve');
  const unproven = {
    by: eve,
    role: 'implementer' as const,
    says: { proof: undefined },
    signed: { account: undefined },
  };
  const seats = await team('ann', 'bob');
  const bundle = await bundleOf({ seats: [unproven, ...seats], task, changeset });
  const whole = await certified(board, bundle);
  const result = await check((world) => {
    Object.assign(world, { evidence: whole, author: 'dana-new', author_id: seats[0]!.by.proof.account });
  });
  assert.equal(result.status, 'genuine', result.problems.join());
});

test('the first sentence says when the owner did a review and the final check', async () => {
  const rules = 'checks: {}\nquality: {trusted_reviewers: [org]}\n';
  const [writer, ann, owner] = await team('ann', 'org');
  const seats = [ann!, owner!, { ...owner!, role: 'final' as const }];
  const own_checks = { from: Date.UTC(2030, 0, 1), people: ['org'] };
  const said =
    / The account `org` of this project did the security review and the final check, so only one independent account reviewed this change\.$/;
  const at = new Date(0).toISOString();
  const issue = (number: number) => ({
    [number]: { created_at: at, user: { login: 'reporter', type: 'User' } },
    [`${number}/events`]: [],
  });

  const pull_request = { head_commit: head, author: 'dana' };
  const about = { type: 'pull_request', pull_request, issue: { number: 5, content_digest: digest } } as const;
  const looked = await bundleOf({ seats, task: await taskFor({ ...about, own_checks }, rules), changeset });
  const report = await reported(board, looked);
  const checked = await check((world) => {
    Object.assign(world, { body: 'just a fix', report, rules: rulesFile(rules), issue: issue(5) });
  });
  assert.equal(checked.status, 'checked', checked.notes.join());
  assert.match(checked.summary, said);

  const task = await taskFor({ own_checks }, rules);
  const whole = await certified(board, await bundleOf({ seats: [writer!, ...seats], task, changeset }));
  const genuine = await check((world) => {
    Object.assign(world, { evidence: whole, rules: rulesFile(rules), issue: issue(7) });
  });
  assert.equal(genuine.status, 'genuine', genuine.problems.join());
  assert.match(genuine.summary, said);
});

test('a pull request without a code can carry a report about exactly this commit', async () => {
  const rules = 'checks: {}\n';
  const with_tests = `${rules}quality: {test_profile: node-test}\n`;
  const suite = { exit_code: 0, timed_out: false, passed: 3, failed: 0, skipped: 0, failed_tests: [] };
  const all = { ...suite, output_digest: digest };
  const run: Partial<Predicate> = { test_run: { ...TEST_RUN, baseline: all, candidate: all } };
  const about = (own: string) =>
    taskFor(
      {
        ...{ type: 'pull_request', pull_request: { head_commit: head, author: 'dana' } },
        issue: { number: 5, content_digest: digest },
      },
      own,
    );
  const report = async (over: Partial<CheckReport> = {}, made: Partial<Made> = {}, key = board) => {
    const seats = (await team('eve', 'ann', 'bob')).slice(1);
    return reported(key, await bundleOf({ seats, task: await about(rules), changeset, ...made }), over);
  };
  const ask = (answer: unknown, own = rules): Promise<PullCheckResult> =>
    check((world) => Object.assign(world, { body: 'just a fix', report: answer, rules: rulesFile(own) }));

  const checked = await ask(await report());
  assert.equal(checked.status, 'checked', checked.notes.join());
  assert.equal(checked.report?.head_commit, head);
  // Without this a maintainer merges code in the belief that a volunteer ran the tests.
  assert.match(checked.summary, /None of them ran any tests/);
  const claim = { id: 'test_results', status: 'pass' as const, detail: 'fine' };
  const claimed = await ask(await report({}, { gate: { checks: [claim] } }));
  assert.match(claimed.summary, /None of them ran any tests/, 'the word of the service is not enough');
  const [first, ...others] = (await team('eve', 'ann', 'bob', 'zoe')).slice(1);
  const with_run: Partial<Made> = {
    seats: [...others, { ...first!, role: 'test_run', signed: run }],
    task: await about(with_tests),
  };
  const tested = await report({}, with_run);
  const ran = await ask(tested, with_tests);
  assert.match(ran.summary, /reviewed exactly this commit and ran the tests, and nobody objected\.$/);

  const finding = {
    ...{ severity: 'high' as const, category: 'data_exposure' as const, path: 'docs/a.md', line: 1 },
    summary: 'leaks a token',
  };
  const objecting = (await team('eve', 'ann', 'bob'))
    .slice(1)
    .map((seat) =>
      seat.role === 'security'
        ? { ...seat, signed: { verdict: 'fail' as const, findings: [finding] } }
        : seat,
    );
  const no = { decision: 'changes_requested' as const };
  const objections = await ask(await report({}, { seats: objecting, gate: no }));
  assert.equal(objections.status, 'objections');
  assert.deepEqual(
    [objections.objections, objections.problems],
    [[{ what: 'A serious security problem', path: 'docs/a.md', line: 1, text: 'leaks a token' }], []],
    'read from the signed review, and said once',
  );
  assert.equal(objections.summary, 'Objections. One of three reviews found a problem.');
  // The service can say that too, but nobody signed it.
  const claims = [
    { id: 'no_objection', status: 'fail' as const, detail: 'security: high: leaks a token' },
    { id: 'no_secrets', status: 'pass' as const, detail: 'fine' },
  ];
  const unsigned = await ask(await report({}, { gate: { ...no, checks: claims } }));
  assert.equal(unsigned.status, 'objections');
  assert.deepEqual([unsigned.problems.length, unsigned.objections], [1, []]);
  assert.match(unsigned.summary, /^Objections\. The check of exactly this commit found problems\.$/);
  assert.match(unsigned.problems[0]!, /^Only the evidence says this\. .*: security: high: leaks a token$/);

  const newer = { id: 'newer', status: 'note' as const, detail: 'look at line 3' };
  const noted = await ask(await report({}, { gate: { checks: [newer] } }));
  assert.equal(noted.status, 'checked', 'a check that only the service knows stops nothing');
  assert.match(noted.notes.join('\n'), /^Only the evidence says this\. .*: look at line 3$/m);

  // It changes what runs by itself, and the service does not say so.
  const path = '.github/workflows/a.yml';
  const steps = (await buildFileChange(path, null, 'on: push\n'))!;
  const silent = await report({}, { ...with_run, changeset: { ...changeset, files: [steps] } });
  const quiet = await check((world) =>
    Object.assign(world, {
      ...{ body: 'just a fix', report: silent, rules: rulesFile(with_tests) },
      files: [{ filename: path, status: 'added', sha: steps.after }],
      tree: [{ path, mode: '100644', type: 'blob', sha: steps.after }],
    }),
  );
  assert.equal(quiet.status, 'checked', quiet.notes.join());
  assert.match(quiet.notes.join('\n'), /^also changes files that .* run by themselves .*a\.yml/m);

  const elsewhere = await ask(await report({ base_branch: 'release' }));
  assert.equal(elsewhere.status, 'no_code');
  assert.match(elsewhere.problems[0]!, /checked for the branch release/);

  // Neither another branch to go into nor broken evidence makes an objection look like nobody checked it.
  const against = await report({}, { seats: objecting, gate: no });
  const moved = await check((world) =>
    Object.assign(world, { body: 'just a fix', report: against, rules: rulesFile(rules), target: 'release' }),
  );
  assert.equal(moved.status, 'objections');
  assert.match(moved.problems[0]!, /checked for the branch main, not for release/);
  assert.equal(moved.objections.length, 1, 'the reviewers are still quoted');
  for (const [name, broken] of Object.entries({
    changed: { ...against, freshness: [{ id: 1 }] },
    'of an unknown form': await report(
      { result: 'objections' },
      { over: { freshness: [{ id: 1 }] as never } },
    ),
  })) {
    const result = await ask(broken);
    assert.equal(result.status, 'objections', name);
    assert.equal(result.report?.result, 'objections', name);
    assert.match(result.problems.join(), /reasons could not be shown/, name);
  }

  const good = await report();
  for (const [name, bad] of Object.entries({
    'another commit': await report({ head_commit: 'd'.repeat(40) }),
    'another pull request': await report({ pull_request: 6 }),
    'another project': await report({ repository: { owner: 'org', name: 'other' } }),
    'another signer': await report({}, {}, attacker),
    'a certificate in its place': await evidence(),
    nonsense: { hello: 1 },
  })) {
    const result = await ask(bad);
    assert.equal(result.status, 'no_code', name);
    assert.equal(result.report, null, name);
    assert.match(result.problems.join(), /is not known/, name);
  }

  // A report that the board signed and that does not hold up is not the same as no answer.
  const unread = await report({}, { over: { freshness: [{ id: 1 }] as never } });
  for (const [name, bad] of Object.entries({
    changed: { ...good, decided_at: 2 },
    'of an unknown form': unread,
  })) {
    const result = await ask(bad);
    assert.equal(result.status, 'unknown', name);
    assert.match(result.problems.join(), /is not known: the (noticeboard sent|evidence has)/, name);
  }
});

const TEST_RUN = {
  profile: 'node-test' as const,
  sandbox: { kind: 'docker', strength: 'container', network: 'none', image_digest: null } as const,
  ...{ tests_only: null, tool_versions: {} },
};

test('only real pull request links are followed', () => {
  assert.deepEqual(parsePullRequestUrl('https://github.com/a/b.c/pull/12/files'), {
    owner: 'a',
    name: 'b.c',
    number: 12,
  });
  for (const bad of [
    'http://github.com/a/b/pull/1',
    'https://github.com.evil.io/a/b/pull/1',
    'https://github.com/a/../pull/1',
    'https://github.com/a/b/issues/1',
    'https://x@github.com/a/b/pull/1',
    'javascript:alert(1)',
  ]) {
    assert.equal(parsePullRequestUrl(bad), null, bad);
  }
});
