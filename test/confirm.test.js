import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirm } from '../src/confirm.js';

const p = (id, actual = 'x') => ({ id, actual });

test('returns only problems that appear again, using fresh objects', async () => {
  const a = p('a', 'old');
  const b = p('b');
  const out = await confirm([a, b], async () => [p('a', 'new')], 0);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'a');
  assert.equal(out[0].actual, 'new');
});

test('ignores recheck items that were not in the original list', async () => {
  const out = await confirm([p('a')], async () => [p('a'), p('z')], 0);
  assert.deepEqual(out.map((x) => x.id), ['a']);
});

test('empty input: no wait, no recheck call', async () => {
  let called = false;
  const out = await confirm([], async () => { called = true; return []; }, 50);
  assert.deepEqual(out, []);
  assert.equal(called, false);
});

test('waits delayMs before rechecking', async () => {
  const t0 = Date.now();
  await confirm([p('a')], async () => [], 60);
  assert.ok(Date.now() - t0 >= 55);
});
