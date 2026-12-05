import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli.js';

const DUE = new Date('2026-12-07T05:10:00Z'); // 07:10 Bucharest
const NOT_DUE = new Date('2026-12-07T10:00:00Z');

const prob = (id = 'p1') => ({
  id, job: 'tier1', check: 'http_status', severity: 'broken',
  url: 'https://secret.example/page', label: 'Pagina', expected: '200', actual: '500',
});

function setup({ runner, now = DUE, sendMail, extra = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cli-'));
  const mails = [];
  const logs = [];
  const calls = { runs: 0 };
  const deps = {
    runners: { tier1: runner || (async () => { calls.runs++; return [prob()]; }) },
    sendMail: sendMail || (async (m) => { mails.push(m); }),
    now: () => now,
    statePath: join(dir, 'state.json'),
    retryDelayMs: 0,
    log: (l) => logs.push(String(l)),
    runUrl: 'https://github.com/x/y/actions/runs/1',
    ...extra,
  };
  return { deps, mails, logs, calls, dir };
}

test('not due and no --force: returns 0 without running', async () => {
  let ran = false;
  const s = setup({ now: NOT_DUE, runner: async () => { ran = true; return []; } });
  assert.equal(await main(['tier1'], s.deps), 0);
  assert.equal(ran, false);
  assert.deepEqual(s.logs, ['tier1: nu e ora programata']);
  assert.equal(s.mails.length, 0);
});

test('--force runs even when not due', async () => {
  const s = setup({ now: NOT_DUE, runner: async () => [] });
  assert.equal(await main(['tier1', '--force'], s.deps), 0);
  assert.deepEqual(s.logs, ['tier1: 0 probleme']);
});

test('1 confirmed new problem: 1 mail, exit 0, public line only', async () => {
  const s = setup();
  assert.equal(await main(['tier1'], s.deps), 0);
  assert.equal(s.mails.length, 1);
  assert.ok(existsSync(s.deps.statePath));
  const out = s.logs.join('\n');
  assert.match(out, /^tier1: 1 probleme/);
  assert.ok(!out.includes('://'));
});

test('same problem on next run: no second mail', async () => {
  const s = setup();
  await main(['tier1'], s.deps);
  assert.equal(await main(['tier1'], s.deps), 0);
  assert.equal(s.mails.length, 1);
});

test('problem that does not reproduce on recheck is not alerted', async () => {
  let n = 0;
  const s = setup({ runner: async () => (n++ === 0 ? [prob()] : []) });
  assert.equal(await main(['tier1'], s.deps), 0);
  assert.equal(s.mails.length, 0);
  assert.deepEqual(s.logs, ['tier1: 0 probleme']);
});

test('resolved problem sends a mail', async () => {
  let fail = true;
  const s = setup({ runner: async () => (fail ? [prob()] : []) });
  await main(['tier1'], s.deps);
  fail = false;
  assert.equal(await main(['tier1'], s.deps), 0);
  assert.equal(s.mails.length, 2);
});

test('mailer that throws: returns 1 with fixed line', async () => {
  const s = setup({ sendMail: async () => { throw new Error('smtp down https://x'); } });
  assert.equal(await main(['tier1'], s.deps), 1);
  assert.ok(s.logs.includes('tier1: emailul nu a putut fi trimis'));
  assert.ok(!s.logs.join('\n').includes('smtp down'));
});

test('runner that throws: failure mail attempted, returns 1, nothing public leaks', async () => {
  const s = setup({ runner: async () => { throw new Error('boom https://secret.example'); } });
  assert.equal(await main(['tier1'], s.deps), 1);
  assert.equal(s.mails.length, 1);
  const out = s.logs.join('\n');
  assert.equal(out, 'tier1: monitorul a esuat; detalii trimise pe email');
  assert.ok(!out.includes('http'));
  assert.ok(!out.includes('boom'));
});

test('runner throws and failure mail also fails: still returns 1', async () => {
  const s = setup({
    runner: async () => { throw new Error('x'); },
    sendMail: async () => { throw new Error('y'); },
  });
  assert.equal(await main(['tier1'], s.deps), 1);
  assert.deepEqual(s.logs, ['tier1: monitorul a esuat; detalii trimise pe email']);
});

test('unknown job: returns 2, no mail', async () => {
  const s = setup();
  assert.equal(await main(['nope'], s.deps), 2);
  assert.equal(s.mails.length, 0);
  assert.equal(s.logs.length, 1);
});

test('--no-state alerts the same problem in two runs and writes no state', async () => {
  const s = setup();
  assert.equal(await main(['tier1', '--no-state'], s.deps), 0);
  assert.equal(await main(['tier1', '--no-state'], s.deps), 0);
  assert.equal(s.mails.length, 2);
  assert.equal(existsSync(s.deps.statePath), false);
});

test('--dry-run prints problems, sends no mail, saves no state', async () => {
  const s = setup();
  assert.equal(await main(['tier1', '--dry-run'], s.deps), 0);
  assert.equal(s.mails.length, 0);
  assert.equal(existsSync(s.deps.statePath), false);
  const out = s.logs.join('\n');
  assert.ok(out.includes('http_status'));
  assert.ok(out.includes('https://secret.example/page'));
});

test('nothing new and nothing resolved: sends nothing but state is saved', async () => {
  const s = setup({ runner: async () => [] });
  assert.equal(await main(['tier1'], s.deps), 0);
  assert.equal(s.mails.length, 0);
  assert.ok(existsSync(s.deps.statePath));
});

test('failed alert mail leaves the state file unchanged', async () => {
  const s = setup();
  await main(['tier1', '--no-state'], s.deps); // no state written
  assert.equal(existsSync(s.deps.statePath), false);
  const failing = { ...s.deps, sendMail: async () => { throw new Error('down'); } };
  assert.equal(await main(['tier1'], failing), 1);
  assert.equal(existsSync(s.deps.statePath), false);
  // with an existing state, it must stay byte-identical
  assert.equal(await main(['tier1'], s.deps), 0);
  const before = readFileSync(s.deps.statePath, 'utf8');
  let fail = false;
  const flip = { ...s.deps, runners: { tier1: async () => (fail ? [] : [prob()]) }, sendMail: async () => { throw new Error('down'); } };
  fail = true; // problem resolves -> resolved mail needed -> mail fails
  assert.equal(await main(['tier1'], flip), 1);
  assert.equal(readFileSync(s.deps.statePath, 'utf8'), before);
});

test('inherited names such as toString are unknown jobs', async () => {
  const s = setup();
  assert.equal(await main(['toString'], s.deps), 2);
});
