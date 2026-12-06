import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { runTier3 } from '../src/tier3.js';
import { makeProblem } from '../src/problem.js';

const servers = [];
after(() => servers.forEach((s) => s.close()));

async function serve(handler) {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${server.address().port}`;
}

// External site: routes map "METHOD /path" or "/path" to { status, body }.
async function startExternal(routes) {
  const hits = [];
  const base = await serve((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    const spec = routes[`${req.method} ${req.url}`] || routes[req.url] || { status: 404 };
    res.writeHead(spec.status || 200);
    res.end(spec.body || '');
  });
  return { base, hits };
}

const page = (links) => `<!doctype html><html><body>${links.map((l) => `<a href="${l}">x</a>`).join('')}</body></html>`;

// Production-like site: sitemap with two blog pages and one non-blog page.
async function startSite({ blog = { '/blog/a': [], '/blog/b': [] }, other = {} } = {}) {
  const pages = { ...Object.fromEntries(Object.entries(blog).map(([k, v]) => [k, page(v)])), ...Object.fromEntries(Object.entries(other).map(([k, v]) => [k, page(v)])) };
  const base = await serve((req, res) => {
    if (req.url === '/sitemap-index.xml') {
      res.writeHead(200, { 'content-type': 'application/xml' });
      return res.end(`<urlset>${Object.keys(pages).map((p) => `<url><loc>${base}${p}</loc></url>`).join('')}</urlset>`);
    }
    if (pages[req.url]) {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(pages[req.url]);
    }
    res.writeHead(404);
    res.end();
  });
  return base;
}

// Staging: records every request and its order together with the injected sleeps.
async function startStaging({ postStatus = 200, postBody = '{"ok":true}', tokenStatus = 200, events = [] } = {}) {
  const posts = [];
  const state = { events, posts, tokenAuth: undefined };
  const base = await serve((req, res) => {
    events.push(`${req.method} ${req.url}`);
    const auth = req.headers.authorization;
    if (req.url === '/api/contact-token.php') {
      state.tokenAuth = auth;
      res.writeHead(tokenStatus, { 'content-type': 'application/json' });
      return res.end(tokenStatus === 200 ? '{"token":"tok123"}' : '{"ok":false}');
    }
    if (req.url === '/api/contact.php' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        posts.push({ auth, body: new URLSearchParams(body), type: req.headers['content-type'] });
        res.writeHead(postStatus, { 'content-type': 'application/json' });
        res.end(postBody);
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  state.base = base;
  return state;
}

const AUTH = 'elvo:secret';
const NOW = () => new Date('2026-12-07T05:30:00Z');
const fast = { sleep: async () => {}, now: NOW };
const checks = (ps) => ps.map((p) => p.check).sort();

test('external 404 on a blog page is an external_link problem with severity check and foundOn', async () => {
  const ext = await startExternal({ '/ok': { status: 200 } });
  const site = await startSite({ blog: { '/blog/a': [`${ext.base}/dead`, `${ext.base}/ok`], '/blog/b': [`${ext.base}/dead`] } });
  const out = await runTier3({ base: site, staging: null, ...fast });
  assert.deepEqual(checks(out), ['external_link']);
  assert.equal(out[0].url, `${ext.base}/dead`);
  assert.equal(out[0].severity, 'check');
  assert.equal(out[0].fixable, false);
  assert.equal(out[0].job, 'tier3');
  assert.equal(out[0].foundOn.length, 2);
  assert.equal(ext.hits.filter((h) => h.endsWith('/dead')).length, 1); // shared link checked once
});

test('410 and 5xx are problems too', async () => {
  const ext = await startExternal({ '/gone': { status: 410 }, '/boom': { status: 503 } });
  const site = await startSite({ blog: { '/blog/a': [`${ext.base}/gone`, `${ext.base}/boom`] } });
  const out = await runTier3({ base: site, staging: null, ...fast });
  assert.deepEqual(checks(out), ['external_link', 'external_link']);
});

test('403 and 429 are unverified, not problems', async () => {
  const ext = await startExternal({ '/waf': { status: 403 }, '/slow': { status: 429 } });
  const site = await startSite({ blog: { '/blog/a': [`${ext.base}/waf`, `${ext.base}/slow`] } });
  const out = await runTier3({ base: site, staging: null, ...fast });
  assert.deepEqual(checks(out), ['external_unverified', 'external_unverified']);
  assert.deepEqual(out.map((p) => p.actual).sort(), ['403', '429']);
  assert.ok(out.every((p) => p.severity === 'check'));
});

test('HEAD 405 then GET 200 is fine, and so is HEAD 501', async () => {
  const ext = await startExternal({ 'HEAD /nohead': { status: 405 }, 'GET /nohead': { status: 200 }, 'HEAD /nohead2': { status: 501 }, 'GET /nohead2': { status: 200 } });
  const site = await startSite({ blog: { '/blog/a': [`${ext.base}/nohead`, `${ext.base}/nohead2`] } });
  const out = await runTier3({ base: site, staging: null, ...fast });
  assert.deepEqual(out, []);
  assert.ok(ext.hits.includes('GET /nohead') && ext.hits.includes('GET /nohead2'));
});

test('redirects (3xx) are fine and only /blog pages are crawled', async () => {
  const ext = await startExternal({ '/ok': { status: 200 } });
  const other = await startExternal({});
  const site = await startSite({ blog: { '/blog/a': [`${ext.base}/ok`] }, other: { '/about': [`${other.base}/dead`] } });
  const out = await runTier3({ base: site, staging: null, ...fast });
  assert.deepEqual(out, []);
  assert.deepEqual(other.hits, []);
});

test('DNS failure is a problem; timeout and other 4xx are unverified', async () => {
  const site = await startSite({ blog: { '/blog/a': ['https://gone.example/a', 'https://slow.example/b', 'https://odd.example/c'] } });
  const answers = {
    'https://gone.example/a': { status: 0, error: 'ENOTFOUND', blocked: false },
    'https://slow.example/b': { status: 0, error: 'timeout', blocked: false },
    'https://odd.example/c': { status: 999, blocked: false },
  };
  const { fetchUrl } = await import('../src/http.js');
  const fetch = async (url, o) => answers[url] || fetchUrl(url, o);
  const out = await runTier3({ base: site, staging: null, fetch, ...fast });
  assert.equal(out.find((p) => p.url === 'https://gone.example/a').check, 'external_link');
  assert.equal(out.find((p) => p.url === 'https://slow.example/b').check, 'external_unverified');
  assert.equal(out.find((p) => p.url === 'https://odd.example/c').check, 'external_unverified');
});

test('a run that finds no blog pages throws instead of passing', async () => {
  const site = await startSite({ blog: {}, other: { '/about': [] } });
  await assert.rejects(() => runTier3({ base: site, staging: null, ...fast }), /blog/);
});

test('blocked site pages give a single monitor_blocked problem', async () => {
  const site = await startSite({ blog: { '/blog/a': ['https://x.example/a'] } });
  const { fetchUrl } = await import('../src/http.js');
  const fetch = async (url, o) => (url.endsWith('/blog/a') ? { status: 403, headers: {}, body: '', blocked: true } : fetchUrl(url, o));
  const out = await runTier3({ base: site, staging: null, fetch, ...fast });
  assert.deepEqual(checks(out), ['monitor_blocked']);
});

// ---- staging form ----
const emptySite = () => startSite({ blog: { '/blog/a': [] } });

test('staging form 200 gives no problem; request carries Basic Auth, token, honeypot and unique email', async () => {
  const st = await startStaging();
  const out = await runTier3({ base: await emptySite(), staging: st.base, stagingAuth: AUTH, ...fast });
  assert.deepEqual(out, []);
  assert.equal(st.posts.length, 1);
  const { auth, body, type } = st.posts[0];
  assert.equal(auth, 'Basic ' + Buffer.from(AUTH).toString('base64'));
  assert.match(type, /application\/x-www-form-urlencoded/);
  assert.equal(body.get('form_token'), 'tok123');
  assert.equal(body.get('website_url'), '');
  assert.equal(body.get('company_name'), '[TEST monitor]');
  assert.equal(body.get('full_name'), 'TEST monitor');
  assert.equal(body.get('business_email'), 'monitor-test+20261207@elvo.io');
  assert.equal(body.get('privacy_consent'), '1');
  assert.ok(body.get('country_region') && body.get('chargers_count') && body.get('how_found'));
});

test('token request carries Basic Auth and the POST waits 4 s after it', async () => {
  const order = [];
  const st = await startStaging({ events: order });
  const sleep = async (ms) => { order.push(`sleep ${ms}`); };
  const out = await runTier3({ base: await emptySite(), staging: st.base, stagingAuth: AUTH, sleep, now: NOW });
  assert.deepEqual(out, []);
  assert.deepEqual(order, ['GET /api/contact-token.php', 'sleep 4000', 'POST /api/contact.php']);
  assert.equal(st.tokenAuth, 'Basic ' + Buffer.from(AUTH).toString('base64'));
});

test('staging form 500 is a broken staging_form problem', async () => {
  const st = await startStaging({ postStatus: 500, postBody: '{"ok":false}' });
  const out = await runTier3({ base: await emptySite(), staging: st.base, stagingAuth: AUTH, ...fast });
  assert.deepEqual(checks(out), ['staging_form']);
  assert.equal(out[0].severity, 'broken');
  assert.equal(out[0].url, `${st.base}/api/contact.php`);
  assert.match(out[0].actual, /500/);
});

test('staging form 422 is broken (contract changed)', async () => {
  const st = await startStaging({ postStatus: 422, postBody: '{"ok":false}' });
  const out = await runTier3({ base: await emptySite(), staging: st.base, stagingAuth: AUTH, ...fast });
  assert.deepEqual(checks(out), ['staging_form']);
  assert.match(out[0].actual, /422/);
});

test('staging token failure is a staging_form problem and no POST is made', async () => {
  const st = await startStaging({ tokenStatus: 500 });
  const out = await runTier3({ base: await emptySite(), staging: st.base, stagingAuth: AUTH, ...fast });
  assert.deepEqual(checks(out), ['staging_form']);
  assert.equal(st.posts.length, 0);
});

test('missing credentials give a check-severity staging_form problem and keep the link results', async () => {
  const ext = await startExternal({});
  const site = await startSite({ blog: { '/blog/a': [`${ext.base}/dead`] } });
  const out = await runTier3({ base: site, staging: 'http://127.0.0.1:1', ...fast });
  assert.deepEqual(checks(out), ['external_link', 'staging_form']);
  const f = out.find((p) => p.check === 'staging_form');
  assert.equal(f.severity, 'check');
  assert.match(f.actual, /STAGING_BASIC_AUTH missing/);
});

test('at most 2 concurrent requests per external host', async () => {
  let running = 0;
  let peak = 0;
  const base = await serve((req, res) => {
    running++;
    peak = Math.max(peak, running);
    setTimeout(() => { running--; res.writeHead(200); res.end(); }, 40);
  });
  const links = Array.from({ length: 8 }, (_, i) => `${base}/l${i}`);
  const site = await startSite({ blog: { '/blog/a': links } });
  const out = await runTier3({ base: site, staging: null, ...fast });
  assert.deepEqual(out, []);
  assert.equal(peak, 2);
});

test('recheck: a 422 is never POSTed again, a 5xx is', async () => {
  const st = await startStaging({ postStatus: 200 });
  const url = `${st.base}/api/contact.php`;
  const mk = (actual) => makeProblem({ check: 'staging_form', url, expected: '200 {ok:true}', actual, job: 'tier3' });
  const site = await emptySite();
  const keep = await runTier3({ base: site, staging: st.base, stagingAuth: AUTH, only: [mk('POST 422')], ...fast });
  assert.equal(st.posts.length, 0);
  assert.deepEqual(keep.map((p) => p.id), [mk('POST 422').id]);
  const again = await runTier3({ base: site, staging: st.base, stagingAuth: AUTH, only: [mk('POST 500')], ...fast });
  assert.equal(st.posts.length, 1);
  assert.deepEqual(again, []);
  const net = await runTier3({ base: site, staging: st.base, stagingAuth: AUTH, only: [mk('POST ECONNRESET')], ...fast });
  assert.equal(st.posts.length, 2);
  assert.deepEqual(net, []);
});

test('recheck of external links does only those URLs and skips the form and the crawl', async () => {
  const st = await startStaging();
  const ext = await startExternal({ '/back': { status: 200 } });
  const mk = (path) => makeProblem({ check: 'external_link', url: `${ext.base}${path}`, expected: '2xx', actual: '404', job: 'tier3', foundOn: ['https://elvo.io/blog/x'] });
  const out = await runTier3({ base: 'http://127.0.0.1:1', staging: st.base, stagingAuth: AUTH, only: [mk('/back'), mk('/still')], ...fast });
  assert.deepEqual(out.map((p) => p.url), [`${ext.base}/still`]);
  assert.deepEqual(out[0].foundOn, ['https://elvo.io/blog/x']);
  assert.equal(st.posts.length, 0);
});
