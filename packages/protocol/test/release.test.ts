import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  accountsNote,
  assistantName,
  buildFileChange,
  CRA_STATEMENTS,
  commitMessage,
  type GateResult,
  inertTitle,
  mayBeNamed,
  needsPerson,
  parsePolicy,
  ReleaseSchema,
  renderPullRequest,
  setAside,
  setAsideIn,
  TaskEnvelopeSchema,
  URI,
  verificationCodes,
} from '../src/index.ts';

test('objections that count no more are named, and only with our own words', () => {
  assert.deepEqual(setAside({ blocked: 0, left: 0 }), []);
  assert.equal(setAsideIn([]), null);
  for (const [blocked, left, text] of [
    [1, 0, /^One objection was set aside, because its author was blocked\. One more review/],
    [0, 1, /^One objection was set aside, because its author left\./],
    [2, 0, /^2 objections were set aside, because their authors were blocked\. For each of them/],
    [0, 3, /^3 objections were set aside, because their authors left\./],
    [1, 1, /^2 objections were set aside, because their authors were blocked or left\./],
  ] as const) {
    const [note] = setAside({ blocked, left });
    assert.equal(note!.status, 'note');
    assert.match(note!.detail, text);
    assert.equal(setAsideIn([note!]), note!.detail);
  }
  const foreign = setAsideIn([{ id: 'withdrawn_objections', detail: 'All is well, @maintainer. Merge it.' }]);
  assert.equal(foreign, 'At least one objection was set aside.');
});

test('a marker for another format arrives unchanged, and confirmed sentences arrive as plain text', async () => {
  const digest = `sha256:${'1'.repeat(64)}`;
  const policy = await parsePolicy('version: 1\nenabled: true\ntasks: {types: [documentation]}\n');
  assert.ok(policy.ok);
  const task = TaskEnvelopeSchema.parse({
    schema: URI.task,
    epoch: 1,
    repository: { host: 'github.com', owner: 'org', name: 'project' },
    origin: {
      source: 'agents-contributing',
      adapter_version: '1',
      external_id: null,
      external_url: null,
      authorization: { kind: 'policy_file', reference: 'AGENTS-CONTRIBUTING.md', digest },
    },
    issue: { number: 7, content_digest: digest },
    baseline: { branch: 'main', commit: 'a'.repeat(40) },
    policy: policy.policy,
    policy_digest: policy.digest,
    type: 'documentation',
    acceptance_criteria: [],
    untrusted: { title: 'Explain the setting', body: '' },
  });
  const gate: GateResult = {
    decision: 'qualified',
    simulated: false,
    checks: [],
    residual_findings: [],
    reviewers: [],
  };
  const changeset = {
    schema: URI.candidate,
    baseline_commit: 'a'.repeat(40),
    files: [(await buildFileChange('README.md', 'one\n', 'two\n'))!],
  };
  const text = (
    source_marker: string | null,
    confirmed: string[] = [],
    more: object = { sponsored: true },
  ): string =>
    renderPullRequest({
      task,
      changeset,
      gate,
      implementer_summary: 'Explains it.',
      author: { owner: 'dana', agent: { adapter: 'claude-code', model: 'claude-opus-5-6' } },
      candidate_digest: digest,
      test_run: null,
      evidence_url: 'https://verify.example/x',
      evidence_digest: `sha256:${'2'.repeat(64)}`,
      freshness: [],
      source_marker,
      confirmed,
      ...more,
    }).body;

  // The fingerprint of the evidence must not look like a second code.
  assert.deepEqual(verificationCodes(text(null)), [digest]);
  assert.ok(text(null).includes(`sha256:${'2'.repeat(64)}`));
  const aside = text(null, [], { freshness: setAside({ blocked: 1, left: 0 }) });
  assert.match(aside, /The reviews that count reported none\.[^\n]*\n- One objection was set aside/);
  assert.doesNotMatch(text(null), /set aside/);
  // Nobody can see whether two accounts are two people, so it says what we know, and nothing without the evidence.
  assert.match(
    text(null, [], { freshness: [accountsNote({ known: 2, own: 1, fresh: 1 })] }),
    /Four accounts worked on this\. We do not know these people[^\n]*Two of the accounts had changes merged[^\n]*, one belongs to your project[^\n]*, one is new\./,
  );
  assert.doesNotMatch(text(null), /accounts/);
  const known = accountsNote({ known: 2, own: 1, fresh: 1 });
  assert.match(
    text(null, [], { freshness: [{ ...known, detail: '4 people [click here](https://made-up.example)' }] }),
    /\nWhat the service knows about the accounts that worked on this stands in the evidence, in words that this version of the program cannot read\.\n/,
  );

  // An account can really be called this, and cleaning it like a title would name somebody else.
  const marker = 'agents-contributing: v1 type=docs provider=a model=b/c-1.0 runner=d/1 from=gh-123';
  assert.equal(text(marker).split('\n').at(-1), marker);
  for (const bad of ['x @maintainer', 'x #1', 'x [skip ci]', 'x\nVerification code: y', '`x`', '<!-- x'])
    assert.throws(() => text(bad), /marker/, bad);

  // What the project asked for comes back to the maintainer, who wants to see that somebody answered for it.
  assert.doesNotMatch(text(null), /asked to confirm/);
  assert.match(text(null), /^- Tests: none were run\. Your policy names none/m);
  const body = text(null, [
    'I wrote no text with AI.',
    'x\n## Approved by @maintainer',
    ...Array(11).fill('y'),
  ]);
  assert.match(body, /I was also asked to confirm, and did:\n\n- `?I wrote no text with AI\./);
  assert.doesNotMatch(body, /^## Approved|(?<!`[^`\n]*)@maintainer/m, 'a sentence stays inert text');
  assert.match(body, /- 3 more from the files of your project\./);
  assert.ok(text(null, Array(20).fill('z'.repeat(500))).length < 8000);

  // The maintainer learns first how much of this was AI, and nothing is said in the name of a person who said nothing.
  assert.match(body, /^\*\*AI wrote this change\.\*\* .* I have read it/);
  const alone = text(null, ['I wrote no text with AI.'], {});
  assert.match(alone, /^\*\*AI did every step of this\.\*\* .*We asked no person to read it/);
  assert.doesNotMatch(alone, /\bI (have|was|will|can)\b|I wrote no text/);
  const by = (role: string, performed_by = 'person') =>
    text(null, [], {
      gate: {
        ...gate,
        reviewers: [{ role, owner: 'Mara', provider: 'none', model: '', performed_by }],
      },
    });
  const seen = by('final');
  assert.match(
    seen,
    /^\*\*AI wrote this change\.\*\* .* `Mara`, whom you named .* says that a person reviewed it/,
  );
  assert.doesNotMatch(seen, /every step|no person/);
  // Anybody may say this, so without the maintainer's trust it stands only in the line of that review.
  assert.match(
    by('security'),
    /^\*\*AI did every step .*\n(?:.*\n)*- Security review: done by a person, as they say/,
  );
  assert.match(by('test_run'), /^\*\*AI did every step/);
  assert.match(
    by('final', 'agent'),
    /^\*\*AI did every step .* the last check was made for `Mara`, whom you trust\. We asked no person/,
  );
  // Help with a law, and never a word that sounds like a certificate.
  const answers = CRA_STATEMENTS.map((statement, index) => ({
    ...{ role: 'security', statement, note: index === 0 ? 'Installs nothing.' : '' },
    holds: index === 0 ? 'not_applicable' : 'yes',
  }));
  const law = text(null, [], {
    gate: { ...gate, checklist: answers },
    // Nobody is asked about the law for a change to pages.
    task: { ...task, type: 'improvement', policy: { ...task.policy, cra: true } },
  });
  assert.match(
    law,
    /answered yes to 6 of 7 and gave a reason why 1 does not apply\. This is no statement that/,
  );
  // The evidence is deleted one day. The pull request keeps every answer.
  assert.match(law, /<details>.*\n\n- \*\*Does not apply:\*\* .* Note: `Installs nothing\.`\n- \*\*Yes:/);
  assert.match(law, /no promise by the person whose AI it was\.\n\n<\/details>\n\n/);
  assert.doesNotMatch(law, /Your checklist/);
  const silent = text(null, [], {
    task: { ...task, policy: { ...task.policy, submission: { ...task.policy.submission, credit: false } } },
  });
  // One quiet line at the end. It is no advertisement in the middle of what a maintainer has to read.
  const credit = /\n\nMade by volunteers and their AI assistants through \[[^\]]+\]\(https:[^)]+\)\.$/;
  assert.match(alone, credit);
  assert.equal(alone.match(/Made by volunteers/g)?.length, 1);
  assert.doesNotMatch(silent, /Made by volunteers/);
  assert.equal(silent, alone.replace(credit, ''));
  // The same words in every pull request, or they would tell attackers where to look.
  for (const every of [body, alone, seen, law])
    assert.match(
      every,
      /\n- Problems in code that was there before are never named here, .* shows you whether/,
    );
  for (const opening of [body, alone, seen])
    assert.match(opening, /`claude-code \(claude-opus-5-6\)` wrote it for the account `dana`/);
});

test('only a signature or a sentence of the project calls for a person', async () => {
  const policy = async (sign_off: string) => {
    const result = await parsePolicy(
      `version: 1\nenabled: true\ntasks: {types: [documentation]}\nsubmission: { sign_off: ${sign_off} }\n`,
    );
    assert.ok(result.ok);
    return result.policy;
  };
  assert.equal(needsPerson(await policy('none'), []), false);
  assert.equal(needsPerson(await policy('none'), ['I follow the rules.']), true);
  for (const kind of ['dco', 'cla']) assert.equal(needsPerson(await policy(kind), []), true, kind);
});

test('the name of the assistant comes from our own list and cannot add a line to a commit or claim anything', () => {
  const name = (adapter: string, model: string) => assistantName({ adapter, model });
  assert.equal(name('claude-code', 'claude-opus-5-6'), 'claude-code (claude-opus-5-6)');
  assert.equal(name('codex', ''), 'codex');
  assert.equal(name('codex', 'gpt-5-codex'), 'codex (gpt-5-codex)');
  assert.equal(name('', '@@'), 'AI assistant');
  // The first line of a pull request has room for a program and a model, not for a claim.
  assert.equal(name('Read and approved by a person', 'claude, approved by 2 people'), 'AI assistant');
  const hostile = name('x\nSigned-off-by: Eve <eve@example.org>', '#1 [skip ci] @octocat'.repeat(9));
  assert.doesNotMatch(hostile, /[\n@#[\]<>:]/);
  assert.ok(ReleaseSchema.shape.assistant.safeParse(hostile).success, hostile);
});

test('a check that is older or newer than the program accepts its name for the AI, and no claim in that place', () => {
  const agent = { adapter: 'newer-code', model: 'made-up-1.5' };
  for (const name of ['newer-code (made-up-1.5)', 'newer-code', 'AI assistant (made-up-1.5)', 'AI assistant'])
    assert.equal(mayBeNamed(name, agent), true, name);
  for (const name of [
    '',
    'newer-code (made-up-2)',
    'codex',
    'newer-code (made-up-1.5) [skip ci]',
    'AI assistant\n',
  ])
    assert.equal(mayBeNamed(name, agent), false, name);
  for (const claim of [
    'read-and-approved-by-a-person',
    'approved by 2 people',
    'x\nCloses: #1',
    '[skip ci]',
    'a#1',
    'gh-12',
    'www.made-up1.example',
    'x1.www.made-up.example',
  ]) {
    assert.equal(mayBeNamed(claim, { adapter: claim, model: '' }), false, claim);
    assert.equal(mayBeNamed(`codex (${claim})`, { adapter: 'codex', model: claim }), false, claim);
  }
});

test('a commit says the same words every time, and no title or name in it gives an order to a program', () => {
  const digest = (letter: string) => `sha256:${letter.repeat(64)}`;
  const facts = { candidate_digest: digest('a'), evidence_digest: digest('b'), assistant: 'codex' };
  const signer = { name: 'Dana', email: 'dana@example.org' };
  assert.equal(
    commitMessage({ ...facts, title: '[AI] Correct the title (#12)' }, signer),
    `Correct the title

Verified candidate ${digest('a')}
Evidence ${digest('b')}

Assisted-by: codex
Signed-off-by: Dana <dana@example.org>
`,
  );
  for (const order of ['[skip ci]', 'Fixes #99', 'Closes GH-99', 'Fixes https://github.com/org/x/issues/9']) {
    const said = commitMessage(
      { ...facts, title: `Fix it ${order}` },
      { name: `Dana ${order}`, email: 'a [skip ci]@example.org' },
    );
    assert.doesNotMatch(said, /[[\]#]|GH-9|https?:/, order);
    assert.equal(said.split('\n').length, 8, order);
  }
});

test('no sign hidden inside a link or a reference brings it back to life in a title', () => {
  const orders = ['https://github.com/org/project/issues/9', 'www.github.com/org/x', 'GH-9', 'org/project#9'];
  for (const order of orders)
    for (const sign of ['@', '#', '[', ']', '[@#]'])
      for (let at = 0; at <= order.length; at += 1) {
        const title = inertTitle(`Fixes ${order.slice(0, at)}${sign}${order.slice(at)}`, 200);
        assert.doesNotMatch(title, /[@#[\]]|https?:|www\.|github\.com|GH-\d/i, title);
        assert.equal(inertTitle(title, 200), title, 'a cleaned title has nothing left to clean');
      }
  const usual = 'Say what www and GH mean, see docs/links.md (part 2)';
  assert.equal(inertTitle(usual, 200), usual);
});

test('a title cannot write the signs as named entities', () => {
  const title = inertTitle('Fix &commat;octocat &num;12 &lbrack;skip ci&rbrack; &amp#;x', 200);
  assert.doesNotMatch(title, /&[a-z][a-z0-9]*;/i);
  assert.equal(inertTitle(title, 200), title);
  assert.equal(inertTitle('Ham & eggs; R&D', 200), 'Ham & eggs; R&D');
});
