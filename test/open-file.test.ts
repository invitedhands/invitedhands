import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { OPEN_FILE, problemsIn } from '../tools/check-open-file.ts';

const source = readFileSync(OPEN_FILE, 'utf8').replaceAll('\r\n', '\n');

/** What issue 5 for macOS asks for, written in one of many ways. */
const FOR_MAC = `
/** Programs of Apple hide their variables, so those are missed. */
export function endMarked(marker: string, system: SystemPrograms = SYSTEM): void {
  const look = system.platform === 'darwin' ? system.markedOnMac : system.markedOnLinux;
  for (let round = 0; round < 5; round++) {
    const left = look(marker);
    if (left.length === 0) return;
    for (const pid of left) system.endOne(pid);
  }
}
`;

test('the one source file that volunteers may change stays within what it needs', () => {
  assert.deepEqual(problemsIn(source), []);
  assert.deepEqual(problemsIn(source + FOR_MAC), []);
});

test('a change to it that reaches past the closed file is noticed', () => {
  for (const line of [
    "import { request } from 'node:https';",
    "import * as fs from 'node:fs';",
    "import 'node:http';",
    "const net = await import('node:net');",
    "const net = process.getBuiltinModule('node:net');",
    "export { request } from 'node:https';",
    "export * from './http.ts';",
    "export * as net from /**/ 'node:net';",
    'const token = process.env.GITHUB_TOKEN;',
    'const { env } = process;',
    'const p = process;',
    "process['env'];",
    "fetch('https://example.org');",
    "run.constructor('return 1')();",
    "endTree['const' + 'ructor']('return 1')();",
    "endTree\n  ['const' + 'ructor']('return 1')();",
    "endTree/**/['const' + 'ructor']('return 1')();",
    "endTree?.['const' + 'ructor']('return 1')();",
    "(() => 1)['const' + 'ructor']('return 1')();",
    "Array.of ['const' + 'ructor']('return 1')();",
    "const { ['const' + 'ructor']: make } = endTree;",
    "const make = endTree // like this:\n  ['const' + 'ructor'];",
    'const { [name] /* - */ : make } = endTree;',
    '({}).hasOwnProperty.call = () => true;',
    "Object.getOwnPropertyDescriptors(endTree)['const' + 'ructor'];",
    "endTree.\\u0063onstructor('return 1')();",
    "const a = '/*'; fetch('x'); const b = '*/';",
    'const a = `\n/* `; fetch(SYSTEM.platform); const b = `\n*/`;',
    "/**\n * a\n */ fetch('x');",
    "spawnSync('curl', []);",
    "readFileSync('../../../.ssh/id_ed25519');",
    "process.kill(-1, 'SIGKILL');",
    'Number.isSafeInteger = () => true;',
    'const n = Number; n.isInteger = () => true;',
    'String = () => "";',
    'setInterval(() => endTree, 1);',
    'throw new Error(SYSTEM.platform);',
  ])
    assert.notDeepEqual(problemsIn(`${source}\n${line}\n`), [], line);
});

test('its one import can neither be changed nor bring more names', () => {
  const [line = ''] = source.split('\n');
  assert.match(line, /^import /);
  for (const other of [
    line.replace('system-programs.ts', 'browser.ts'),
    line.replace('system-programs.ts', '../runner/process.ts'),
    line.replace('SYSTEM', 'systemPrograms, SYSTEM'),
    `${line}\nimport { SYSTEM as other } from './system-programs.ts';`,
  ])
    assert.notDeepEqual(problemsIn(source.replace(line, other)), [], other);
});
