import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { problemsIn, readAll } from '../tools/check-unused.ts';

const [sources, packages] = readAll(fileURLToPath(new URL('..', import.meta.url)));
const FILE = 'packages/board/src/assignment.ts';
const DEAD = `${FILE}#zzNobody is used by nothing but tests, or by nothing at all`;
const EXPORT = 'export function zzNobody() {}';

/** The repository with some text added at the end of some files, new ones included. */
function problemsWith(added: Record<string, string>): string[] {
  const changed = new Map(sources);
  // This file names the made-up ones, and a helper that a test names counts as loaded.
  changed.delete('test/check-unused.test.ts');
  for (const [file, text] of Object.entries(added))
    changed.set(file, `${changed.get(file) ?? ''}\n${text}\n`);
  return problemsIn(changed, packages);
}

test('nothing in the repository is unused', () => {
  assert.deepEqual(problemsIn(sources, packages), []);
});

test('an export that nothing uses is found', () => {
  assert.deepEqual(problemsWith({ [FILE]: EXPORT }), [DEAD]);
});

test('use by a test alone does not count', () => {
  const uses = "import { zzNobody } from '../src/assignment.ts';\nzzNobody();";
  assert.deepEqual(problemsWith({ [FILE]: EXPORT, 'packages/board/test/zz.test.ts': uses }), [DEAD]);
});

test('handing a name on is no use of it', () => {
  const handedOn = "export { zzNobody } from './assignment.ts';";
  assert.deepEqual(problemsWith({ [FILE]: EXPORT, 'packages/board/src/index.ts': handedOn }), [DEAD]);
});

test('a comment that mentions a name is no use of it', () => {
  const comment = '// zzNobody\n/** zzNobody */';
  assert.deepEqual(problemsWith({ [FILE]: EXPORT, 'packages/board/src/index.ts': comment }), [DEAD]);
});

test('a file that nothing loads is found', () => {
  assert.deepEqual(problemsWith({ 'packages/board/src/zz-orphan.ts': 'const a = 1;' }), [
    'packages/board/src/zz-orphan.ts is loaded by nothing',
  ]);
});

test('a helper that no test loads is found', () => {
  assert.deepEqual(problemsWith({ 'packages/board/test/zz-helper.ts': 'const a = 1;' }), [
    'packages/board/test/zz-helper.ts is loaded by no test',
  ]);
});

test('a test outside a test folder is found', () => {
  assert.deepEqual(problemsWith({ 'packages/board/src/zz.test.ts': 'const a = 1;' }), [
    'packages/board/src/zz.test.ts is loaded by nothing',
    'packages/board/src/zz.test.ts is in no folder whose tests are run',
  ]);
});

test('a new switch that is off has to be listed', () => {
  const added = 'export const ZZ_SWITCH = false;\nconsole.log(ZZ_SWITCH);';
  assert.deepEqual(problemsWith({ [FILE]: added }), [
    `${FILE}#ZZ_SWITCH is off, and the list OFF does not say why`,
  ]);
});

test('a listed switch that is on again has to leave the list', () => {
  const file = 'packages/companion/src/background/ready.ts';
  const before = sources.get(file)!;
  const after = before.replace(/^(export const OFFERED(?:: boolean)? = )false;/m, '$1true;');
  assert.notEqual(after, before);
  assert.deepEqual(problemsIn(new Map(sources).set(file, after), packages), [
    `${file}#OFFERED: take it out of OFF`,
  ]);
});

test('an entry of ON_PURPOSE that is no longer needed is found', () => {
  assert.deepEqual(problemsWith({ [FILE]: 'checkAdapter();' }), [
    'packages/interop/src/conformance.ts#checkAdapter: take it out of ON_PURPOSE',
  ]);
});
