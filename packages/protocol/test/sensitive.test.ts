import assert from 'node:assert/strict';
import { test } from 'node:test';
import { looksSensitive } from '../src/index.ts';

test('a hole that is still open is kept out of public work, in the words that people use', () => {
  for (const text of [
    'SQL injection in the search',
    'Path traversal when a file is uploaded',
    'There is a security hole in the import',
    'You can bypass the login with an empty name',
    'The server accepts an empty password',
    'Error pages leak session cookies',
    'The log leaks the API token',
    'XSS in the comment field',
    'Fix CVE-2026-12345',
    'Remote code execution through a template',
    'Cross-site scripting in the profile page',
    'Prototype pollution when settings are merged',
    'Heap overflow with a very long name',
    'Unsafe deserialization of the session file',
    'A hardcoded password in the installer',
    'A normal user can become admin',
  ])
    assert.ok(looksSensitive(text), text);
});

test('ordinary work that a maintainer asked for is not mistaken for a hole', () => {
  for (const text of [
    'Describe how to report a security issue',
    'Use dependency injection in the tests',
    'Document the CSRF token',
    'Add a "forgot password" link to the login page',
    'Accept any date format',
    'Bypass the cache when the file is new',
    'The upload leaks memory',
    'Rotate the tokens every month',
    'Skip the permissions check on Windows, where there are none',
    'Text overflows the button on small screens',
    'Redirect the old address to the new page',
    'Escape the quotes in the template',
    'Add a page for the admin',
  ])
    assert.ok(!looksSensitive(text), text);
});

test('a very long text is read quickly', () => {
  const started = performance.now();
  for (const piece of ['leaks a ', 'bypass the ', 'accepts ', 'security '])
    looksSensitive(piece.repeat(20_000));
  assert.ok(performance.now() - started < 1000);
});

test('a line break, a hyphen, another width or an unseen character hides nothing', () => {
  for (const text of [
    'security<br>hole',
    'security  \nhole',
    'security\\\nhole',
    'security-hole',
    'ｓｅｃｕｒｉｔｙ ｈｏｌｅ',
    'secu\u200brity hole',
    'There is a hole in the login.',
    'Fix CVE-2026-12345',
  ])
    assert.ok(looksSensitive(text), JSON.stringify(text));
});

test('look-alike letters, separators and entities hide nothing', () => {
  for (const text of [
    's\u0435curity hole',
    '\u0421VE-2026-1234',
    'security/hole',
    'security_hole',
    'security.hole',
    'security&ensp;hole',
  ])
    assert.ok(looksSensitive(text), JSON.stringify(text));
  for (const text of [
    'Fix the link in docs/security.md',
    'Rename user_name to account_name',
    'Add a space with &nbsp; here',
    '\u041f\u0435\u0440\u0435\u0432\u0435\u0441\u0442\u0438 \u0441\u0442\u0440\u0430\u043d\u0438\u0446\u0443',
  ])
    assert.ok(!looksSensitive(text), JSON.stringify(text));
});

test('a minus sign, and a named dash or soft hyphen, hide nothing', () => {
  for (const text of [
    'CVE\u22122026\u22121234',
    'CVE&minus;2026&minus;1234',
    'CVE&#x2212;2026&#x2212;1234',
    'CVE&hyphen;2026&dash;1234',
    'CVE&ndash;2026&mdash;1234',
    'secu&shy;rity hole',
    'security&nbsp;hole',
    'security&emsp;hole',
    'security&Tab;hole',
    'security&NewLine;hole',
    '`secu&shy;rity hole`',
  ])
    assert.ok(looksSensitive(text), JSON.stringify(text));
  for (const text of ['5 &minus; 3 is 2', 'A well&hyphen;known&shy; word', 'x \u2212 y'])
    assert.ok(!looksSensitive(text), JSON.stringify(text));
});

test('numbered entities, markup and Greek letters hide nothing', () => {
  for (const text of [
    'a vulner&#97;bility',
    'a vulner&#x61;bility',
    '**security** hole',
    '~~security~~ hole',
    '`security` hole',
    '<b>security</b> hole',
    'sec<!-- -->urity hole',
    'sec\u03c5rity hole',
    'security \u0397ole',
    'CVE\u20132026\u20131234',
    'CVE\u20142026\u20141234',
  ])
    assert.ok(looksSensitive(text), JSON.stringify(text));
  for (const text of [
    'Make the **title** bold',
    'Use `<b>` for the heading',
    'Write &#97; for the letter, and keep &#99999999; as it is',
    'A range of 2026&ndash;2027',
  ])
    assert.ok(!looksSensitive(text), JSON.stringify(text));
});
