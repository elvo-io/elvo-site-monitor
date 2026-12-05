import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDue } from '../src/timeguard.js';

test('tier1 due at 07:03 EET', () => {
  assert.equal(isDue('tier1', new Date('2026-12-07T05:03:00Z')), true);
});
test('tier1 not due at 06:03 EET', () => {
  assert.equal(isDue('tier1', new Date('2026-12-07T04:03:00Z')), false);
});
test('tier1 due at 07:05 EEST (summer)', () => {
  assert.equal(isDue('tier1', new Date('2026-07-07T04:05:00Z')), true);
});
test('tier1 also due at 17:10 local', () => {
  assert.equal(isDue('tier1', new Date('2026-12-07T15:10:00Z')), true);
});
test('tier1 due at 07:00 local (window start)', () => {
  assert.equal(isDue('tier1', new Date('2026-12-07T05:00:00Z')), true);
});
test('tier1 due at 07:54 local (last minute of 55 min window)', () => {
  assert.equal(isDue('tier1', new Date('2026-12-07T05:54:00Z')), true);
});
test('tier1 not due at 07:55 local (outside 55 min window)', () => {
  assert.equal(isDue('tier1', new Date('2026-12-07T05:55:00Z')), false);
});
test('summary due Sunday 09:10 local', () => {
  assert.equal(isDue('summary', new Date('2026-12-06T07:10:00Z')), true);
});
test('summary not due on Monday', () => {
  assert.equal(isDue('summary', new Date('2026-12-07T07:10:00Z')), false);
});
test('tier3 due Monday 07:30 local', () => {
  assert.equal(isDue('tier3', new Date('2026-12-07T05:30:00Z')), true);
});
test('tier3 not due Tuesday 07:30 local', () => {
  assert.equal(isDue('tier3', new Date('2026-12-08T05:30:00Z')), false);
});
test('tier2 due 07:15 local', () => {
  assert.equal(isDue('tier2', new Date('2026-12-07T05:20:00Z')), true);
});
test('unknown job throws', () => {
  assert.throws(() => isDue('nope', new Date()));
});
