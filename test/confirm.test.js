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

const blocked = (actual = 'b') => ({ id: 'mb', check: 'monitor_blocked', actual });

test('blocked first pass: full re-run (null), then normal confirm of its result', async () => {
  const calls = [];
  const out = await confirm([blocked()], async (arg) => {
    calls.push(arg);
    return arg === null ? [p('a', 'run2')] : [p('a', 'run3'), p('z')];
  }, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0], null);
  assert.deepEqual(calls[1].map((x) => x.id), ['a']);
  assert.deepEqual(out.map((x) => [x.id, x.actual]), [['a', 'run3']]);
});

test('blocked first pass, re-run blocked again: exactly the newest blocked problem', async () => {
  let n = 0;
  const out = await confirm([blocked('old')], async () => { n++; return [blocked('new')]; }, 0);
  assert.equal(n, 1);
  assert.deepEqual(out, [blocked('new')]);
});

test('blocked first pass, clean re-run: nothing to confirm, no second recheck', async () => {
  let n = 0;
  const out = await confirm([blocked()], async () => { n++; return []; }, 0);
  assert.deepEqual(out, []);
  assert.equal(n, 1);
});

test('blocked first pass: worst case is two waits', async () => {
  const t0 = Date.now();
  await confirm([blocked()], async (arg) => (arg === null ? [p('a')] : []), 60);
  const dt = Date.now() - t0;
  assert.ok(dt >= 115, `waited ${dt}`);
});

test('blocked recheck: first-pass problems stay confirmed, plus the blocked problem', async () => {
  const out = await confirm([p('a', 'seen'), p('b')], async () => [blocked()], 0);
  assert.deepEqual(out.map((x) => x.id), ['a', 'b', 'mb']);
  assert.equal(out[0].actual, 'seen');
});
