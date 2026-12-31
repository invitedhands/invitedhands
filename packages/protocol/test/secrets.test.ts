import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redactSecrets } from '../src/index.ts';

const line = (word: string): string => `-----${word} RSA PRIVATE ${'KEY'}-----`;
const GONE = '[removed: private key block]';
const body = 'MIIEowIBAAKCAQEAx4UbaDzY5xjW6hc9';

test('a private key goes with everything that belongs to it, and the words around it stay', () => {
  const cases: [string, string][] = [
    [`Before\n${line('BEGIN')}\n${body}\n${body}\nqL8=\n${line('END')}\nafter`, `Before\n${GONE}\nafter`],
    [`Before ${line('BEGIN')}\n${body}\nqL8=\nafter it`, `Before ${GONE}\nafter it`],
    [`"${line('BEGIN')}\\n${body}\\n" is wrong`, `"${GONE}\\n" is wrong`],
    [`The line ${line('BEGIN')} starts a key`, `The line ${GONE} starts a key`],
    [`${line('BEGIN')}${body}${line('END')} and ${line('BEGIN')}\n${body}`, `${GONE} and ${GONE}`],
  ];
  for (const [text, expected] of cases) assert.equal(redactSecrets(text), expected);
});

test('a text full of first lines is cleaned in a moment', () => {
  for (const unit of [line('BEGIN'), `${line('BEGIN')}\n${body} `, `${line('BEGIN')}"`, 'A'.repeat(15)]) {
    const text = line('BEGIN') + unit.repeat(400_000 / unit.length);
    const start = process.cpuUsage();
    redactSecrets(text);
    const { user, system } = process.cpuUsage(start);
    assert.ok((user + system) / 1000 < 1500, `${unit.slice(0, 20)}: ${(user + system) / 1000} ms`);
  }
});
