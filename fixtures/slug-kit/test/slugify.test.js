import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slugify } from '../src/slugify.js';

test('words are joined with dashes', () => {
  assert.equal(slugify('Hello World'), 'hello-world');
});

test('trailing punctuation is dropped', () => {
  assert.equal(slugify('Hello, World!'), 'hello-world');
});
