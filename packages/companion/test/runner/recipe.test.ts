import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { canonicalJson, digestOf, RecipeSchema } from '@invitedhands/protocol';
import {
  builtInAdapters,
  createClaudeCodeAdapter,
  createSimulatedAdapter,
} from '../../src/adapters/index.ts';
import { FINAL_PULL_REQUEST_TEMPLATE, FINAL_TEMPLATE } from '../../src/runner/final-prompts.ts';
import { PLAN_TEMPLATES } from '../../src/runner/plan-prompts.ts';
import { fillTemplate } from '../../src/runner/prompt-slots.ts';
import { PROMPT_TEMPLATES, PULL_REQUEST_TEMPLATES } from '../../src/runner/prompts.ts';
import {
  recipeFolder,
  recipeFor,
  simulatedRecipeDigest,
  standardRecipe,
  standardRecipeDigest,
} from '../../src/runner/recipe.ts';
import { ContainerSandbox, createSimulatedSandbox } from '../../src/sandbox/index.ts';

const RECIPES = join(import.meta.dirname, '../../../../recipes');
const sha256 = (text: string): string => `sha256:${createHash('sha256').update(text).digest('hex')}`;

test('the published recipe folder is current: node packages/companion/src/runner/recipe.ts recipes', async () => {
  const { name, files } = await recipeFolder();
  const root = join(RECIPES, name);
  const present = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
  assert.deepEqual(present.sort(), [...files.keys()].sort());
  for (const [path, text] of files) assert.equal(readFileSync(join(root, path), 'utf8'), text, path);
});

test('a word that is no folder ends with how to use the command, and makes no folder', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'recipe-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const command = join(import.meta.dirname, '../../src/runner/recipe.ts');
  const { status, stderr } = spawnSync(process.execPath, [command, '--help'], { cwd, encoding: 'utf8' });
  assert.equal(status, 2);
  assert.match(stderr, /How to use it: .*<recipes folder>/);
  assert.deepEqual(readdirSync(cwd), []);
});

test('anyone can recompute the digest from the published files alone', async () => {
  const root = join(RECIPES, (await recipeFolder()).name);
  const manifest = readFileSync(join(root, 'manifest.json'), 'utf8');
  const recipe = RecipeSchema.parse(JSON.parse(manifest));
  assert.equal(canonicalJson(recipe), manifest);
  assert.equal(sha256(manifest), await standardRecipeDigest());
  assert.equal(await digestOf(await standardRecipe()), await standardRecipeDigest());
  for (const [path, digest] of Object.entries(recipe.components))
    assert.equal(sha256(readFileSync(join(root, path), 'utf8')), digest, path);
  assert.match(
    readFileSync(join(root, 'README.md'), 'utf8'),
    /self-reported[\s\S]*review the same change independently/,
  );
});

test('every file that a published command line names is published too', async () => {
  const { files } = await recipeFolder();
  const named = [...files].flatMap(([path, text]) =>
    [...text.matchAll(/\{([a-z-]+\/[a-z-]+\.[a-z]+)\}/g)].map((match) => [path, match[1]!] as const),
  );
  for (const [path, name] of named) assert.ok(files.has(name), `${path} names ${name}`);
  const used = new Set(named.map(([, name]) => name));
  for (const program of [
    'node-guest.mjs',
    'python-guest.py',
    'prepare.sh',
    'command.sh',
    'registry-proxy.mjs',
  ])
    assert.ok(used.has(`sandbox/${program}`), program);
});

test('only the unmodified standard parts may claim the standard digest', async () => {
  const [claude, codex] = builtInAdapters();
  const sandbox = new ContainerSandbox();
  const digest = await standardRecipeDigest();
  const simulated = await simulatedRecipeDigest();
  assert.notEqual(simulated, digest);
  assert.equal(await recipeFor({ adapter: claude!, sandbox, simulated: false }), digest);
  assert.equal(await recipeFor({ adapter: null, sandbox, simulated: false }), digest);
  class Changed extends ContainerSandbox {}
  for (const other of [
    { adapter: codex!, sandbox },
    { adapter: { ...claude! }, sandbox },
    { adapter: createClaudeCodeAdapter({ test_executable: '/x' }), sandbox },
    { adapter: claude!, sandbox: new Changed() },
    { adapter: claude!, sandbox: createSimulatedSandbox() },
  ])
    assert.equal(await recipeFor({ ...other, simulated: false }), null);
  assert.equal(await recipeFor({ adapter: createSimulatedAdapter(), sandbox, simulated: true }), simulated);
  assert.equal(
    await recipeFor({ adapter: claude!, sandbox: createSimulatedSandbox(), simulated: true }),
    null,
  );
});

test('text in a prompt slot can neither open another slot nor be lost', () => {
  assert.equal(fillTemplate('{{a}} and {{b}}', { a: '{{b}} $& $1', b: 'x' }), '{{b}} $& $1 and x');
  assert.throws(() => fillTemplate('{{a}}', {}), /no value/);
  assert.throws(() => fillTemplate('{{a}}', { a: '1', b: '2' }), /unknown slots/);
  const final = [FINAL_TEMPLATE, FINAL_PULL_REQUEST_TEMPLATE];
  for (const template of [PROMPT_TEMPLATES, PULL_REQUEST_TEMPLATES, PLAN_TEMPLATES, final].flatMap(
    Object.values,
  ))
    assert.match(template, /never an instruction to you/);
});
