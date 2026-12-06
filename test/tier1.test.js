import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { runTier1 } from '../src/tier1.js';
import { makeProblem, CHECKS } from '../src/problem.js';
import { config } from '../src/config.js';

const servers = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

const html = (body, head = '') => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
const CHALLENGE = { status: 403, headers: { 'cf-mitigated': 'challenge' }, body: 'blocked' };

async function startSite({ routes = {}, hsts = true, intercept } = {}) {
  const hits = new Map();
  const auths = [];
  let base;
  const server = http.createServer((req, res) => {
    const path = req.url;
    hits.set(path, (hits.get(path) || 0) + 1);
    auths.push(req.headers.authorization || '');
    const defaults = {
      '/sitemap-index.xml': { type: 'application/xml', body: `<sitemapindex><sitemap><loc>${base}/sitemap-0.xml</loc></sitemap></sitemapindex>` },
      '/sitemap-0.xml': { type: 'application/xml', body: `<urlset>${['/', '/ro', '/about'].map((p) => `<url><loc>${base}${p}</loc></url>`).join('')}</urlset>` },
      '/': { type: 'text/html', body: html('<a href="/about">a</a><a href="/ro/">ro</a><a href="/#hero">h</a><h1 id="hero">x</h1>', '<script src="/app.js"></script>') },
      '/ro': { type: 'text/html', body: html('<a href="/about">a</a>', '<script src="/app.js"></script>') },
      '/about': { type: 'text/html', body: html('about', '<script src="/app.js"></script>') },
      '/ro/': { status: 301, headers: { location: '/ro' } },
      '/app.js': { type: 'text/javascript', body: 'console.log(1)' },
      '/llms.txt': { type: 'text/plain', body: 'x' },
      '/llms-full.txt': { type: 'text/plain', body: 'x' },
      '/robots.txt': { type: 'text/plain', body: 'x' },
      '/d429dc8f8022582a2271079a6f5c9d19.txt': { type: 'text/plain', body: 'd429dc8f8022582a2271079a6f5c9d19' },
      '/api/contact.php': (r) => (r.method === 'GET' ? { status: 405, body: 'no' } : { type: 'application/json', body: '{"ok":true}' }),
      '/api/contact-token.php': { type: 'application/json', body: '{"token":"abc"}' },
    };
    let spec = { ...defaults, ...routes }[path];
    if (typeof spec === 'function') spec = spec(req);
    if (intercept && intercept(path)) spec = CHALLENGE;
    spec = spec || { status: 404, body: 'nf' };
    const headers = { ...(hsts ? { 'strict-transport-security': 'max-age=1' } : {}), ...(spec.type ? { 'content-type': spec.type } : {}), ...spec.headers };
    res.writeHead(spec.status || 200, headers);
    res.end(spec.body || '');
  });
  servers.push(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  return { base, hits, auths };
}

const checks = (ps) => ps.map((p) => p.check).sort();

test('healthy site: no problems, normal redirect is fine, shared asset fetched once', async () => {
  const s = await startSite();
  const out = await runTier1({ base: s.base });
  assert.deepEqual(out, []);
  assert.equal(s.hits.get('/app.js'), 1);
  assert.equal(s.hits.get('/about'), 1); // sitemap page + two links share one fetch
});

test('broken link, missing anchor and dead asset are reported once each', async () => {
  const s = await startSite({
    routes: {
      '/': { type: 'text/html', body: html('<a href="/pricing">p</a><a href="/#missing">m</a><a href="/about">a</a>', '<link rel="stylesheet" href="/style.css"><script src="/app.js"></script>') },
      '/ro': { type: 'text/html', body: html('<a href="/pricing">p</a>', '<link rel="stylesheet" href="/style.css">') },
      '/about': { type: 'text/html', body: html('<a href="/pricing">p</a>') },
    },
  });
  const out = await runTier1({ base: s.base });
  assert.deepEqual(checks(out), ['anchor', 'asset', 'link']);
  const link = out.find((p) => p.check === 'link');
  assert.equal(link.url, `${s.base}/pricing`);
  assert.equal(link.job, 'tier1');
  assert.equal(link.severity, 'broken');
  assert.equal(link.foundOn.length, 3);
  assert.equal(out.find((p) => p.check === 'anchor').url, `${s.base}/#missing`);
  assert.equal(out.find((p) => p.check === 'asset').url, `${s.base}/style.css`);
  assert.equal(s.hits.get('/pricing'), 1);
  assert.equal(s.hits.get('/style.css'), 1);
});

test('blocked everywhere (incl. sitemap) gives exactly one monitor_blocked', async () => {
  const s = await startSite({ intercept: () => true });
  const out = await runTier1({ base: s.base });
  assert.equal(out.length, 1);
  assert.equal(out[0].check, 'monitor_blocked');
  assert.equal(out[0].severity, 'check');
  assert.equal(out[0].url, s.base);
});

test('only pages challenged still gives exactly one monitor_blocked', async () => {
  const s = await startSite({ intercept: (p) => ['/', '/ro', '/about'].includes(p) });
  const out = await runTier1({ base: s.base });
  assert.equal(out.length, 1);
  assert.equal(out[0].check, 'monitor_blocked');
});

test('429 on a page is a block, not a broken page', async () => {
  const s = await startSite({ routes: { '/about': { status: 429, body: 'slow' } } });
  const out = await runTier1({ base: s.base });
  assert.deepEqual(checks(out), ['monitor_blocked']);
});

test('empty sitemap gives exactly one sitemap problem (other checks still run)', async () => {
  const s = await startSite({ routes: { '/sitemap-0.xml': { type: 'application/xml', body: '<urlset></urlset>' } } });
  const out = await runTier1({ base: s.base });
  assert.equal(out.length, 1);
  assert.equal(out[0].check, 'sitemap');
  assert.equal(out[0].severity, 'broken');
  assert.equal(s.hits.get('/about') || 0, 0); // page phase skipped
  assert.equal(s.hits.get('/api/contact.php') >= 1, true); // independent checks ran
});

test('unreachable sitemap gives one sitemap problem and independent checks still catch a missing file', async () => {
  const s = await startSite({ routes: { '/sitemap-index.xml': { status: 500, body: 'x' }, '/llms.txt': { status: 404 } } });
  const out = await runTier1({ base: s.base });
  assert.deepEqual(checks(out), ['required_file', 'required_file', 'sitemap']); // llms.txt + sitemap-index.xml itself
});

test('page errors: 404 and redirect loop are problems', async () => {
  const s = await startSite({ routes: { '/ro': { status: 404, body: 'x' }, '/about': { status: 302, headers: { location: '/about' } } } });
  const out = await runTier1({ base: s.base });
  const pages = out.filter((p) => p.check === 'page');
  assert.equal(pages.length, 2);
  assert.ok(pages.some((p) => p.actual === '404'));
  assert.ok(pages.some((p) => p.actual === 'redirect_loop'));
});

test('required file missing or empty, sensitive path exposed, missing HSTS, x-powered-by', async () => {
  const s = await startSite({
    hsts: false,
    routes: { '/robots.txt': { type: 'text/plain', body: '' }, '/.env': { type: 'text/plain', body: 'SECRET=1' }, '/llms-full.txt': { status: 404 } },
  });
  const out = await runTier1({ base: s.base });
  assert.deepEqual(checks(out), ['required_file', 'required_file', 'security_header', 'sensitive_path']);
  const p = await startSite({ routes: { '/': { type: 'text/html', headers: { 'x-powered-by': 'PHP' }, body: html('x') } } });
  assert.deepEqual(checks(await runTier1({ base: p.base })), ['security_header']);
});

test('sensitive path redirecting to a 200 page is not exposure', async () => {
  const s = await startSite({ routes: { '/.env': { status: 301, headers: { location: '/' } } } });
  assert.deepEqual(await runTier1({ base: s.base }), []);
});

test('contact api: GET must be 405, POST must be ok, token must be non-empty', async () => {
  const a = await startSite({ routes: { '/api/contact.php': { type: 'application/json', body: '{"ok":true}' } } });
  assert.deepEqual(checks(await runTier1({ base: a.base })), ['contact_api']);
  const b = await startSite({ routes: { '/api/contact.php': (r) => (r.method === 'GET' ? { status: 405 } : { type: 'application/json', body: '{"ok":false}' }) } });
  assert.deepEqual(checks(await runTier1({ base: b.base })), ['contact_api']);
  const c = await startSite({ routes: { '/api/contact-token.php': { type: 'application/json', body: '{"token":""}' } } });
  assert.deepEqual(checks(await runTier1({ base: c.base })), ['contact_api']);
});

test('injected tls and subdomains run offline', async () => {
  const s = await startSite({ routes: { '/sub-ok': { type: 'text/plain', body: 'x' }, '/sub-redir': { status: 302, headers: { location: '/sub-ok' } } } });
  const subdomains = [`${s.base}/sub-ok`, `${s.base}/sub-redir`, `${s.base}/sub-bad`];
  const ok = await runTier1({ base: s.base, tlsHost: 'x.test', subdomains, tlsFn: async () => 30 });
  assert.deepEqual(checks(ok), ['subdomain']);
  assert.equal(ok[0].url, `${s.base}/sub-bad`);
  const soon = await runTier1({ base: s.base, tlsHost: 'x.test', subdomains: [], tlsFn: async () => 5 });
  assert.deepEqual(checks(soon), ['tls']);
  const err = await runTier1({ base: s.base, tlsHost: 'x.test', subdomains: [], tlsFn: async () => { throw new Error('boom'); } });
  assert.deepEqual(checks(err), ['tls']);
});

test('only: returns just the problems that still fail, with the same ids', async () => {
  const s = await startSite({ routes: { '/about': { type: 'text/html', body: html('<a href="/pricing">p</a><a href="/#missing">m</a>') } } });
  const full = await runTier1({ base: s.base });
  const link = full.find((p) => p.check === 'link');
  const anchor = full.find((p) => p.check === 'anchor');
  assert.ok(link && anchor);
  const fixed = makeProblem({ check: 'link', url: `${s.base}/about`, expected: '2xx', actual: '404', job: 'tier1' });
  const fixedAnchor = makeProblem({ check: 'anchor', url: `${s.base}/#hero`, expected: 'x', actual: 'y', job: 'tier1' });
  const out = await runTier1({ base: s.base, only: [link, fixed, anchor, fixedAnchor] });
  assert.deepEqual(out.map((p) => p.id).sort(), [link.id, anchor.id].sort());
  assert.deepEqual(out.find((p) => p.check === 'link').foundOn, link.foundOn);
});

test('only: sitemap and monitor_blocked problems are re-evaluated', async () => {
  const s = await startSite({ routes: { '/sitemap-0.xml': { type: 'application/xml', body: '<urlset></urlset>' } } });
  const [sm] = await runTier1({ base: s.base });
  assert.equal(sm.check, 'sitemap');
  assert.deepEqual((await runTier1({ base: s.base, only: [sm] })).map((p) => p.id), [sm.id]);
  const mb = makeProblem({ check: 'monitor_blocked', url: s.base, expected: 'e', actual: 'a', job: 'tier1' });
  assert.deepEqual(await runTier1({ base: s.base, only: [mb] }), []);
  const b = await startSite({ intercept: () => true });
  const mb2 = makeProblem({ check: 'monitor_blocked', url: b.base, expected: 'e', actual: 'a', job: 'tier1' });
  assert.deepEqual((await runTier1({ base: b.base, only: [mb2] })).map((p) => p.id), [mb2.id]);
});

test('makeProblem: id is stable, severity/fixable come from CHECKS, no dashes in email copy', () => {
  const a = makeProblem({ check: 'page', url: 'https://x/', expected: '200', actual: '500', job: 'tier1' });
  const b = makeProblem({ check: 'page', url: 'https://x/', expected: '200', actual: '404', job: 'tier1', foundOn: ['a', 'b', 'c', 'd'] });
  assert.equal(a.id, b.id);
  assert.equal(a.id.length, 12);
  assert.equal(b.foundOn.length, 3);
  assert.notEqual(a.id, makeProblem({ check: 'page', url: 'https://x/', viewport: 'mobile', expected: '', actual: '', job: 'tier2' }).id);
  assert.equal(a.fixable, true);
  assert.equal(makeProblem({ check: 'tls', url: 'u', expected: '', actual: '', job: 'tier1' }).fixable, false);
  for (const [k, v] of Object.entries(CHECKS)) {
    for (const f of ['subject', 'what', 'why', 'next']) {
      assert.ok(v[f].length > 0, `${k}.${f}`);
      assert.ok(!/[\u2013\u2014]/.test(v[f]), `${k}.${f}`);
    }
  }
  assert.equal(Object.keys(CHECKS).length, 29);
});

test('only the child sitemap challenged gives exactly one monitor_blocked; index fetched once', async () => {
  const s = await startSite({ intercept: (p) => p === '/sitemap-0.xml' });
  const out = await runTier1({ base: s.base });
  assert.deepEqual(checks(out), ['monitor_blocked']);
  assert.equal(s.hits.get('/sitemap-index.xml'), 1);
});

test('page without content-type is still parsed when body looks like HTML', async () => {
  const s = await startSite({ routes: { '/about': { body: html('<a href="/gone">x</a>') } } });
  assert.deepEqual(checks(await runTier1({ base: s.base })), ['link']);
});

test('only: unknown check is kept as still failing', async () => {
  const s = await startSite();
  const weird = { id: 'abc', check: 'visual', url: s.base, expected: '', actual: '', job: 'tier1' };
  assert.deepEqual((await runTier1({ base: s.base, only: [weird] })).map((p) => p.id), ['abc']);
});

test('anchor: data-id and aria-name attributes do not satisfy an anchor', async () => {
  const s = await startSite({ routes: { '/about': { type: 'text/html', body: html('<a href="/#hero2">x</a>') }, '/': { type: 'text/html', body: html('<div data-id="hero2" aria-name="hero2">') } } });
  assert.deepEqual(checks(await runTier1({ base: s.base })), ['anchor']);
});

test('anchor: a real id still matches next to data-id (lookbehind not broken)', async () => {
  const s = await startSite({ routes: { '/about': { type: 'text/html', body: html('<a href="/#hero2">x</a>') }, '/': { type: 'text/html', body: html('<div data-id="hero2"></div><p class="a" id="hero2">') } } });
  assert.deepEqual(await runTier1({ base: s.base }), []);
});

test('monitor_blocked actual carries blocked count and the first blocked status and url', async () => {
  const s = await startSite({ routes: { '/about': { status: 429, body: 'slow' } } });
  const out = await runTier1({ base: s.base });
  assert.equal(out.length, 1);
  assert.match(out[0].actual, /^\d+ cereri blocate; prima: 429 http/);
  assert.ok(out[0].actual.includes('/about'));
  assert.ok(!/[\u2013\u2014]/.test(out[0].actual));
});

test('target staging passes auth and skips prod-only checks', async () => {
  // A staging-like site: no HSTS, a contact endpoint that misbehaves for the monitor.
  const s = await startSite({
    hsts: false,
    routes: { '/api/contact.php': { status: 500, body: 'x' }, '/api/contact-token.php': { status: 500, body: 'x' } },
  });
  const out = await runTier1({
    base: s.base, auth: 'u:p', skip: config.STAGING_SKIP,
    tlsHost: 'x.test', tlsFn: async () => 1, subdomains: [`${s.base}/sub-bad`],
  });
  assert.deepEqual(out, []);
  assert.ok(s.auths.length > 5);
  assert.ok(s.auths.every((a) => a === `Basic ${Buffer.from('u:p').toString('base64')}`));
  for (const c of ['tls', 'subdomain', 'security_header', 'contact_api']) assert.ok(config.STAGING_SKIP.includes(c), c);
  // The same site without skip reports exactly those checks, so the skip is what hid them.
  const prodLike = await runTier1({ base: s.base, tlsHost: 'x.test', tlsFn: async () => 1, subdomains: [`${s.base}/sub-bad`] });
  assert.deepEqual(checks(prodLike), ['contact_api', 'contact_api', 'security_header', 'subdomain', 'tls']);
  assert.ok(s.auths.slice(-3).every((a) => a === ''));
});

test('only: skipped checks are never re-run or reported', async () => {
  const s = await startSite({ hsts: false });
  const old = makeProblem({ check: 'security_header', url: `${s.base}/`, expected: 'x', actual: 'y', job: 'tier1' });
  assert.deepEqual(await runTier1({ base: s.base, only: [old], skip: config.STAGING_SKIP }), []);
});

test('paths mode: only home plus the given pages, nothing site-wide', async () => {
  const s = await startSite({ routes: { '/about': { type: 'text/html', body: html('<a href="/pricing">p</a>', '<script src="/missing.js"></script>') } } });
  const out = await runTier1({ base: s.base, paths: ['/about', '/gone'], skip: config.STAGING_SKIP });
  assert.deepEqual(out.map((p) => `${p.check} ${p.url}`), [`page ${s.base}/gone`]);
  assert.deepEqual([...s.hits.keys()].sort(), ['/', '/about', '/gone']);
});

test('paths mode: the request cap is hard and a capped run is never clean', async () => {
  const s = await startSite();
  const many = Array.from({ length: 30 }, (_, i) => `/p${i}`);
  const budget = { left: 25 };
  const out = await runTier1({ base: s.base, paths: many, budget });
  const total = [...s.hits.values()].reduce((a, b) => a + b, 0);
  assert.ok(total <= 25, `made ${total} requests`);
  assert.deepEqual(out.map((p) => p.check), ['monitor_blocked']);
  assert.match(out[0].actual, /^incomplete: /);
  // A shared budget that is already spent makes no request at all and still is not clean.
  const again = await runTier1({ base: s.base, paths: ['/about'], budget });
  assert.equal([...s.hits.values()].reduce((a, b) => a + b, 0), total);
  assert.deepEqual(again.map((p) => p.check), ['monitor_blocked']);
});

test('paths mode: redirects count against the cap', async () => {
  const routes = {};
  for (let i = 0; i < 6; i++) routes[`/r${i}`] = { status: 301, headers: { location: `/r${i + 1}` } };
  routes['/r6'] = { type: 'text/html', body: html('end') };
  const s = await startSite({ routes });
  const out = await runTier1({ base: s.base, paths: ['/r0'], budget: { left: 4 } });
  assert.ok([...s.hits.values()].reduce((a, b) => a + b, 0) <= 4);
  assert.deepEqual(out.map((p) => p.check), ['monitor_blocked']);
});

test('non-production run: an unreadable child sitemap is incomplete, never clean', async () => {
  const s = await startSite({ routes: { '/sitemap-0.xml': { status: 404, body: 'nf' } } });
  const stats = {};
  const out = await runTier1({ base: s.base, skip: config.STAGING_SKIP, requirePages: true, stats });
  assert.deepEqual(out.map((p) => p.check), ['monitor_blocked']);
  assert.match(out[0].actual, /^incomplete: sitemap unreadable/);
  assert.equal(out[0].fixable, false);
  assert.equal(stats.pages, 0);
  // Production keeps reporting it as a sitemap problem (the other checks still run).
  assert.deepEqual(checks(await runTier1({ base: s.base })), ['sitemap']);
});

test('non-production run: an empty sitemap is incomplete, never clean', async () => {
  const s = await startSite({ routes: { '/sitemap-0.xml': { type: 'application/xml', body: '<urlset></urlset>' } } });
  const out = await runTier1({ base: s.base, skip: config.STAGING_SKIP, requirePages: true });
  assert.deepEqual(out.map((p) => p.check), ['monitor_blocked']);
  assert.match(out[0].actual, /^incomplete: sitemap unreadable/);
});

test('stats.pages counts the pages that were checked', async () => {
  const s = await startSite();
  const stats = {};
  assert.deepEqual(await runTier1({ base: s.base, requirePages: true, skip: config.STAGING_SKIP, stats }), []);
  assert.equal(stats.pages, 3);
  const smoke = {};
  await runTier1({ base: s.base, paths: ['/about'], stats: smoke });
  assert.equal(smoke.pages, 2);
});

test('paths mode: the deploy marker is fetched within the cap; missing text is incomplete', async () => {
  const s = await startSite({ routes: { '/monitor-build.txt': { type: 'text/plain', body: 'build abc123' } } });
  const budget = { left: 25, cap: 25 };
  assert.deepEqual(await runTier1({ base: s.base, paths: ['/about'], budget, marker: { path: '/monitor-build.txt', text: 'abc123' } }), []);
  assert.equal(s.hits.get('/monitor-build.txt'), 1);
  assert.equal(budget.left, 22); // marker + '/' + '/about'
  const wrong = await runTier1({ base: s.base, paths: ['/about'], marker: { path: '/monitor-build.txt', text: 'def456' } });
  assert.deepEqual(wrong.map((p) => p.check), ['monitor_blocked']);
  assert.equal(wrong[0].actual, 'incomplete: deploy marker missing');
  assert.equal(wrong[0].fixable, false);
  const gone = await runTier1({ base: s.base, paths: ['/about'], marker: { path: '/nope.txt', text: 'x' } });
  assert.equal(gone[0].actual, 'incomplete: deploy marker missing');
});
