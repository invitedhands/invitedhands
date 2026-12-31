import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkPath,
  checkRequested,
  digestOf,
  matchesAny,
  type Policy,
  PolicySchema,
  PRODUCT,
  parsePolicy,
  protectedBy,
  sha256,
  TASK_TYPES,
} from '@invitedhands/protocol';
import { plainInvitation } from '../examples/plain-invitation.ts';
import { type ContributionFacts, conditionProblems } from '../src/conditions.ts';
import { asPolicyResult, type Condition, type Consent, type Limits, resolveConsent } from '../src/index.ts';
import { intersectGlobs, tighten } from '../src/limits.ts';
import { ADAPTERS } from '../src/registry.ts';
import { files, fixture, HOUR, issue, NATIVE, NOW, native, repo } from './helpers.ts';

const AGENTS = 'AGENTS-CONTRIBUTING.md';
/** Constructed: an owner who invites agents to documentation issues. */
const INVITE = `---
version: 1
help_docs:
  enabled: true
  scope: label:agents:docs-wanted
  output: pr
  max_diff_lines: 120
limits:
  max_open_agent_contributions: 2
  max_per_contributor_per_week: 1
  cooldown_hours: 24
forbidden_paths: [.github/, legal/]
---
`;

async function resolve(present: Record<string, string>, policy: string | null = null) {
  const [facts, result] = await native(policy);
  return resolveConsent(files(present), facts, result);
}

function as<S extends Consent['status']>(consent: Consent, status: S): Extract<Consent, { status: S }> {
  assert.equal(consent.status, status, JSON.stringify(consent));
  return consent as Extract<Consent, { status: S }>;
}

test('our own policy alone passes through unchanged, with its digest and origin', async () => {
  const consent = as(await resolve({}, NATIVE), 'authorized');
  const parsed = await parsePolicy(NATIVE);
  assert.ok(parsed.ok);
  assert.equal(consent.digest, parsed.digest);
  assert.deepEqual(consent.policy, parsed.policy);
  assert.equal(consent.origin.source, PRODUCT.slug);
  assert.equal(consent.origin.authorization.digest, await sha256(NATIVE));
  assert.deepEqual(consent.conditions, []);
});

test('no policy anywhere is no permission', async () => {
  const consent = as(await resolve({}), 'none');
  assert.equal(asPolicyResult(consent).ok, false);
});

test('every kind of ban overrides our own enabled policy', async () => {
  const bans: Record<string, Record<string, string>> = {
    'AI not accepted': { 'ai-policy.yaml': fixture('ai-policy/ai-disallowed.yaml') },
    'no autonomous agents': { 'ai-policy.yml': fixture('ai-policy/ai-disclosed.yaml') },
    'agents switched off': { [AGENTS]: fixture('agents-contributing/template.md') },
    'paused elsewhere': {
      '.bernstein/volunteer.json': fixture('bernstein/volunteer.json').replace(
        '"local_ok": false',
        '"status": "paused"',
      ),
    },
    'broken vouch list': { 'VOUCHED.td': '<<<<<<< HEAD\n' },
    'broken AI policy': { 'ai-policy.yaml': 'version: [' },
    'unreadable file': { '.github/VOUCHED.td': '\u0000unreadable' },
  };
  for (const [name, present] of Object.entries(bans)) {
    const consent = as(await resolve(present, NATIVE), 'refused');
    assert.ok(consent.reasons[0]!.reason.length > 30, name);
    assert.equal(asPolicyResult(consent).ok, false);
  }
});

test('a known file that was never read refuses, because it may hold a ban', async () => {
  const [facts, result] = await native(NATIVE);
  const { 'ai-policy.yaml': _, ...incomplete } = files();
  const consent = as(await resolveConsent(incomplete, facts, result), 'refused');
  assert.match(consent.reasons[0]!.reason, /ai-policy\.yaml was not read/);
});

test('an invitation elsewhere never works around our own disabled or broken policy', async () => {
  for (const policy of [NATIVE.replace('enabled: true', 'enabled: false'), 'version: 7\n', 'enabled: [']) {
    const consent = as(await resolve({ [AGENTS]: INVITE }, policy), 'refused');
    assert.equal(consent.reasons[0]!.source, 'native');
  }
});

test('without our own file no invitation gives permission, and people read how to help there', async () => {
  const invitations: Record<string, string>[] = [
    { [AGENTS]: INVITE },
    { [AGENTS]: fixture('agents-contributing/own.md') },
    { '.bernstein/volunteer.json': fixture('bernstein/volunteer.json') },
    { '.github/barnraise.yml': fixture('barnraise/documented.yml') },
  ];
  for (const present of invitations) {
    const consent = as(await resolve(present), 'lead_only');
    assert.match(consent.reason, /^\S+ (?:invites|configures) .* discover --elsewhere$/);
    // The board shows up to 250 characters of it.
    assert.ok(consent.reason.length <= 250, consent.reason);
    assert.equal(asPolicyResult(consent).ok, false);
  }
  // Rules alone are no invitation.
  as(await resolve({ 'VOUCHED.td': 'octocat\n' }), 'none');
});

test('our policy next to an invitation keeps only what both accept', async () => {
  const consent = as(await resolve({ [AGENTS]: INVITE }, NATIVE), 'authorized');
  assert.deepEqual(consent.policy.tasks.types, ['documentation']);
  assert.equal(consent.policy.tasks.max_active, 2);
  assert.equal(consent.policy.changes.max_diff_lines, 120);
  assert.deepEqual(consent.policy.changes.protected_paths, ['src/auth/**', '.github/**', 'legal/**']);
  assert.equal(
    consent.policy.submission.mode,
    'verified_only',
    'our own file is a direct agreement with our flow',
  );
  assert.equal(consent.digest, await digestOf(consent.policy));
  assert.deepEqual(consent.conditions, [
    {
      kind: 'issue_scope',
      routes: [{ types: ['documentation'], label: 'agents:docs-wanted', within: null }],
      source: 'agents-contributing',
    },
    { kind: 'pace', max_per_week: 1, cooldown_hours: 24, source: 'agents-contributing' },
  ]);
  // The label of our own policy is not enough: the owner limited agents to another label.
  const unlabelled = facts({ issue_labels: ['ai-contribution-welcome'] });
  assert.equal(conditionProblems(consent.conditions, unlabelled).length, 1);
});

test('only the checks section of our own policy asks for checks of pull requests', async () => {
  const review = 'help_review:\n  enabled: true\n  scope: label:agents:review-wanted\n  output: review\n';
  const invited = INVITE.replace('help_docs:', `${review}help_docs:`);
  const labelled = (label: string) =>
    issue({ labels: [label], label_events: [{ label, actor: 'octo-org', at: NOW }] });
  const wanted = (policy: Policy, label: string): boolean =>
    checkRequested(repo(), labelled(label), policy).wanted;

  const without = as(await resolve({ [AGENTS]: invited }, NATIVE), 'authorized');
  assert.equal(without.policy.checks, undefined);
  for (const label of ['agents:review-wanted', 'ai-check-welcome'])
    assert.equal(wanted(without.policy, label), false, label);

  const asking = `${NATIVE}checks: {max_active: 2}\n`;
  const own = await parsePolicy(asking);
  assert.ok(own.ok);
  const together = as(await resolve({ [AGENTS]: invited }, asking), 'authorized');
  assert.deepEqual(together.policy.checks, own.policy.checks, 'limits for contributions leave checks alone');
  assert.equal(wanted(together.policy, 'ai-check-welcome'), true);
  assert.equal(wanted(together.policy, 'agents:review-wanted'), false);

  const oneLabel = await parsePolicy(`${NATIVE}checks: {eligible_labels: ["agents:review-wanted"]}\n`);
  assert.ok(oneLabel.ok);
  assert.equal(wanted(oneLabel.policy, 'agents:review-wanted'), true, 'the maintainer named it in our file');
});

test('a project that closes itself to contributions by agents can still ask for checks', async () => {
  const asking = `${NATIVE}checks: {}\n`;
  const own = await parsePolicy(asking);
  assert.ok(own.ok);
  const label = 'ai-check-welcome';
  const pull = issue({ labels: [label], label_events: [{ label, actor: 'octo-org', at: NOW }] });
  const closed: Record<string, string>[] = [
    { [AGENTS]: fixture('agents-contributing/template.md') },
    { 'ai-policy.yml': fixture('ai-policy/ai-disclosed.yaml') },
  ];
  for (const present of closed) {
    // `resolveConsent` answers for contributions only. A check writes nothing, so its caller asks our policy instead.
    as(await resolve(present, asking), 'refused');
    assert.equal(checkRequested(repo(), pull, own.policy).wanted, true);
  }
});

test('conditions from every file reach the caller', async () => {
  const consent = as(await resolve({ [AGENTS]: INVITE, 'VOUCHED.td': 'octocat\n' }, NATIVE), 'authorized');
  assert.deepEqual(
    consent.conditions.map(({ kind, source }) => [kind, source]),
    [
      ['issue_scope', 'agents-contributing'],
      ['pace', 'agents-contributing'],
      ['contributor', 'vouch'],
    ],
  );
});

test('a project that only wants plans keeps its policy next to every other file about AI', async () => {
  const plans = 'version: 1\nenabled: true\nplans: {}\n';
  for (const [name, text] of [
    ['ai-policy.yaml', 'version: 1\ndefaults: { stance: generated }\nautonomousAgents: { allowed: true }\n'],
    ['VOUCHED.td', fixture('vouch/example.td')],
  ] as const) {
    const { policy } = as(await resolve({ [name]: text }, plans), 'authorized');
    assert.deepEqual(policy.tasks.types, [], name);
  }
});

test('two policies with nothing in common refuse and name the file to change', async () => {
  const bugs = NATIVE.replace('[bugfix, tests, documentation]', '[bugfix]');
  const types = as(await resolve({ [AGENTS]: INVITE }, bugs), 'refused');
  assert.match(types.reasons[0]!.reason, /AGENTS-CONTRIBUTING\.md and our policy file do not fit together/);
  const manifest = { '.bernstein/volunteer.json': fixture('bernstein/volunteer.json') };
  as(await resolve(manifest, NATIVE.replace('["**"]', '["website/**"]')), 'refused');
  const signed = { 'ai-policy.yaml': 'version: 1\ndefaults: { stance: generated }\nsignoff: cla\n' };
  as(await resolve(signed, NATIVE.replace('verified_only', 'verified_only\n  sign_off: dco')), 'refused');
});

test('withdrawing or tightening the other file changes the answer at once', async () => {
  const before = as(await resolve({ [AGENTS]: INVITE }, NATIVE), 'authorized');
  assert.notEqual(as(await resolve({}, NATIVE), 'authorized').digest, before.digest);
  as(await resolve({ [AGENTS]: INVITE.replace('enabled: true', 'enabled: false') }, NATIVE), 'refused');
  const tighter = as(await resolve({ [AGENTS]: INVITE.replace('120', '60') }, NATIVE), 'authorized');
  assert.notEqual(tighter.digest, before.digest);
});

test('one broken adapter blocks only repositories that use its platform', async () => {
  const broken = {
    ...plainInvitation,
    interpretRepository: () => {
      throw new Error('boom');
    },
  };
  const adapters = [...ADAPTERS, broken];
  const [facts, result] = await native(NATIVE);
  const file = '.plain-invitation.json';
  as(await resolveConsent(files({ [file]: null as never }), facts, result, adapters), 'authorized');
  as(await resolveConsent(files({ [file]: '{}' }), facts, result, adapters), 'refused');
});

/** Small deterministic generator, so a failure can be repeated from its seed. */
function random(seed: number) {
  let state = seed;
  const next = (): number => {
    state = (Math.imul(state ^ (state >>> 15), 1 | state) + 0x6d2b79f5) | 0;
    return ((state ^ (state >>> 14)) >>> 0) / 2 ** 32;
  };
  const int = (max: number): number => Math.floor(next() * max);
  return {
    int,
    pick: <T>(items: readonly T[]): T => items[int(items.length)]!,
    some: <T>(items: readonly T[]): T[] => items.filter(() => next() < 0.5),
  };
}

const GLOBS = [
  '**',
  'src/**',
  'src/ui/**',
  'docs/**',
  '**/*.md',
  '**/auth/**',
  'docs/*.md',
  'README.md',
  'src/?.ts',
  '*/x/**',
];
const PATHS = [
  'README.md',
  'docs/a.md',
  'docs/deep/b.md',
  'src/a.ts',
  'src/ui/x.ts',
  'src/auth/key.ts',
  'lib/x/y.md',
  'src/x/z.ts',
  'DOCS/a.md',
];

test('property: a combined glob list never allows a path that either side would refuse', () => {
  const rng = random(7);
  for (let round = 0; round < 3000; round++) {
    const a = rng.some(GLOBS);
    const b = rng.some(GLOBS);
    const both = intersectGlobs(a, b);
    for (const path of PATHS) {
      if (matchesAny(both, path) === null) continue;
      assert.ok(matchesAny(a, path) && matchesAny(b, path), `${path}: ${a} & ${b} -> ${both}`);
    }
  }
  // Exact answers where one is clear, so that "always empty" would not pass.
  assert.deepEqual(intersectGlobs(['**'], ['docs/**']), ['docs/**']);
  assert.deepEqual(intersectGlobs(['**/*.md'], ['docs/**']), ['docs/**/*.md']);
  assert.deepEqual(intersectGlobs(['src/**'], ['src/ui/**', 'docs/**']), ['src/ui/**']);
});

test('property: combining policies in any order is never looser than any of them', () => {
  const rng = random(42);
  let combined = 0;
  for (let round = 0; round < 800; round++) {
    const start = PolicySchema.parse({
      version: 1,
      enabled: true,
      tasks: { types: rng.some(TASK_TYPES).length ? [...TASK_TYPES] : ['tests'], max_active: 1 + rng.int(3) },
      changes: { max_diff_lines: 1 + rng.int(1000), protected_paths: rng.some(GLOBS) },
      quality: { test_profile: 'npm-test' },
      submission: { mode: rng.pick(['preview', 'verified_only'] as const) },
    });
    const rules: Limits[] = Array.from({ length: 1 + rng.int(3) }, () => ({
      ...(rng.int(2) ? { types: rng.some(TASK_TYPES) } : {}),
      ...(rng.int(2) ? { max_active: rng.int(5) } : {}),
      ...(rng.int(2) ? { max_diff_lines: rng.int(3000) } : {}),
      ...(rng.int(2) ? { protected_paths: rng.some(GLOBS) } : {}),
      ...(rng.int(2) ? { allowed_paths: rng.some(GLOBS) } : {}),
      ...(rng.int(2) ? { excluded_labels: rng.some(['a', 'b', 'c']) } : {}),
      ...(rng.int(4) === 0 ? { sign_off: rng.pick(['dco', 'cla'] as const) } : {}),
    }));
    let policy: Policy | null = start;
    for (const rule of rules) policy = policy && tighten(policy, rule).policy;
    if (!policy) continue;
    combined++;
    assert.equal(policy.submission.mode, start.submission.mode);
    assert.deepEqual(policy.quality, start.quality);
    for (const rule of [{ ...start.changes, ...start.tasks }, ...rules]) {
      if (rule.types) assert.ok(policy.tasks.types.every((type) => rule.types?.includes(type)));
      if (rule.max_active !== undefined) assert.ok(policy.tasks.max_active <= rule.max_active);
      if (rule.max_diff_lines !== undefined) assert.ok(policy.changes.max_diff_lines <= rule.max_diff_lines);
      for (const label of rule.excluded_labels ?? []) assert.ok(policy.tasks.excluded_labels.includes(label));
      const result: Policy = policy;
      for (const path of PATHS.filter((name) => checkPath(result, name).allowed)) {
        assert.equal(protectedBy(rule.protected_paths ?? [], path), null);
        if (rule.allowed_paths) assert.ok(matchesAny(rule.allowed_paths, path));
      }
      if ('sign_off' in rule && rule.sign_off) assert.equal(policy.submission.sign_off, rule.sign_off);
    }
  }
  assert.ok(combined > 120, `only ${combined} rounds produced a policy`);
});

test('only a valid policy of our own can say that rules for people fit, never the one who asks', async () => {
  const asked = async (text: string, claimed: string[] = []): Promise<number> => {
    const [facts, result] = await native(text);
    const consent = await resolveConsent(
      files({ 'AI_POLICY.md': 'Be kind.', [AGENTS]: INVITE }),
      { ...facts, guidelines: claimed },
      result,
    );
    return as(consent, 'authorized').conditions.filter(({ kind }) => kind === 'sponsor_confirms').length;
  };
  const without = await asked(NATIVE);
  assert.equal(await asked(`${NATIVE}\nguidelines: [AI_POLICY.md]\n`), without - 1);
  assert.equal(await asked(NATIVE, ['AI_POLICY.md']), without);
});

test('property: adding any policy file never turns a refusal into permission or loosens our own policy', async () => {
  const pool: [string, string][] = [
    [AGENTS, INVITE],
    [AGENTS, fixture('agents-contributing/own.md')],
    [AGENTS, fixture('agents-contributing/template.md')],
    ['ai-policy.yaml', fixture('ai-policy/ai-allowed.yaml')],
    ['ai-policy.yml', fixture('ai-policy/neutral.yaml')],
    ['.well-known/ai-policy.yaml', fixture('ai-policy/research-only.yaml')],
    ['AI_POLICY.md', 'Please ask first.'],
    ['VOUCHED.td', fixture('vouch/example.td')],
    ['.bernstein/volunteer.json', fixture('bernstein/volunteer.json')],
    ['.github/barnraise.yml', fixture('barnraise/documented.yml')],
    ['.github/barnraise.yml', '\u0000unreadable'],
  ];
  const [facts, result] = await native(NATIVE);
  assert.ok(result.ok);
  const rng = random(99);
  const seen = new Set<string>();
  for (let round = 0; round < 400; round++) {
    const base = Object.fromEntries(rng.some(pool));
    const added = rng.pick(pool);
    if (added[0] in base) continue;
    const before = await resolveConsent(files(base), facts, result);
    const after = await resolveConsent(files({ ...base, [added[0]]: added[1] }), facts, result);
    seen.add(`${before.status}>${after.status}`);
    if (before.status !== 'authorized') assert.notEqual(after.status, 'authorized');
    if (before.status !== 'authorized' || after.status !== 'authorized') continue;
    assert.ok(after.policy.changes.max_diff_lines <= before.policy.changes.max_diff_lines);
    assert.ok(after.policy.tasks.types.every((type) => before.policy.tasks.types.includes(type)));
    assert.ok(after.conditions.length >= before.conditions.length);
    for (const path of PATHS)
      if (checkPath(after.policy, path).allowed) assert.ok(checkPath(before.policy, path).allowed);
  }
  assert.ok(
    seen.has('authorized>authorized') && seen.has('authorized>refused') && seen.has('refused>refused'),
  );
});

const facts = (extra: Partial<ContributionFacts> = {}): ContributionFacts => ({
  stage: 'release',
  now: NOW,
  type: 'documentation',
  issue_labels: ['agents:docs-wanted'],
  login: 'octocat',
  provider: 'anthropic',
  contributions_last_7_days: 0,
  last_contribution_at: null,
  paths: ['docs/a.md'],
  confirmed: [],
  ...extra,
});

test('conditions refuse blocked and unlisted people whatever the letter case', () => {
  const list: Condition[] = [{ kind: 'contributor', denied: ['badguy'], vouched: ['octocat', 'badguy'] }];
  assert.deepEqual(conditionProblems(list, facts({ login: 'OctoCat' })), []);
  assert.match(conditionProblems(list, facts({ login: 'BadGuy' }))[0]!, /blocked/);
  assert.match(conditionProblems(list, facts({ login: 'someone' }))[0]!, /vouch list/);
});

test('conditions hold people to the pace, providers and labels that the project set', () => {
  const pace: Condition[] = [{ kind: 'pace', max_per_week: 2, cooldown_hours: 24 }];
  assert.deepEqual(
    conditionProblems(pace, facts({ contributions_last_7_days: 1, last_contribution_at: NOW - 24 * HOUR })),
    [],
  );
  assert.equal(
    conditionProblems(pace, facts({ contributions_last_7_days: 1, last_contribution_at: NOW - 23 * HOUR }))
      .length,
    1,
  );
  assert.equal(conditionProblems(pace, facts({ contributions_last_7_days: 2 })).length, 1);
  for (const unknown of [{ contributions_last_7_days: undefined }, { last_contribution_at: undefined }])
    assert.match(conditionProblems(pace, facts(unknown))[0]!, /not known/);
  const provider: Condition[] = [{ kind: 'provider', allow: ['anthropic', 'openai'], deny: ['openai'] }];
  assert.deepEqual(conditionProblems(provider, facts({ provider: 'Anthropic' })), []);
  for (const name of ['openai', 'other'])
    assert.equal(conditionProblems(provider, facts({ provider: name })).length, 1);
});

test('conditions keep each kind of help inside its own label and paths', () => {
  const routes = [
    { types: ['documentation' as const], label: null, within: ['docs/**'] },
    { types: ['bugfix' as const], label: 'agents:fix-wanted', within: null },
  ];
  const scope: Condition[] = [{ kind: 'issue_scope', routes }];
  assert.deepEqual(conditionProblems(scope, facts()), []);
  assert.equal(conditionProblems(scope, facts({ paths: ['docs/a.md', 'README.md'] })).length, 1);
  assert.equal(conditionProblems(scope, facts({ type: 'bugfix' })).length, 1);
  assert.deepEqual(
    conditionProblems(scope, facts({ type: 'bugfix', issue_labels: ['Agents:Fix-Wanted'] })),
    [],
  );
});

test('conditions treat every fact that nobody supplied as a no', () => {
  const all: Condition[] = [
    { kind: 'issue_scope', routes: [{ types: ['documentation'], label: null, within: null }] },
    { kind: 'provider', allow: null, deny: ['openai'] },
    { kind: 'pace', max_per_week: 5, cooldown_hours: 0 },
    { kind: 'contributor', denied: [], vouched: ['octocat'] },
    { kind: 'sponsor_confirms', types: ['documentation'], statement: 'I read it.' },
  ];
  assert.deepEqual(conditionProblems(all, facts({ confirmed: ['I read it.'] })), []);
  const bare: ContributionFacts = { stage: 'release', now: NOW, type: 'documentation', issue_labels: [] };
  assert.equal(conditionProblems(all, bare).length, all.length);
  // Before work starts there is no change and no sponsor yet, but the person must already qualify.
  assert.equal(conditionProblems(all, { ...bare, stage: 'lease' }).length, all.length - 2);
  assert.equal(conditionProblems([{ kind: 'from-the-future' } as never], facts()).length, 1);
  // A sentence that is only wanted for other kinds of work is not asked for.
  const code: Condition = { kind: 'sponsor_confirms', types: ['bugfix'], statement: 'I ran it.' };
  assert.deepEqual(conditionProblems([code], facts()), []);
  assert.equal(conditionProblems([code], facts({ type: 'bugfix' })).length, 1);
});
