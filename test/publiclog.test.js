import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicLine } from '../src/publiclog.js';

const p = (check, i, extra = {}) => ({ check, url: `https://elvo.io/secret-${i}`, label: 'x', actual: 'bad', expected: 'ok', ...extra });

test('zero problems', () => {
  assert.equal(publicLine('tier1', []), 'tier1: 0 probleme');
});

test('counts per check, no urls', () => {
  const line = publicLine('tier1', [p('link', 1), p('link', 2), p('asset', 3)]);
  assert.equal(line, 'tier1: 3 probleme (link x2, asset x1); detalii trimise pe email');
  assert.ok(!line.includes('http'));
  assert.ok(!line.includes('elvo.io/'));
  assert.ok(!line.includes('secret'));
});

test('untrusted check or job text cannot leak', () => {
  const line = publicLine('tier1 https://elvo.io/x', [p('https://elvo.io/leak', 1, { actual: 'secret' })]);
  assert.ok(!line.includes('http'));
  assert.ok(!line.includes('elvo.io/'));
  assert.ok(!/[\u2013\u2014]/.test(line));
});

test('security checks collapse into one bucket', () => {
  const line = publicLine('tier1', [p('sensitive_path', 1), p('security_header', 2), p('tls', 3), p('link', 4)]);
  assert.equal(line, 'tier1: 4 probleme (securitate x3, link x1); detalii trimise pe email');
  assert.ok(!/sensitive|header|tls/.test(line));
});

test('publicLine never prints actual or urls of a monitor_blocked problem', () => {
  const line = publicLine('tier1', [{ check: 'monitor_blocked', url: 'https://elvo.io/x', actual: '3 cereri blocate; prima: 429 https://elvo.io/x' }]);
  assert.ok(!line.includes('429'));
  assert.ok(!line.includes('https'));
  assert.ok(!line.includes('cereri'));
});

test('public line counts fixable', () => {
  const two = publicLine('tier1', [p('link', 1, { fixable: true }), p('link', 2, { fixable: true })]);
  assert.equal(two, 'tier1: 2 probleme (link x2); detalii trimise pe email; reparabile automat: 2');
  const mixed = publicLine('tier1', [p('link', 1, { fixable: true }), p('tls', 2, { fixable: false })]);
  assert.match(mixed, /; reparabile automat: 1$/);
  // No suffix when nothing is fixable, so the repair workflow's grep for [1-9] never matches.
  const none = publicLine('tier1', [p('tls', 1, { fixable: false }), p('link', 2)]);
  assert.ok(!none.includes('reparabile'));
  assert.ok(!publicLine('tier1', []).includes('reparabile'));
});
