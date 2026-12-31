import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  type Changeset,
  checkPath,
  excludingLabel,
  isDocPath,
  parsePolicy,
  staticChecks,
  URI,
  verificationCodes,
  visibleBody,
} from '@invitedhands/protocol';
import { BASE, CODE_POLICY, cpuMs, policyOf } from './fixtures.ts';

/** Third round: ways around the second set of fixes, and honest work that those fixes now refuse. */

const { policy } = await policyOf(CODE_POLICY);

async function failed(path: string, before: string | null, after: string): Promise<string[]> {
  const file = (await buildFileChange(path, before, after))!;
  const changeset: Changeset = { schema: URI.candidate, baseline_commit: BASE, files: [file] };
  return staticChecks(policy, 'tests', changeset)
    .filter((check) => check.status === 'fail')
    .map((check) => check.id);
}

test('a list of packages is not documentation because it lies in the folder docs', () => {
  assert.equal(checkPath(policy, 'docs/requirements.txt').allowed, false, 'control');
  assert.equal(checkPath(policy, 'docs/how-to.txt').allowed, true, 'control: an ordinary page');
  const lists = [
    'docs/rtd-requirements.txt',
    'docs/doc_requirements.txt',
    'docs/requirements-dev.txt',
    'docs/requirements/dev.txt',
    'doc/requirements/base.txt',
  ];
  assert.deepEqual(
    lists.filter((path) => checkPath(policy, path).allowed && isDocPath(path)),
    [],
  );
});

test('a small-letter name in docs is refused where macOS and Windows would load it', () => {
  assert.equal(checkPath(policy, 'docs/AGENTS.md').allowed, false, 'control');
  assert.equal(checkPath(policy, 'docs/agents-overview.md').allowed, true, 'control: a page about agents');
  const loaded = ['docs/agents.md', 'docs/claude.md', 'docs/gemini.md', 'docs/cmakelists.txt'];
  assert.deepEqual(
    loaded.filter((path) => checkPath(policy, path).allowed),
    [],
  );
});

test('a code that differs only in how its digits are written is refused, not overlooked', () => {
  const digits = '9'.repeat(64);
  assert.equal(verificationCodes(`Verification code: sha256:${digits}`).length, 1, 'control');
  assert.equal(verificationCodes(`FROM node@sha256:${digits}`).length, 0, 'control: an image');
  const looks = [
    `Verification code: \`${digits}\``,
    `Verification code: <b>sha256:</b>${digits}`,
    `Verification code: sha256&#58;${digits}`,
    `Verification code: sha-256:${digits}`,
    `Verification code for this change: sha256:${digits}`,
  ];
  assert.deepEqual(
    looks.filter((text) => verificationCodes(text).length === 0).map((text) => text.replace(digits, '…')),
    [],
  );
});

test('helpers in a test file may return early', async () => {
  const server = [
    "test('new', async () => {",
    '  const server = createServer((request, response) => {',
    "    if (request.url === '/missing') {",
    '      response.writeHead(404).end();',
    '      return;',
    '    }',
    "    response.end('ok');",
    '  });',
    '  assert.equal(await ask(server), 200);',
    '});',
    '',
  ].join('\n');
  assert.deepEqual(await failed('test/server.test.js', null, server), []);
  const python =
    'def test_new(tmp_path):\n    def walk(node):\n        if node is None:\n            return\n        walk(node.next)\n    walk(make())\n';
  assert.deepEqual(await failed('tests/test_walk.py', null, python), []);
});

test('a test inside a block comment counts as removed', async () => {
  const before = "test('a', () => {\n  check();\n});\n";
  assert.deepEqual(await failed('test/a.test.js', before, before.replace(/^/gm, '// ')), [
    'no_test_weakening',
  ]);
  assert.deepEqual(await failed('test/a.test.js', before, `/*\n${before}*/\n`), ['no_test_weakening']);
});

test('labels that ask to be left alone are recognised with an apostrophe and in the plural', () => {
  const missed = ["don't touch", 'don’t touch', 'humans', 'for humans'].filter(
    (label) => excludingLabel(policy, [label]) === null,
  );
  assert.deepEqual(missed, []);
});

test('no text of the allowed size makes the new readers slow', async () => {
  const digits = `sha256:${'9'.repeat(64)}`;
  const inputs: Record<string, () => unknown> = {
    quotes: () => visibleBody('<a "'.repeat(5000)),
    codes: () => verificationCodes(`${'<'.repeat(60_000)}${`Verification code: ${digits} `.repeat(60)}`),
    image: () =>
      parsePolicy(
        `version: 1\nenabled: true\ntasks: {types: [documentation]}\nquality: {test_profile: custom}\ntest_plan: {image: "docker.io/${'a-'.repeat(144)}", checks: [x]}\n`,
      ),
    settings: () =>
      parsePolicy(
        `version: 1\nenabled: true\ntasks: {types: [documentation]}\nreview_checklist: {security: [${'"a b",'.repeat(20)}]}\nx-a: "${'\\u0061'.repeat(2500)}"\n`,
      ),
  };
  for (const [name, run] of Object.entries(inputs)) {
    const used = await cpuMs(run);
    assert.ok(used < 400, `${name}: ${Math.round(used)} ms`);
  }
});
