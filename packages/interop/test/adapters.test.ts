import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PRODUCT, protectedBy } from '@invitedhands/protocol';
import { agentsContributing } from '../src/adapters/agents-contributing.ts';
import { aiPolicy } from '../src/adapters/ai-policy.ts';
import { antipode } from '../src/adapters/antipode.ts';
import { barnraise } from '../src/adapters/barnraise.ts';
import { bernstein } from '../src/adapters/bernstein.ts';
import { vouch } from '../src/adapters/vouch.ts';
import { FakePublicIssues } from '../src/fake.ts';
import { type Interpretation, PortCache, type PublicIssue, type SourceAdapter } from '../src/index.ts';
import { files, fixture, NOW, repo } from './helpers.ts';

const read = (adapter: SourceAdapter, path: string, text: string, topics?: string[]): Interpretation =>
  adapter.interpretRepository(files({ [path]: text }), repo(topics ? { topics } : {}));

type Kind = Interpretation['kind'];
function as<K extends Kind>(result: Interpretation, kind: K): Extract<Interpretation, { kind: K }> {
  assert.equal(result.kind, kind, JSON.stringify(result));
  return result as Extract<Interpretation, { kind: K }>;
}

const AGENTS = 'AGENTS-CONTRIBUTING.md';
/** Constructed from the published format. */
const agentsFile = (help: string, limits = '3, 2, 24', extra = ''): string => {
  const [open, week, cooldown] = limits.split(', ');
  return `---\nversion: 1\n${help}\nlimits:\n  max_open_agent_contributions: ${open}\n  max_per_contributor_per_week: ${week}\n  cooldown_hours: ${cooldown}\n${extra}---\n\n# Notes\n`;
};
const DOCS = 'help_docs:\n  enabled: true\n  scope: label:agents:docs-wanted\n  output: pr';

test("agents-contributing: the project's own real file limits us, and says that it invites others", () => {
  const result = as(read(agentsContributing, AGENTS, fixture('agents-contributing/own.md')), 'restricts');
  assert.match(result.invites ?? '', /invites agents that work in the way of that format/);
  // help_docs and help_tests are explicitly off there, so help_pr, "a fix or feature", may not smuggle them in.
  assert.deepEqual(result.limits.types, ['bugfix', 'improvement']);
  assert.equal(result.limits.max_diff_lines, 300);
  const covers = (path: string): boolean => protectedBy(result.limits.protected_paths ?? [], path) !== null;
  for (const path of ['.github/workflows/ci.yml', 'package.json']) assert.ok(covers(path), path);
});

test('agents-contributing: the real unmodified template enables nothing that we offer, so it refuses', () => {
  const result = as(read(agentsContributing, AGENTS, fixture('agents-contributing/template.md')), 'forbids');
  assert.match(result.reason, /Enable help_docs/);
});

test('agents-contributing: a size above our own ceiling does not raise it', () => {
  const result = as(
    read(agentsContributing, AGENTS, agentsFile(`${DOCS}\n  max_diff_lines: 5000`)),
    'restricts',
  );
  assert.equal(result.limits.max_diff_lines, 1000);
});

test('agents-contributing: of two kinds of help, the stricter rule counts for both', () => {
  const tests = `help_tests:
  enabled: true
  scope: label:agents:tests-wanted
  output: pr
  forbidden_paths: [vendor/]
  limits: {max_open_agent_contributions: 1, max_per_contributor_per_week: 5, cooldown_hours: 2}`;
  const result = as(
    read(agentsContributing, AGENTS, agentsFile(`${DOCS}\n${tests}`, '3, 2, 24')),
    'restricts',
  );
  assert.deepEqual(result.limits.types, ['documentation', 'tests']);
  assert.equal(result.limits.max_active, 1);
  assert.ok(protectedBy(result.limits.protected_paths ?? [], 'vendor/a.js'));
  const pace = result.conditions.find(({ kind }) => kind === 'pace');
  assert.deepEqual(pace, { kind: 'pace', max_per_week: 2, cooldown_hours: 24 });
});

test('agents-contributing: the assistants that a project wants, or does not want, become a condition', () => {
  const asked = (extra: string) =>
    as(read(agentsContributing, AGENTS, agentsFile(DOCS, undefined, extra)), 'restricts').conditions.find(
      ({ kind }) => kind === 'provider',
    );
  assert.deepEqual(asked('providers: { allow: [Anthropic], deny: [OpenAI] }\n'), {
    ...{ kind: 'provider', allow: ['anthropic'], deny: ['openai'] },
  });
  assert.deepEqual(asked('providers: { deny: [OpenAI] }\n'), {
    ...{ kind: 'provider', allow: null, deny: ['openai'] },
  });
  assert.equal(asked(''), undefined);
});

const REVIEW = 'help_review:\n  enabled: true\n  scope: label:agents:review-wanted\n  output: review';

test('agents-contributing: an invitation to post reviews is none to open pull requests', () => {
  const both = as(read(agentsContributing, AGENTS, agentsFile(`${DOCS}\n${REVIEW}`)), 'restricts');
  assert.deepEqual(both.limits.types, ['documentation']);
  const alone = as(read(agentsContributing, AGENTS, agentsFile(REVIEW)), 'forbids');
  assert.match(alone.reason, /not for pull requests.*checks section in \.github\/ai-contributions\.yml/);
});

test("agents-contributing: a help type's own limits replace the shared ones, and the strictest used one counts", () => {
  const tests =
    'help_tests:\n  enabled: true\n  scope: path:test/\n  output: pr\n  limits:\n    cooldown_hours: 72';
  const result = as(read(agentsContributing, AGENTS, agentsFile(`${DOCS}\n${tests}`)), 'restricts');
  assert.deepEqual(
    result.conditions.find((entry) => entry.kind === 'pace'),
    { kind: 'pace', max_per_week: 2, cooldown_hours: 72 },
  );
});

test('agents-contributing: unknown versions, broken files and unsafe paths refuse', () => {
  const bad: [string, string][] = [
    ['unknown version', agentsFile(DOCS).replace('version: 1', 'version: 2')],
    ['no version', agentsFile(DOCS).replace('version: 1\n', '')],
    ['no front matter', '# Agents welcome\n'],
    ['unclosed front matter', '---\nversion: 1\n'],
    ['help map', agentsFile(`help:\n  docs: true\n${DOCS}`)],
    ['no limits', `---\nversion: 1\n${DOCS}\n---\n`],
    ['negative limit', agentsFile(DOCS, '-1, 1, 1')],
    ['enabled as text', agentsFile(DOCS.replace('true', '"yes"'))],
    ['scope missing', agentsFile(DOCS.replace(/\n {2}scope:.*/, ''))],
    ['duplicate key', agentsFile(`${DOCS}\n${DOCS}`)],
    ['parent path', agentsFile(DOCS, '3, 2, 24', 'forbidden_paths: ["../secrets"]\n')],
    ['negated path', agentsFile(DOCS, '3, 2, 24', 'forbidden_paths: ["!src"]\n')],
    ['providers as list', agentsFile(DOCS, '3, 2, 24', 'providers: [anthropic]\n')],
    ['scope outside of the project', agentsFile(DOCS.replace(/scope:.*/, 'scope: path:../docs'))],
    ['scope with brackets', agentsFile(DOCS.replace(/scope:.*/, 'scope: "path:docs/[ab]/"'))],
  ];
  for (const [name, text] of bad) {
    const result = read(agentsContributing, AGENTS, text);
    assert.equal(result.kind, 'forbids', name);
  }
  // Next to another kind of help that is fine as well. Otherwise people read that only one of them is left.
  const [, unsafe] = bad.at(-1)!;
  const beside = unsafe.replace('help_docs:', `${DOCS.replace('docs:', 'tests:')}\nhelp_docs:`);
  assert.match(as(read(agentsContributing, AGENTS, beside), 'forbids').reason, /help_docs has a path scope/);
});

test('agents-contributing: whoever wants comments gets no pull requests', () => {
  const comments = DOCS.replace('output: pr', 'output: comment');
  as(read(agentsContributing, AGENTS, agentsFile(comments)), 'forbids');
  const tests = DOCS.replace('docs:', 'tests:');
  const both = as(read(agentsContributing, AGENTS, agentsFile(`${comments}\n${tests}`)), 'restricts');
  assert.deepEqual(both.limits.types, ['tests']);
});

test('agents-contributing: a forbidden path covers in our format exactly what their runner forbids', () => {
  // Their runner: src/runner/policy.ts, checkChange. Copied as a rule, not as code.
  const theirs = (entry: string, path: string): boolean =>
    path === entry || path.startsWith(entry.endsWith('/') ? entry : `${entry}/`);
  const paths = ['test', 'test/a.ts', 'packages/a/test/b.ts', 'testing/c.ts', 'src/auth', 'src/auth/d.ts'];
  for (const entry of ['test', 'test/', 'src/auth', 'src/auth/', 'src/auth/d.ts', 'packages']) {
    const file = agentsFile(DOCS, '3, 2, 24', `forbidden_paths: [${entry}]\n`);
    const { limits } = as(read(agentsContributing, AGENTS, file), 'restricts');
    for (const path of paths) {
      // A file with the name of a forbidden folder is the one difference, and there we are stricter.
      if (`${path}/` === entry) continue;
      assert.equal(
        protectedBy(limits.protected_paths ?? [], path) !== null,
        theirs(entry, path),
        `${entry} ${path}`,
      );
    }
  }
  // Wildcards mean nothing to their runner, but the maintainer clearly meant something. We take the wide reading.
  const wide = as(
    read(agentsContributing, AGENTS, agentsFile(DOCS, '3, 2, 24', "forbidden_paths: ['*.sql']\n")),
    'restricts',
  );
  assert.ok(protectedBy(wide.limits.protected_paths ?? [], 'db/deep/1.sql'));
});

test('agents-contributing: a limit of 0 accepts nothing', () => {
  as(read(agentsContributing, AGENTS, agentsFile(DOCS, '0, 1, 1')), 'forbids');
  as(read(agentsContributing, AGENTS, agentsFile(DOCS, '1, 0, 1')), 'forbids');
});

test("agents-contributing: a runner's own repository is never a target", () => {
  as(read(agentsContributing, AGENTS, agentsFile(DOCS), ['agents-contributing-runner']), 'forbids');
});

const policyFile = (name: string): Interpretation =>
  read(aiPolicy, 'ai-policy.yaml', fixture(`ai-policy/${name}.yaml`));

test('ai-policy: each real example is read as a ban or as a set of limits', () => {
  const bans: Record<string, RegExp> = {
    'ai-disallowed': /autonomousAgents|AI-written/,
    'ai-disclosed': /autonomousAgents\.allowed: false/,
    'human-copyright': /autonomousAgents\.allowed: false/,
    'human-responsible': /autonomousAgents|disclos/,
    'human-voice': /AI-written pull-request-descriptions/,
    own: /autonomousAgents\.allowed: false/,
    'research-only': /autonomousAgents|AI-written/,
  };
  for (const [name, reason] of Object.entries(bans))
    assert.match(as(policyFile(name), 'forbids').reason, reason, name);
  const allowed = as(policyFile('ai-allowed'), 'restricts');
  assert.deepEqual([allowed.limits, allowed.conditions], [{}, []]);
  // It refers to the project's rules, which nobody here has read, so a person confirms that.
  const neutral = as(policyFile('neutral'), 'restricts');
  assert.deepEqual(neutral.limits, {});
  assert.deepEqual(
    neutral.conditions.map(({ kind }) => kind),
    ['sponsor_confirms'],
  );
});

/** Constructed variations on the published fields. */
const ai = (text: string): Interpretation => read(aiPolicy, 'ai-policy.yaml', `version: 1\n${text}\n`);
const OPEN = 'defaults: { stance: generated }\nautonomousAgents: { allowed: true }';

test('ai-policy: an actor exception for this tool lifts or adds the ban on autonomous agents', () => {
  const closed = 'defaults: { stance: generated }\nautonomousAgents: { allowed: false }';
  const entry = (value: boolean) =>
    `actorExceptions:\n  - actor: ${PRODUCT.slug}\n    autonomousAgentsAllowed: ${value}`;
  as(ai(closed), 'forbids');
  as(ai(`${closed}\n${entry(true)}`), 'restricts');
  as(ai(`${OPEN}\n${entry(false)}`), 'forbids');
  as(ai(`${closed}\nactorExceptions: [{ actor: other-bot, autonomousAgentsAllowed: true }]`), 'forbids');
  // Two entries for us, whichever comes first: a no counts.
  const twice = (...values: boolean[]) =>
    `actorExceptions: [${values.map((value) => `{ actor: ${PRODUCT.slug}, autonomousAgentsAllowed: ${value} }`).join()}]`;
  for (const start of [closed, OPEN])
    for (const said of [twice(true, false), twice(false, true)]) as(ai(`${start}\n${said}`), 'forbids');
  as(ai(`${closed}\n${twice(true, true)}`), 'restricts');
});

test('ai-policy: agreement in advance refuses, unless an accepted issue is that agreement', () => {
  const gate = (basis: string) => `${OPEN}\npriorArrangement: { appliesTo: [agent-submissions]${basis} }`;
  as(ai(gate('')), 'forbids');
  as(ai(gate(', basis: discussion')), 'forbids');
  as(ai(gate(', basis: accepted-issue')), 'restricts');
  as(ai(`${OPEN}\npriorArrangement: { appliesTo: [] }`), 'restricts');
});

test('ai-policy: a rule for newcomers refuses and says why, because nobody here knows who is new', () => {
  for (const stance of ['disallowed', 'assisted']) {
    const { reason } = as(ai(`${OPEN}\nnewContributors: { stance: ${stance} }`), 'forbids');
    assert.match(reason, /newContributors\.stance.*cannot see who is new/);
  }
  as(ai(`${OPEN}\nnewContributors: { issuesHumanOnly: false }`), 'restricts');
});

test('ai-policy: rules for one kind of content remove only the task types that contain it', () => {
  const onlyDocs = as(
    ai(`${OPEN}\nassertions: [{ scope: code, stance: disallowed }, { scope: tests, stance: assisted }]`),
    'restricts',
  );
  assert.deepEqual(onlyDocs.limits.types, ['documentation']);
  // A bug fix carries a test, so a ban on AI-written tests also rules out bug fixes.
  const noTests = as(ai(`${OPEN}\nassertions: [{ scope: tests, stance: disallowed }]`), 'restricts');
  assert.deepEqual(noTests.limits.types, ['documentation']);
});

test('ai-policy: a scope inherits every default that it does not set', () => {
  const text =
    'defaults: { stance: generated, disclosure: prohibited }\nassertions: [{ scope: code, stance: generated }]';
  assert.match(as(ai(text), 'forbids').reason, /forbids disclosing/);
});

test('ai-policy: an undecided question without an answer is not permission', () => {
  as(ai('undecided: [defaults.stance]'), 'forbids');
  as(ai('defaults: { stance: generated }\nundecided: [autonomousAgents]'), 'forbids');
  const interim = as(ai(`${OPEN}\nundecided: [defaults.stance]`), 'restricts');
  assert.equal(interim.conditions[0]?.kind, 'sponsor_confirms', 'a person must read the open question');
});

test('ai-policy: what software cannot prove must be confirmed by the person who submits', () => {
  const text = `${OPEN.replace('generated }', 'generated, requirements: [ci-green, reproduced, tests-pass] }')}\nsignoff: dco\nnewContributors: { issuesHumanOnly: true }`;
  const result = as(ai(text), 'restricts');
  const statements = result.conditions.flatMap((entry) =>
    entry.kind === 'sponsor_confirms' ? [entry.statement] : [],
  );
  assert.equal(statements.length, 3);
  assert.ok(statements.includes('I have reproduced the reported problem myself.'));
  assert.equal(result.limits.sign_off, 'dco');
  assert.ok(result.limits.excluded_labels?.includes('good first issue'));
});

test('ai-policy: with two files, only what both of them accept is left', () => {
  const without = (...scopes: string[]): string =>
    `version: 1\n${OPEN}\nassertions: [${scopes.map((scope) => `{ scope: ${scope}, stance: disallowed }`).join(', ')}]\n`;
  const both = (first: string, second: string): Interpretation =>
    aiPolicy.interpretRepository(
      files({ 'ai-policy.yaml': first, '.well-known/ai-policy.yaml': second }),
      repo(),
    );
  assert.deepEqual(as(both(without('code'), without('docs')), 'restricts').limits.types, ['tests']);
  assert.match(
    as(both(without('code', 'tests'), without('docs')), 'forbids').reason,
    /leave no accepted task/,
  );
});

test('ai-policy: two files that ask for different signatures stop the work', () => {
  const both = (first: string, second: string): Interpretation =>
    aiPolicy.interpretRepository(
      files({
        'ai-policy.yaml': `version: 1\n${OPEN}\nsignoff: ${first}\n`,
        '.well-known/ai-policy.yml': `version: 1\n${OPEN}\nsignoff: ${second}\n`,
      }),
      repo(),
    );
  assert.match(
    as(both('dco', 'cla'), 'forbids').reason,
    /^\.well-known\/ai-policy\.yml asks for a different sign-off/,
  );
  assert.equal(as(both('dco', 'dco'), 'restricts').limits.sign_off, 'dco');
  assert.equal(as(both('none', 'cla'), 'restricts').limits.sign_off, 'cla');
});

const confirmed = (text: string, guidelines: string[] = []): string[] => {
  const facts = { ...repo({ policy_text: 'version: 1' }), guidelines };
  const found = aiPolicy.interpretRepository(files({ 'ai-policy.yaml': `version: 1\n${text}\n` }), facts);
  return as(found, 'restricts').conditions.flatMap((entry) =>
    entry.kind === 'sponsor_confirms' ? [entry.statement] : [],
  );
};

test('ai-policy: a project that wants the submitter to have read the change gets a person, also where agents may act alone', () => {
  const wants = 'stance: generated, humanReview: required';
  for (const rest of [
    'autonomousAgents: { allowed: true }',
    `actorExceptions: [{ actor: ${PRODUCT.slug}, autonomousAgentsAllowed: true }]`,
    '',
  ])
    assert.match(
      confirmed(`defaults: { ${wants} }\n${rest}`).join(),
      /personally reviewed, understood and tested/,
    );
  // Its own field for one kind of content replaces the usual one.
  const onlyCode = as(ai(`${OPEN}\nassertions: [{ scope: code, ${wants} }]`), 'restricts').conditions;
  assert.deepEqual(
    onlyCode.flatMap((entry) => (entry.kind === 'sponsor_confirms' ? entry.types : [])),
    ['bugfix', 'improvement'],
  );
  assert.deepEqual(confirmed('defaults: { stance: generated, humanReview: none }'), []);
});

test('ai-policy: whoever has to answer for a change says so, unless the file lets agents act alone', () => {
  const answers = 'defaults: { stance: generated, accountability: contributor }';
  assert.match(confirmed(answers).join(), /^I answer for all of this change/);
  assert.deepEqual(confirmed(`${answers}\nautonomousAgents: { allowed: true }`), []);
});

test('ai-policy: when the file is silent about agents that act alone, its statement decides', () => {
  const silent = (statement: string): string => `defaults: { stance: generated }\nstatement: ${statement}`;
  const read = [/I have read ai-policy\.yaml and the project's AI policy/];
  const asks = (text: string, guidelines: string[] = []): boolean =>
    confirmed(text, guidelines).some((sentence) => read[0]!.test(sentence));
  assert.equal(asks(silent('docs/ai.md')), true);
  assert.equal(asks(silent('https://example.org/ai')), true);
  assert.equal(
    asks(silent('docs/ai.md'), ['CONTRIBUTING.md']),
    true,
    'another file says nothing about this one',
  );
  assert.equal(asks(silent('./docs/ai.md#agents'), ['docs/ai.md']), false, 'the assistants get its text');
  assert.equal(asks(`${silent('docs/ai.md')}\nautonomousAgents: { allowed: true }`), false);
  assert.equal(asks('defaults: { stance: generated }'), false, 'there is nothing to read');
});

test('ai-policy: whatever only a person can understand is read by a person', () => {
  const reads = /I have read ai-policy\.yaml and the project's AI policy/;
  const form = /discloses AI use in the form that ai-policy\.yaml asks for/;
  const noted = OPEN.replace('allowed: true', 'allowed: true, notes: only on weekdays');
  const disclosed = OPEN.replace('generated }', 'generated, disclosure: required }');
  for (const [text, sentence] of [
    [`${OPEN}\nexceptions: true`, reads],
    [noted, reads],
    // It says nothing at all about code.
    ['autonomousAgents: { allowed: true }', reads],
    [`${disclosed}\ndisclosureFormat: { trailer: Assisted-by }`, form],
  ] as const)
    assert.match(confirmed(text).join('\n'), sentence, text);
  // Without any of that nobody is asked.
  for (const text of [OPEN, disclosed, `${OPEN}\ndisclosureFormat: { trailer: Assisted-by }`])
    assert.deepEqual(confirmed(text), [], text);
});

test('ai-policy: model limits, unknown fields, contradictions and broken files refuse', () => {
  const bad = [
    `${OPEN}\nmodels: { policy: { openness: { weights: available } } }`,
    `${OPEN}\nbanned: true`,
    `summary: permissive\ndefaults: { stance: disallowed }\nautonomousAgents: { allowed: true }`,
    `summary: neutral\n${OPEN}`,
    'summary: neutral\nnewContributors: { issuesHumanOnly: true }',
    'defaults: { stance: maybe }',
    'defaults: [',
  ];
  for (const text of bad) as(ai(text), 'forbids');
  as(read(aiPolicy, 'ai-policy.yaml', 'version: 2\ndefaults: { stance: generated }\n'), 'forbids');
});

test('ai-policy: when two files exist, both must be satisfied', () => {
  const both = files({
    'ai-policy.yaml': `version: 1\n${OPEN}\n`,
    '.well-known/ai-policy.yml': fixture('ai-policy/ai-disallowed.yaml'),
  });
  as(aiPolicy.interpretRepository(both, repo()), 'forbids');
});

test('ai-policy: a prose policy is handed to a person and never read as permission', () => {
  const result = as(read(aiPolicy, 'AI_POLICY.md', 'AI contributions are warmly welcome.'), 'restricts');
  assert.deepEqual(result.limits, {});
  assert.deepEqual(result.conditions, [
    {
      kind: 'sponsor_confirms',
      types: ['bugfix', 'tests', 'documentation', 'improvement'],
      statement: 'I have read AI_POLICY.md in the project and this change follows it.',
    },
  ]);
});

test('ai-policy: a prose policy that our own file names goes to the assistants, and no person has to confirm it', () => {
  const both = files({ 'AI_POLICY.md': 'Be kind.', '.github/AI_POLICY.md': 'Ask first.' });
  const statements = (guidelines: string[]): string[] =>
    as(aiPolicy.interpretRepository(both, { ...repo(), guidelines }), 'restricts').conditions.flatMap(
      (entry) => (entry.kind === 'sponsor_confirms' ? [entry.statement] : []),
    );
  assert.equal(statements([]).length, 2);
  assert.equal(statements(['docs/AI_POLICY.md', 'ai_policy.md']).length, 2, 'only the exact name counts');
  assert.match(
    statements(['AI_POLICY.md']).join(),
    /^I have read \.github\/AI_POLICY\.md in the project[^,]*$/,
  );
  assert.deepEqual(statements(['.github/AI_POLICY.md', 'CONTRIBUTING.md', 'AI_POLICY.md']), []);
});

test('ai-policy: rules for software that ask for a person keep asking, also when our own file names them', () => {
  const asking = files({
    'ai-policy.yaml': `version: 1\n${OPEN.replace('generated }', 'generated, requirements: [reproduced] }')}\n`,
  });
  const named = { ...repo(), guidelines: ['ai-policy.yaml', 'AI_POLICY.md'] };
  assert.ok(
    as(aiPolicy.interpretRepository(asking, named), 'restricts').conditions.some(
      (entry) => entry.kind === 'sponsor_confirms' && /reproduced/.test(entry.statement),
    ),
  );
});

/** Some editors on Windows put an invisible sign at the beginning of a file, and end its lines in another way. */
test('a file that was written on Windows says the same', () => {
  for (const [adapter, path, name] of [
    [agentsContributing, AGENTS, 'agents-contributing/own.md'],
    [aiPolicy, 'ai-policy.yaml', 'ai-policy/own.yaml'],
    [barnraise, '.github/barnraise.yml', 'barnraise/documented.yml'],
    [bernstein, '.bernstein/volunteer.json', 'bernstein/volunteer.json'],
    [vouch, 'VOUCHED.td', 'vouch/example.td'],
  ] as const) {
    const text = fixture(name);
    const windows = `\ufeff${text.replaceAll('\n', '\r\n')}`;
    assert.deepEqual(read(adapter, path, windows), read(adapter, path, text), name);
  }
});

test('vouch: the real example yields its trusted and blocked people in lower case', () => {
  const result = as(read(vouch, 'VOUCHED.td', fixture('vouch/example.td')), 'restricts');
  assert.deepEqual(result.conditions, [
    { kind: 'contributor', denied: ['badguy', 'slopmaster3000'], vouched: ['mitchellh'] },
  ]);
});

test('vouch: people on other platforms are not confused with GitHub accounts, and broken lines refuse', () => {
  const list = 'GitHub:Octocat\r\ngitlab:mallory\n-gitlab:octocat reason\n';
  const result = as(read(vouch, '.github/VOUCHED.td', list), 'restricts');
  assert.deepEqual(result.conditions, [{ kind: 'contributor', denied: [], vouched: ['octocat'] }]);
  for (const text of ['-@mallory\n', 'a:b:c\n', '<<<<<<< HEAD\n', '\u0000unreadable'])
    as(read(vouch, 'VOUCHED.td', text), 'forbids');
});

test("bernstein: the project's real manifest invites its own volunteers only and narrows the paths", () => {
  const path = '.bernstein/volunteer.json';
  const result = as(read(bernstein, path, fixture('bernstein/volunteer.json')), 'restricts');
  assert.match(result.invites ?? '', /own signed receipt/);
  assert.deepEqual(result.limits, { allowed_paths: ['src/**', 'tests/**', 'docs/**'] });
});

test('bernstein: a paused, unknown or ambiguous manifest refuses', () => {
  const path = '.bernstein/volunteer.json';
  const real = fixture('bernstein/volunteer.json');
  const bad = [
    real.replace('"local_ok": false', '"status": "paused"'),
    real.replace('"version": 1', '"version": 2'),
    real.replace('"version": 1', '"version": 1, "status": "paused", "status": "active"'),
    real.replace('"container"', '"none"'),
    real.slice(0, 80),
  ];
  for (const text of bad) {
    assert.notEqual(text, real);
    as(read(bernstein, path, text), 'forbids');
  }
});

test('barnraise: the documented settings show its platform and its limit on open pull requests', () => {
  const result = as(
    read(barnraise, '.github/barnraise.yml', fixture('barnraise/documented.yml')),
    'restricts',
  );
  assert.match(result.invites ?? '', /hands out its tasks itself/);
  assert.deepEqual(result.limits, { max_active: 3 });
});

async function leads(items: PublicIssue[]) {
  const port = new FakePublicIssues();
  port.issues.set('eliorpom-cmd/antipode', { items, complete: true });
  return (await antipode.listLeads?.(new PortCache(port).at(NOW))) ?? [];
}

/** Constructed. */
const request = (extra: Partial<PublicIssue> & { repository?: string; text?: string } = {}): PublicIssue => {
  const { repository = 'octo-org/example', text = '', ...rest } = extra;
  return {
    number: 50,
    title: '[request] Something',
    body: `### Repository\n\n${repository}\n\n### Goal\n\n${text}\n`,
    author: 'octo-org',
    labels: ['open'],
    updated_at: NOW,
    ...rest,
  };
};

test('antipode: hostile requests cannot choose a URL, a second repository or a state', async () => {
  const hostile = [
    request({ repository: 'https://evil.example/x/y' }),
    request({ repository: 'octo-org/../evil' }),
    request({ repository: 'octo-org/..' }),
    request({ labels: ['please-open'] }),
    request({ labels: ['open', 'flagged'] }),
    request({ body: 'no form at all' }),
    request({ text: '### Repository\n\nvictim/project', title: '[request] <img> @everyone `x`' }),
  ];
  const result = await leads(hostile);
  assert.equal(result.length, 1);
  assert.equal(result[0]!.project, 'octo-org/example');
  assert.equal(result[0]!.url, 'https://github.com/eliorpom-cmd/antipode/issues/50');
  assert.equal(result[0]!.title, 'img everyone x');
});

test('ai-policy: a neutral file that refers to a statement asks the person to read it', () => {
  const read = /I have read ai-policy\.yaml and the project's AI policy/;
  for (const statement of ['CONTRIBUTING.md', 'https://example.org/ai']) {
    const found = confirmed(`summary: neutral\nstatement: ${statement}`);
    assert.equal(found.length, 1, statement);
    assert.match(found[0]!, read);
  }
  assert.match(confirmed('summary: neutral\nexceptions: true').join(), read);
  assert.deepEqual(confirmed('summary: neutral'), []);
  assert.deepEqual(confirmed('summary: neutral\nstatement: CONTRIBUTING.md', ['CONTRIBUTING.md']), []);
});

test('barnraise: the limit is read as the whole number, or not at all', () => {
  const of = (value: string) => read(barnraise, '.github/barnraise.yml', `max_open_prs: ${value}\n`);
  for (const [value, cap] of [
    ['0000001', 1],
    ['"25" # per week', 25],
  ] as const)
    assert.deepEqual((of(value) as { limits: object }).limits, { max_active: cap }, value);
  for (const value of ['1000000', '12abc', '1_000']) assert.equal(of(value).kind, 'forbids', value);
});
