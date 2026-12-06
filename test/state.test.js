import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadState, saveState, diffState } from '../src/state.js';

const NOW = new Date('2026-12-05T10:00:00Z');
const empty = () => ({ open: {}, history: [], resolved: [], unverified: [] });
const prob = (id, job = 'tier1', extra = {}) => ({
  id, check: 'page', label: 'L', url: `https://elvo.io/${id}`, expected: '200', actual: '500',
  severity: 'broken', fixable: true, job, ...extra,
});

test('new problem goes to newProblems and open with since', () => {
  const r = diffState(empty(), 'tier1', [prob('a')], NOW);
  assert.deepEqual(r.newProblems.map((x) => x.id), ['a']);
  assert.deepEqual(r.stillOpen, []);
  assert.equal(r.next.open.a.since, NOW.toISOString());
  assert.equal(r.next.history.length, 1);
  assert.deepEqual(r.next.history[0], { date: NOW.toISOString(), job: 'tier1', total: 1, broken: 1 });
});

test('same id next run is stillOpen with original since', () => {
  const first = diffState(empty(), 'tier1', [prob('a')], new Date('2026-12-04T10:00:00Z'));
  const r = diffState(first.next, 'tier1', [prob('a', 'tier1', { actual: '503' })], NOW);
  assert.deepEqual(r.newProblems, []);
  assert.deepEqual(r.stillOpen.map((x) => x.id), ['a']);
  assert.equal(r.next.open.a.since, '2026-12-04T10:00:00.000Z');
  assert.equal(r.next.open.a.actual, '503');
});

test('missing id from same job is resolved', () => {
  const first = diffState(empty(), 'tier1', [prob('a')], NOW);
  const r = diffState(first.next, 'tier1', [], NOW);
  assert.deepEqual(r.resolved.map((x) => x.id), ['a']);
  assert.equal(r.next.open.a, undefined);
  assert.deepEqual(r.next.resolved[0], { id: 'a', check: 'page', url: 'https://elvo.io/a', date: NOW.toISOString() });
});

test('missing id from another job stays open', () => {
  const first = diffState(empty(), 'tier1', [prob('a', 'tier1')], NOW);
  const r = diffState(first.next, 'tier2', [], NOW);
  assert.deepEqual(r.resolved, []);
  assert.ok(r.next.open.a);
});

test('entries older than 8 days are pruned, newer kept', () => {
  const s = empty();
  s.history = [
    { date: '2026-11-20T00:00:00.000Z', job: 'tier1', total: 0, broken: 0 },
    { date: '2026-12-01T00:00:00.000Z', job: 'tier1', total: 0, broken: 0 },
  ];
  s.resolved = [
    { id: 'o', label: 'L', url: 'u', date: '2026-11-20T00:00:00.000Z' },
    { id: 'n', label: 'L', url: 'u', date: '2026-12-04T00:00:00.000Z' },
  ];
  s.unverified = [
    { url: 'u1', actual: 'x', date: '2026-11-20T00:00:00.000Z' },
    { url: 'u2', actual: 'x', date: '2026-12-04T00:00:00.000Z' },
  ];
  const r = diffState(s, 'tier1', [], NOW);
  assert.equal(r.next.history.length, 2);
  assert.ok(r.next.history.every((h) => h.date >= '2026-11-27'));
  assert.deepEqual(r.next.resolved.map((x) => x.id), ['n']);
  assert.deepEqual(r.next.unverified.map((x) => x.url), ['u2']);
});

test('history counts broken only', () => {
  const r = diffState(empty(), 'tier1', [prob('a'), prob('b', 'tier1', { severity: 'check' })], NOW);
  assert.equal(r.next.history[0].total, 2);
  assert.equal(r.next.history[0].broken, 1);
});

test('screenshot Buffers are not stored in open', () => {
  const r = diffState(empty(), 'tier2', [prob('a', 'tier2', { screenshot: Buffer.from('png') })], NOW);
  assert.equal('screenshot' in r.next.open.a, false);
  assert.equal(r.newProblems[0].screenshot.length, 3);
});

test('diffState is pure: input state not mutated', () => {
  const s = diffState(empty(), 'tier1', [prob('a')], NOW).next;
  const snap = JSON.stringify(s);
  diffState(s, 'tier1', [prob('b')], NOW);
  assert.equal(JSON.stringify(s), snap);
});

test('unverified is left untouched', () => {
  const s = empty();
  s.unverified = [{ url: 'u', actual: 'x', date: '2026-12-04T00:00:00.000Z' }];
  const r = diffState(s, 'tier3', [], NOW);
  assert.deepEqual(r.next.unverified, s.unverified);
});

test('load: missing file gives empty state', () => {
  assert.deepEqual(loadState(join(tmpdir(), 'nope-' + Date.now(), 's.json')), empty());
});

test('load: unparsable file gives empty state', () => {
  const d = mkdtempSync(join(tmpdir(), 'st-'));
  const f = join(d, 's.json');
  writeFileSync(f, '{not json');
  assert.deepEqual(loadState(f), empty());
  rmSync(d, { recursive: true });
});

test('load: fills defaults for partial file', () => {
  const d = mkdtempSync(join(tmpdir(), 'st-'));
  const f = join(d, 's.json');
  writeFileSync(f, JSON.stringify({ open: { a: { id: 'a' } } }));
  const s = loadState(f);
  assert.deepEqual(s.unverified, []);
  assert.deepEqual(s.history, []);
  assert.ok(s.open.a);
  rmSync(d, { recursive: true });
});

test('save creates directory and round-trips', () => {
  const d = mkdtempSync(join(tmpdir(), 'st-'));
  const f = join(d, 'sub', 'dir', 's.json');
  const s = diffState(empty(), 'tier1', [prob('a')], NOW).next;
  saveState(s, f);
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), s);
  assert.deepEqual(loadState(f), s);
  rmSync(d, { recursive: true });
});

test('real problems plus monitor_blocked: real ones alert, nothing is resolved', () => {
  const st = diffState(empty(), 'tier1', [prob('old')], new Date('2026-12-04T10:00:00Z')).next;
  const mb = prob('mb', 'tier1', { check: 'monitor_blocked', severity: 'check' });
  const r = diffState(st, 'tier1', [prob('new'), mb], NOW);
  assert.deepEqual(r.newProblems.map((x) => x.id).sort(), ['mb', 'new']);
  assert.deepEqual(r.resolved, []);
  assert.ok(r.next.open.old);
});
