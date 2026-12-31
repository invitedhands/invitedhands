import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainInvitation } from '../examples/plain-invitation.ts';
import { checkAdapter, type Sample } from '../src/conformance.ts';
import { resolveConsent, type SourceAdapter } from '../src/index.ts';
import { ADAPTERS } from '../src/registry.ts';
import { parseYaml } from '../src/text.ts';
import { fixture, NATIVE, native } from './helpers.ts';

const SAMPLES: Record<string, Sample[]> = {
  'agents-contributing': [
    {
      name: 'own file',
      files: { 'AGENTS-CONTRIBUTING.md': fixture('agents-contributing/own.md') },
      expect: 'restricts',
    },
    {
      name: 'template',
      files: { 'AGENTS-CONTRIBUTING.md': fixture('agents-contributing/template.md') },
      expect: 'forbids',
    },
  ],
  'ai-policy': [
    {
      name: 'allowed',
      files: { 'ai-policy.yaml': fixture('ai-policy/ai-allowed.yaml') },
      expect: 'restricts',
    },
    {
      name: 'disallowed',
      files: { 'ai-policy.yml': fixture('ai-policy/ai-disallowed.yaml') },
      expect: 'forbids',
    },
  ],
  vouch: [{ name: 'example', files: { 'VOUCHED.td': fixture('vouch/example.td') }, expect: 'restricts' }],
  bernstein: [
    {
      name: 'manifest',
      files: { '.bernstein/volunteer.json': fixture('bernstein/volunteer.json') },
      expect: 'restricts',
    },
  ],
  barnraise: [
    {
      name: 'settings',
      files: { '.github/barnraise.yml': fixture('barnraise/documented.yml') },
      expect: 'restricts',
    },
  ],
};

for (const adapter of ADAPTERS) {
  test(`${adapter.id} conforms to the adapter contract`, async () => {
    const results = await checkAdapter(adapter, SAMPLES[adapter.id]);
    assert.deepEqual(
      results.filter((result) => !result.ok),
      [],
    );
    assert.ok(results.length >= 2);
  });
}

const invitation = (over: object = {}) => ({
  '.plain-invitation.json': JSON.stringify({ version: 1, paused: false, max_changed_lines: 80, ...over }),
});

test('the example adapter in the documentation conforms', async () => {
  const results = await checkAdapter(plainInvitation, [
    { name: 'open', files: invitation(), expect: 'restricts' },
    { name: 'paused', files: invitation({ paused: true }), expect: 'forbids' },
    { name: 'typo', files: invitation({ paused: 'no' }), expect: 'forbids' },
  ]);
  assert.deepEqual(
    results.filter((result) => !result.ok),
    [],
  );
});

/** Constructed: a platform that keeps its own setting inside our policy file, as `x-example: {max_changed_lines: 50}`. */
const insideOurFile: SourceAdapter = {
  ...plainInvitation,
  id: 'example',
  repo_files: ['.github/ai-contributions.yml'],
  interpretRepository(files) {
    const text = files['.github/ai-contributions.yml'] ?? null;
    if (text === null) return { kind: 'absent' };
    const parsed = parseYaml(text);
    const file = (parsed.ok ? parsed.value : null) as Record<string, unknown> | null;
    const refuse = (what: string) => ({ kind: 'forbids' as const, reason: `ai-contributions.yml ${what}.` });
    if (file?.version !== 1) return refuse('is not a version 1 file');
    if (file['x-example'] === undefined) return { kind: 'absent' };
    const lines = (file['x-example'] as { max_changed_lines?: unknown } | null)?.max_changed_lines;
    if (typeof lines !== 'number') return refuse('has an x-example entry without max_changed_lines');
    return { kind: 'restricts', limits: { max_diff_lines: lines }, conditions: [] };
  },
};

test('a platform may keep its settings in our file under x-, and can only add limits there', async () => {
  const results = await checkAdapter(insideOurFile, [
    { name: 'without', files: { '.github/ai-contributions.yml': NATIVE }, expect: 'absent' },
  ]);
  assert.deepEqual(
    results.filter((result) => !result.ok),
    [],
  );
  const limit = async (extra: string, adapters: SourceAdapter[]): Promise<number | string> => {
    const text = NATIVE + extra;
    const [facts, own] = await native(text);
    const consent = await resolveConsent({ '.github/ai-contributions.yml': text }, facts, own, adapters);
    return consent.status === 'authorized' ? consent.policy.changes.max_diff_lines : consent.status;
  };
  assert.equal(
    await limit('x-example: {max_changed_lines: 50}\n', []),
    600,
    'without the adapter it is ignored',
  );
  assert.equal(await limit('x-example: {max_changed_lines: 50}\n', [insideOurFile]), 50);
  assert.equal(await limit('x-example: {max_changed_lines: 900}\n', [insideOurFile]), 600);
  assert.equal(await limit('x-example: {}\n', [insideOurFile]), 'refused');
  assert.equal(await limit('', [insideOurFile]), 600);
});

test('the kit catches adapters that guess, throw, use the network, change input or hide an outage', async () => {
  const failed = async (change: Partial<SourceAdapter>, samples: Sample[] = []): Promise<string[]> => {
    const results = await checkAdapter({ ...plainInvitation, ...change }, samples);
    return results.filter((result) => !result.ok).map((result) => result.rule);
  };
  const open = { name: 'open', files: invitation(), expect: 'restricts' } as const;
  const honest = plainInvitation.interpretRepository;

  assert.deepEqual(await failed({ id: 'Plain Invitation' }, [open]), ['id and files']);
  const lenient = await failed({
    interpretRepository: (input, repo) => {
      const text = input['.plain-invitation.json'];
      return typeof text === 'string'
        ? honest({ '.plain-invitation.json': open.files['.plain-invitation.json'] }, repo)
        : { kind: 'absent' };
    },
  });
  assert.deepEqual(lenient, ['.plain-invitation.json: unreadable marker']);
  const throwing = await failed({
    interpretRepository: () => {
      throw new Error('boom');
    },
  });
  assert.ok(throwing.includes('no file means absent'));
  const network = await failed({
    interpretRepository: () => {
      void fetch('https://plain-invitation.example/');
      return { kind: 'absent' };
    },
  });
  assert.ok(network.includes('no file means absent'));
  const mutating = await failed({
    interpretRepository: (input) => {
      (input as Record<string, string>).x = 'y';
      return { kind: 'absent' };
    },
  });
  assert.ok(mutating.includes('no file means absent'));
  const slow = await failed({
    interpretRepository: (input, repo) => {
      const start = process.cpuUsage().user;
      while (input['.plain-invitation.json'] === '[1, 2, 3]' && process.cpuUsage().user - start < 600_000);
      return honest(input, repo);
    },
  });
  assert.deepEqual(slow, ['.plain-invitation.json: wrong type']);
  const optimistic = await failed({
    reservation: async (ctx, target) => {
      await ctx.port.openIssues(target.repo);
      return { state: 'free' };
    },
  });
  assert.deepEqual(optimistic, ['an outage is unknown, never free']);
  const greedy = await failed({
    reservation: async (ctx, target) => {
      const queue = await ctx.port.openIssues(target.repo);
      const thread = await ctx.port.comments(target.repo, target.issue);
      return queue.ok && thread.ok ? { state: 'free' } : { state: 'unknown', on_platform: true, reason: 'x' };
    },
  });
  assert.ok(greedy.includes('reads an empty queue'));
});
