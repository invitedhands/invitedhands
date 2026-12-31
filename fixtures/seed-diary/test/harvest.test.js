import assert from 'node:assert/strict';
import { test } from 'node:test';
import { harvestDay } from '../src/harvest.js';

test('counts the days from sowing', () => {
  assert.equal(harvestDay('2027-04-01', 60), '2027-05-31');
});

test('refuses what is not a day', () => {
  assert.throws(() => harvestDay('spring', 60), RangeError);
});
