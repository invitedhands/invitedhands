import assert from 'node:assert/strict';
import { test } from 'node:test';
import { namesOtherFile } from '@invitedhands/protocol';

/**
 * A flaw in code that is merged already is never public. Whether words are about such code, a program can only tell by
 * the files that they name, and assistants write file names in many ways.
 */

const OWN = ['docs/guide.md', 'src/login.js'];

test('a file is recognised however an assistant writes it', () => {
  const missed = [
    'auth.js',
    '`auth.js`',
    '**auth.js**',
    '[auth.js]',
    '<auth.js>',
    'auth.js#L12',
    'auth.js:12-14',
    'auth.js’s check',
    'login.js|auth.js',
  ].filter((name) => !namesOtherFile(`The same hole is in ${name} today.`, OWN));
  assert.deepEqual(missed, []);
});

test('a file is recognised next to every other sign, too', () => {
  const missed = [
    'auth.js—the token',
    'auth.js…',
    '_auth.js_',
    '~~auth.js~~',
    'auth.js:checkToken()',
    'auth.js→check',
    'auth.js:L12',
    'auth.js-check',
  ].filter((name) => !namesOtherFile(`The same hole is in ${name} today.`, OWN));
  assert.deepEqual(missed, []);
});

test('control: the files of the change itself are none of the others, in the plain spellings', () => {
  for (const name of [
    ...['login.js', 'src/login.js', '`src/login.js:12`', 'docs\\guide.md', './docs/guide.md.'],
    ...['_login.js_', 'login.js—the token', 'src/login.js:checkToken()'],
  ])
    assert.equal(namesOtherFile(`The second line of ${name} is right now.`, OWN), false, name);
});

test('another page of the same name is another file, also behind a folder in brackets', () => {
  const own = ['app/[id]/page.tsx'];
  assert.equal(namesOtherFile('The line in app/[id]/page.tsx is right.', own), false, 'control');
  assert.equal(namesOtherFile('The same hole is in app/[slug]/page.tsx today.', own), true);
  assert.equal(namesOtherFile('The same hole is in app/[slug]/page.tsx today.', ['app/home/page.tsx']), true);
});
