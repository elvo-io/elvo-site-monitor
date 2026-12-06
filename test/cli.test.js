import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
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

// ---- phase 2: --json-out, --target staging, report-fix ----
const { makeProblem } = await import('../src/problem.js');
const { config } = await import('../src/config.js');

const real = (check = 'link', url = 'https://elvo.io/blog/missing', extra = {}) =>
  makeProblem({ check, url, expected: '2xx', actual: '404', job: 'tier1', foundOn: ['https://elvo.io/about'], ...extra });

test('json-out writes confirmed problems with detail', async () => {
  const s = setup({ runner: async () => [real()] });
  const out = join(s.dir, 'out.json');
  assert.equal(await main(['tier1', '--force', '--no-state', '--dry-run', '--json-out', out], s.deps), 0);
  const j = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(j.job, 'tier1');
  assert.equal(j.target, 'production');
  assert.equal(j.base, 'https://elvo.io');
  assert.equal(j.checkedAt, DUE.toISOString());
  assert.equal(j.blocked, false);
  assert.equal(j.problems.length, 1);
  const p = j.problems[0];
  assert.equal(p.url, 'https://elvo.io/blog/missing');
  assert.equal(p.actual, '404');
  assert.equal(p.fixable, true);
  assert.deepEqual(p.foundOn, ['https://elvo.io/about']);
  assert.equal(s.mails.length, 0);
});

test('json-out keeps only confirmed problems, drops screenshot bytes, flags a blocked run', async () => {
  let n = 0;
  const shot = Buffer.from('\x89PNG....');
  const s = setup({ runner: async () => (n++ === 0 ? [real(), real('overflow', 'https://elvo.io/x', { viewport: 'mobile', screenshot: shot })] : [real('overflow', 'https://elvo.io/x', { viewport: 'mobile', screenshot: shot })]) });
  const out = join(s.dir, 'out.json');
  await main(['tier1', '--force', '--no-state', '--dry-run', '--json-out', out], s.deps);
  const j = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(j.problems.map((p) => p.check), ['overflow']);
  assert.equal(j.problems[0].screenshot, undefined);
  const b = setup({ runner: async () => [real('monitor_blocked', 'https://elvo.io')] });
  const out2 = join(b.dir, 'out.json');
  await main(['tier1', '--force', '--dry-run', '--json-out', out2], b.deps);
  assert.equal(JSON.parse(readFileSync(out2, 'utf8')).blocked, true);
});

test('json-out never logs urls', async () => {
  const s = setup({ runner: async () => [real(), real('asset', 'https://elvo.io/a.css')] });
  const out = join(s.dir, 'out.json');
  await main(['tier1', '--force', '--no-state', '--dry-run', '--json-out', out], s.deps);
  const stdout = s.logs.join('\n');
  assert.ok(!stdout.includes('http'), stdout);
  assert.ok(!stdout.includes(out));
  assert.match(stdout, /^tier1: 2 probleme .*reparabile automat: 2$/m);
});

test('json-out: a stale file is removed first, so a crashed run leaves no file', async () => {
  const s = setup({ runner: async () => { throw new Error('boom'); } });
  const out = join(s.dir, 'out.json');
  writeFileSync(out, '{"problems":[]}');
  assert.equal(await main(['tier1', '--force', '--dry-run', '--json-out', out], s.deps), 1);
  assert.equal(existsSync(out), false);
});

test('target staging passes base, auth and skip list to the runner; the auth never reaches the log', async () => {
  const seen = [];
  const s = setup({ runner: async (opts) => { seen.push(opts); return []; }, extra: { env: { STAGING_BASIC_AUTH: 'u:secretpw' } } });
  const out = join(s.dir, 'out.json');
  assert.equal(await main(['tier1', '--target', 'staging', '--force', '--no-state', '--dry-run', '--json-out', out], s.deps), 0);
  assert.equal(seen[0].base, config.STAGING);
  assert.equal(seen[0].auth, 'u:secretpw');
  assert.deepEqual(seen[0].skip, config.STAGING_SKIP);
  for (const c of ['tls', 'subdomain', 'security_header', 'contact_api', 'chatbot', 'lang_redirect']) assert.ok(config.STAGING_SKIP.includes(c), c);
  const j = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(j.target, 'staging');
  assert.equal(j.base, config.STAGING);
  assert.ok(!JSON.stringify(j).includes('secretpw'));
  assert.ok(!s.logs.join('\n').includes('secretpw'));
});

test('target staging: problems from a skipped check never reach the output even if a runner returns one', async () => {
  const s = setup({ runner: async () => [real('security_header', 'https://staging.elvo.io/')], extra: { env: { STAGING_BASIC_AUTH: 'u:p' } } });
  const out = join(s.dir, 'out.json');
  await main(['tier1', '--target', 'staging', '--force', '--no-state', '--dry-run', '--json-out', out], s.deps);
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')).problems, []);
  assert.deepEqual(s.logs, ['tier1: 0 probleme']);
});

test('target staging without STAGING_BASIC_AUTH, an unknown target, or tier3 is refused', async () => {
  const none = setup({ extra: { env: {} } });
  assert.equal(await main(['tier1', '--target', 'staging', '--force'], none.deps), 2);
  assert.equal(none.calls.runs, 0);
  const bad = setup({ extra: { env: { STAGING_BASIC_AUTH: 'u:p' } } });
  assert.equal(await main(['tier1', '--target', 'dev', '--force'], bad.deps), 2);
  const t3 = setup({ extra: { env: { STAGING_BASIC_AUTH: 'u:p' }, runners: { tier3: async () => [] } } });
  assert.equal(await main(['tier3', '--target', 'staging', '--force'], t3.deps), 2);
  assert.ok(![...none.logs, ...bad.logs, ...t3.logs].join('\n').includes('http'));
});

const fixResult = (extra = {}) => ({
  outcome: 'fixed',
  problems: [real()],
  branch: 'monitor-fix/20261206-abc123',
  summary: 'Am scos linkul către articolul care nu mai există de pe pagina Despre noi',
  changedFiles: ['src/pages/about.astro'],
  runUrl: 'https://github.com/elvo-io/elvo-website/actions/runs/9',
  ...extra,
});

test('report-fix sends the rendered fix report and logs no detail', async () => {
  const s = setup();
  const file = join(s.dir, 'result.json');
  writeFileSync(file, JSON.stringify(fixResult()));
  assert.equal(await main(['report-fix', '--result', file], s.deps), 0);
  assert.equal(s.mails.length, 1);
  assert.equal(s.mails[0].subject, 'elvo.io: am reparat pe site-ul de test: un link de pe site duce la o pagină care nu există');
  assert.deepEqual(s.logs, ['report-fix: trimis']);
});

test('report-fix --dry-run logs only the subject; a missing or broken result sends a failure mail', async () => {
  const s = setup();
  const file = join(s.dir, 'result.json');
  writeFileSync(file, JSON.stringify(fixResult()));
  assert.equal(await main(['report-fix', '--result', file, '--dry-run'], s.deps), 0);
  assert.equal(s.mails.length, 0);
  assert.equal(s.logs.length, 1);
  assert.ok(!s.logs[0].includes('http'));
  writeFileSync(file, '{"outcome":"maybe","problems":[]}');
  assert.equal(await main(['report-fix', '--result', file], s.deps), 1);
  assert.equal(await main(['report-fix', '--result', join(s.dir, 'nope.json')], s.deps), 1);
  assert.equal(s.mails.length, 2);
  assert.ok(s.mails.every((m) => m.subject === 'elvo.io: monitorul are o problemă (site-ul poate fi în regulă)'));
  assert.ok(!s.logs.join('\n').includes('http'));
});

test('base-url: any http(s) base, staging skip list, rehost from elvo.io and staging, no auth for a local copy', async () => {
  const seen = [];
  const s = setup({ runner: async (opts) => { seen.push(opts); return []; }, extra: { env: { STAGING_BASIC_AUTH: 'u:secretpw' } } });
  const out = join(s.dir, 'out.json');
  assert.equal(await main(['tier1', '--base-url', 'http://localhost:8080/', '--force', '--no-state', '--dry-run', '--json-out', out], s.deps), 0);
  assert.equal(seen[0].base, 'http://localhost:8080');
  assert.equal(seen[0].auth, undefined);
  assert.deepEqual(seen[0].skip, config.STAGING_SKIP);
  assert.deepEqual(seen[0].rehostFrom, [config.PROD, config.STAGING]);
  const j = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(j.target, 'base-url');
  assert.equal(j.base, 'http://localhost:8080');
});

test('base-url on the staging host uses STAGING_BASIC_AUTH; bad urls and mixing with --target are refused', async () => {
  const seen = [];
  const s = setup({ runner: async (opts) => { seen.push(opts); return []; }, extra: { env: { STAGING_BASIC_AUTH: 'u:p' } } });
  assert.equal(await main(['tier2', '--base-url', 'https://staging.elvo.io', '--force', '--dry-run'], { ...s.deps, runners: { tier2: s.deps.runners.tier1 } }), 0);
  assert.equal(seen[0].auth, 'u:p');
  for (const bad of ['ftp://x', 'not a url', 'file:///c:/x']) assert.equal(await main(['tier1', '--base-url', bad, '--force'], s.deps), 2, bad);
  assert.equal(await main(['tier1', '--base-url', 'http://localhost:8080', '--target', 'staging', '--force'], s.deps), 2);
  assert.equal(await main(['tier3', '--base-url', 'http://localhost:8080', '--force'], { ...s.deps, runners: { tier3: async () => [] } }), 2);
  assert.equal(seen.length, 1);
});

test('paths: tier1 gets the normalised paths and one shared 25-request budget for the whole run', async () => {
  const seen = [];
  let n = 0;
  const s = setup({ runner: async (opts) => { seen.push(opts); return n++ === 0 ? [real('page', 'https://staging.elvo.io/about')] : []; }, extra: { env: { STAGING_BASIC_AUTH: 'u:p' } } });
  assert.equal(await main(['tier1', '--target', 'staging', '--paths', '/about, https://elvo.io/blog/x?y=1,/about', '--force', '--no-state', '--dry-run'], s.deps), 0);
  assert.deepEqual(seen[0].paths, ['/', '/about', '/blog/x?y=1']);
  assert.equal(seen.length, 2); // first pass + confirmation
  assert.equal(seen[0].budget, seen[1].budget);
  assert.equal(seen[0].budget.left, 25);
  assert.equal(await main(['tier2', '--paths', '/about', '--force'], { ...s.deps, runners: { tier2: async () => [] } }), 2);
  assert.equal(await main(['tier1', '--paths', 'about', '--force'], s.deps), 2);
});

test('paths: a capped run is reported as blocked in the JSON, never as clean', async () => {
  const s = setup({ runner: async () => [real('monitor_blocked', 'https://staging.elvo.io', { actual: 'incomplete: request cap of 25 reached' })], extra: { env: { STAGING_BASIC_AUTH: 'u:p' } } });
  const out = join(s.dir, 'out.json');
  await main(['tier1', '--target', 'staging', '--paths', '/about', '--force', '--no-state', '--dry-run', '--json-out', out], s.deps);
  const j = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(j.blocked, true);
  assert.equal(j.incomplete, true);
  assert.deepEqual(j.paths, ['/', '/about']);
});

// ---- round 3 ----
test('base-url and staging targets require pages; auth only on the https staging origin', async () => {
  const seen = [];
  const s = setup({ runner: async (opts) => { seen.push(opts); return []; }, extra: { env: { STAGING_BASIC_AUTH: 'u:p' } } });
  await main(['tier1', '--base-url', 'http://staging.elvo.io', '--force', '--dry-run'], s.deps);
  assert.equal(seen[0].auth, undefined);
  assert.equal(seen[0].requirePages, true);
  await main(['tier1', '--base-url', 'https://staging.elvo.io:8443', '--force', '--dry-run'], s.deps);
  assert.equal(seen[1].auth, undefined);
  await main(['tier1', '--target', 'staging', '--force', '--dry-run'], s.deps);
  assert.equal(seen[2].requirePages, true);
  await main(['tier1', '--force', '--dry-run'], s.deps);
  assert.equal(seen[3].requirePages, undefined);
});

test('json-out has pagesChecked; zero pages on a non-production target is incomplete', async () => {
  const s = setup({ runner: async (opts) => { if (opts.stats) opts.stats.pages = 0; return []; } });
  const out = join(s.dir, 'out.json');
  await main(['tier1', '--base-url', 'http://localhost:8080', '--force', '--no-state', '--dry-run', '--json-out', out], s.deps);
  const j = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(j.pagesChecked, 0);
  assert.equal(j.incomplete, true);
  const p = setup({ runner: async (opts) => { if (opts.stats) opts.stats.pages = 120; return []; } });
  const out2 = join(p.dir, 'out.json');
  await main(['tier1', '--force', '--no-state', '--dry-run', '--json-out', out2], p.deps);
  const j2 = JSON.parse(readFileSync(out2, 'utf8'));
  assert.equal(j2.pagesChecked, 120);
  assert.equal(j2.incomplete, false);
});

test('expect-marker: parsed for tier1 --paths only', async () => {
  const seen = [];
  const s = setup({ runner: async (opts) => { seen.push(opts); return []; }, extra: { env: { STAGING_BASIC_AUTH: 'u:p' } } });
  assert.equal(await main(['tier1', '--target', 'staging', '--paths', '/about', '--expect-marker', '/monitor-build.txt=abc=123', '--force', '--dry-run'], s.deps), 0);
  assert.deepEqual(seen[0].marker, { path: '/monitor-build.txt', text: 'abc=123' });
  for (const bad of ['monitor-build.txt=abc', '/x=', '/x']) {
    assert.equal(await main(['tier1', '--target', 'staging', '--paths', '/about', '--expect-marker', bad, '--force'], s.deps), 2, bad);
  }
  assert.equal(await main(['tier1', '--target', 'staging', '--expect-marker', '/x=y', '--force'], s.deps), 2);
  assert.equal(seen.length, 1);
});
