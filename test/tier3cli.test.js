import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main, runTier3Job } from '../src/cli.js';
import { makeProblem } from '../src/problem.js';
import { saveState } from '../src/state.js';

const MON_DUE = new Date('2026-12-07T05:40:00Z'); // Monday 07:40 Bucharest
const SUN_DUE = new Date('2026-12-06T07:10:00Z'); // Sunday 09:10 Bucharest
const T = (check, url, actual = '404') => makeProblem({ check, url, expected: 'e', actual, job: 'tier3' });

function setup({ runner, now = MON_DUE } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cli3-'));
  const mails = [];
  const logs = [];
  const deps = {
    runners: { tier3: runner },
    sendMail: async (m) => { mails.push(m); },
    now: () => now,
    statePath: join(dir, 'state.json'),
    retryDelayMs: 0,
    log: (l) => logs.push(String(l)),
    runUrl: undefined,
  };
  return { deps, mails, logs };
}
const state = (s) => JSON.parse(readFileSync(s.deps.statePath, 'utf8'));

test('tier3: unverified links are never alerted and are stored in state.unverified', async () => {
  const s = setup({ runner: async () => [T('external_unverified', 'https://waf.example/a', '403')] });
  assert.equal(await main(['tier3'], s.deps), 0);
  assert.equal(s.mails.length, 0);
  assert.deepEqual(state(s).unverified.map((u) => [u.url, u.actual]), [['https://waf.example/a', '403']]);
  assert.deepEqual(s.logs, ['tier3: 0 probleme', 'tier3: 1 linkuri externe neverificate']);
  assert.ok(!s.logs.join('').includes('waf.example'));
});

test('tier3: unverified list is replaced on each run, dead links still alert once', async () => {
  let n = 0;
  const s = setup({
    runner: async ({ only } = {}) => {
      if (only) return only;
      n++;
      return n === 1
        ? [T('external_unverified', 'https://a.example/', '403'), T('external_link', 'https://dead.example/')]
        : [T('external_unverified', 'https://b.example/', '429'), T('external_link', 'https://dead.example/')];
    },
  });
  await main(['tier3'], s.deps);
  assert.equal(s.mails.length, 1);
  assert.match(s.mails[0].text, /dead\.example/);
  assert.ok(!s.mails[0].text.includes('a.example'));
  await main(['tier3'], s.deps);
  assert.equal(s.mails.length, 1);
  assert.deepEqual(state(s).unverified.map((u) => u.url), ['https://b.example/']);
});

test('tier3: a monitor_blocked run keeps the previous unverified list', async () => {
  const s = setup({ runner: async () => [T('monitor_blocked', 'https://elvo.io')] });
  saveState({ open: {}, history: [], resolved: [], unverified: [{ url: 'https://old.example/', actual: '403', date: MON_DUE.toISOString() }] }, s.deps.statePath);
  await main(['tier3'], s.deps);
  assert.deepEqual(state(s).unverified.map((u) => u.url), ['https://old.example/']);
});

test('runTier3Job passes only and the staging credentials from the environment', async () => {
  let seen;
  await runTier3Job({ only: [1] }, { runTier3: async (o) => { seen = o; return []; }, env: { STAGING_BASIC_AUTH: 'u:p' } });
  assert.deepEqual(seen, { only: [1], stagingAuth: 'u:p' });
});

test('summary: sends renderSummary with state contents and runs no tier', async () => {
  const s = setup({ runner: async () => { throw new Error('must not run'); }, now: SUN_DUE });
  saveState({ open: {}, history: [{ date: '2026-12-05T05:00:00Z', job: 'tier1', total: 0, broken: 0 }], resolved: [], unverified: [{ url: 'https://waf.example/a', actual: '403', date: '2026-12-05T05:00:00Z' }] }, s.deps.statePath);
  const before = readFileSync(s.deps.statePath, 'utf8');
  assert.equal(await main(['summary'], s.deps), 0);
  assert.equal(s.mails.length, 1);
  assert.match(s.mails[0].subject, /rezumatul/);
  assert.match(s.mails[0].text, /waf\.example/);
  assert.equal(readFileSync(s.deps.statePath, 'utf8'), before); // state untouched
  assert.ok(!s.logs.join('').includes('waf.example'));
});

test('summary: not due without --force; send failure exits 1', async () => {
  const s = setup({ now: MON_DUE });
  assert.equal(await main(['summary'], s.deps), 0);
  assert.equal(s.mails.length, 0);
  const f = setup({ now: SUN_DUE });
  f.deps.sendMail = async () => { throw new Error('smtp down'); };
  assert.equal(await main(['summary'], f.deps), 1);
});

const openEntry = (check, url, job) => ({ ...T(check, url), job, since: '2026-12-01T00:00:00Z' });

for (const job of ['tier3', 'tier1']) {
  test(`${job}: a blocked run alerts the block but keeps the open problems and resolves nothing`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cliblk-'));
    const mails = [];
    const statePath = join(dir, 'state.json');
    const old = openEntry('external_link', 'https://dead.example/', job);
    saveState({ open: { [old.id]: old }, history: [], resolved: [], unverified: [] }, statePath);
    const blocked = makeProblem({ check: 'monitor_blocked', url: 'https://elvo.io', expected: 'e', actual: 'a', job });
    const deps = {
      runners: { [job]: async () => [blocked] },
      sendMail: async (m) => { mails.push(m); },
      now: () => (job === 'tier3' ? MON_DUE : new Date('2026-12-07T05:10:00Z')),
      statePath, retryDelayMs: 0, log: () => {}, runUrl: undefined,
    };
    assert.equal(await main([job], deps), 0);
    assert.equal(mails.length, 1);
    assert.ok(!/rezolvat/i.test(mails[0].subject));
    const st = JSON.parse(readFileSync(statePath, 'utf8'));
    assert.ok(st.open[old.id], 'old problem still open');
    assert.equal(st.open[old.id].since, '2026-12-01T00:00:00Z');
    assert.ok(st.open[blocked.id]);
    assert.deepEqual(st.resolved, []);
    assert.equal(st.history.length, 1);
  });
}
