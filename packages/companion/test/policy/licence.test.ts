import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import { Folder } from '../../src/discovery/folder.ts';
import { localLicence } from '../../src/policy/licence.ts';
import { ROOT } from '../cli/helpers.ts';
import { write } from '../draft/projects.ts';
import { mit } from '../licence-text.ts';

/** Whether a licence is one of the usual ones, unchanged. Everything that adds terms of its own is none of them. */

const APACHE = readFileSync(`${ROOT}LICENSE`, 'utf8');
const nameOf = (t: TestContext, text: string): string | null =>
  localLicence(new Folder(write(t, { LICENSE: text })))?.name ?? null;

test('the usual text is recognised, whoever owns it and with or without the last full stop', (t) => {
  assert.equal(nameOf(t, mit('Copyright (c) 2026 Ada')), 'MIT License');
  assert.equal(nameOf(t, mit('Copyright (c) 2019 Ada\nCopyright © 2026 Grace and others')), 'MIT License');
  assert.equal(nameOf(t, mit('Copyright (c) 2026 Ada').replace(/\.\n$/, '')), 'MIT License');
  assert.equal(nameOf(t, `# ${mit('Copyright (c) 2026 Ada').replaceAll('\n', '\r\n')}`), 'MIT License');
  assert.equal(nameOf(t, APACHE), 'Apache License 2.0');
});

test('one sentence more, before or after it, and it is not that licence any more', (t) => {
  const more = 'No company with more than ten employees may use this software for any commercial purpose.';
  for (const text of [mit('Copyright (c) 2026 Ada'), APACHE])
    for (const changed of [`${text}\n${more}\n`, `${more}\n\n${text}`])
      assert.equal(nameOf(t, changed), null);
});
