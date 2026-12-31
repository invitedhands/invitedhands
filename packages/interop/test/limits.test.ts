import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Policy } from '@invitedhands/protocol';
import type { Limits } from '../src/index.ts';
import { tighten } from '../src/limits.ts';
import { pathToGlobs, protectedGlob } from '../src/text.ts';
import { NATIVE, native } from './helpers.ts';

/** Our policy next to the rules of another file: what is left, or why nothing is. */

const [, own] = await native(NATIVE);
assert.ok(own.ok);
const { policy } = own;
const allowing = (...paths: string[]): Policy => ({
  ...policy,
  changes: { ...policy.changes, allowed_paths: paths },
});
const signing = (sign_off: Policy['submission']['sign_off']): Policy => ({
  ...policy,
  submission: { ...policy.submission, sign_off },
});

test('two sets of rules that cannot both be kept leave nothing, and one sentence says why', () => {
  const many = Array.from({ length: 400 }, (_, index) => `folder-${index}/**`);
  const cases: [Policy, Limits, RegExp][] = [
    // Whatever was dropped to make it fit would not be protected any more.
    [policy, { protected_paths: many }, /do not fit in one policy/],
    [allowing('a/**'), { allowed_paths: ['b/**'] }, /nothing in common/],
    // Whether a name fits both patterns is not decided by comparing their beginnings.
    [allowing('a*/**'), { allowed_paths: ['a*/b.md'] }, /nothing in common/],
    [signing('dco'), { sign_off: 'cla' }, /asks for cla and the other policy asks for dco/],
    [policy, { max_active: 0 }, /a limit of 0/],
    [policy, { max_files: 0 }, /a limit of 0/],
    [policy, { max_diff_lines: 0 }, /a limit of 0/],
  ];
  for (const [mine, limits, why] of cases) assert.match(tighten(mine, limits).problem ?? '', why);
});

test('a signature that one of them asks for, or both, is asked for', () => {
  for (const [mine, theirs, both] of [
    ['none', 'cla', 'cla'],
    ['dco', 'dco', 'dco'],
    ['dco', undefined, 'dco'],
  ] as const) {
    const { policy: found } = tighten(signing(mine), theirs ? { sign_off: theirs } : {});
    assert.equal(found?.submission.sign_off, both);
  }
});

test('a path of another format is read exactly, or not at all', () => {
  const cases: [string, string[] | null, string | null][] = [
    ['docs/', ['docs/**'], 'docs/**'],
    ['./docs', ['docs', 'docs/**'], 'docs/**'],
    ['../x/', null, null],
    ['a/../../x', null, null],
    // In some formats, brackets and braces stand for several names.
    ['src/[ab]/', null, null],
    ['src/{a,b}', null, null],
    ['!src', null, null],
  ];
  for (const [entry, allowed, isProtected] of cases) {
    assert.deepEqual(pathToGlobs(entry), allowed, entry);
    assert.equal(protectedGlob(entry), isProtected, entry);
  }
});
