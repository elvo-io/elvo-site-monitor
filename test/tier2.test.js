import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTier2, samplePages } from '../src/tier2.js';
import { config } from '../src/config.js';

const servers = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

const rules = Array.from({ length: 80 }, (_, i) => `.c${i}{color:#${(100 + i).toString().padStart(6, '0')}}`).join('');
const STYLE = `<style>${rules} body{margin:0;font-family:Inter,sans-serif} header{height:60px} footer{height:80px}</style>`;
// The third-party script must be aborted by the monitor and must not become a console problem.
const THIRD = '<script src="https://www.clarity.ms/tag/x"></script>';
const page = (body, head = STYLE, chrome = true) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8">${head}${THIRD}</head><body>${chrome ? '<header>H</header>' : ''}<main>${body}</main>${chrome ? '<footer>F</footer>' : ''}</body></html>`;

const HOME = page(`
  <button id="lang-toggle" onclick="document.getElementById('lang-dropdown').hidden=false">Lang</button>
  <div id="lang-dropdown" hidden><a href="/de">de</a><a href="/ro">ro</a><a href="/uk">uk</a></div>
  <button class="faq-question" aria-expanded="false" onclick="this.setAttribute('aria-expanded','true')">Q</button>
  <a href="https://my.elvo.io/auth/login">Start</a>
  <button class="chat-fab" onclick="document.getElementById('chat-panel').hidden=false">chat</button>
  <div id="chat-panel" hidden>panel</div>
  <script>
    var l=(navigator.languages||[]).join(',');
    if(location.pathname==='/' && l.indexOf('ro')===0) location.replace('/ro');
  </script>`);

async function startSite(extra = {}, { auth } = {}) {
  const hits = new Map();
  const routes = {
    '/ok.html': { body: page('<h1>ok</h1>') },
    '/nocss.html': { body: page('<h1>no css</h1>', '') },
    '/wide.html': { body: page('<div style="width:2000px;height:10px;background:red"></div>') },
    '/broken-img.html': { body: page('<img src="/missing.png" alt="x" width="20" height="20">') },
    '/error.html': { body: page('<script>throw new Error("boom")</script>') },
    '/nochrome.html': { body: page('<h1>x</h1>', STYLE + '<style>header,footer{display:none}</style>') },
    '/badfont.html': { body: page('<h1>x</h1>', STYLE + '<style>@font-face{font-family:Inter;src:url(/nofont.woff2)}</style>') },
    '/missing-probe': { status: 404, body: page('<h1>not found</h1>') },
    '/': { body: HOME },
    '/de': { body: page('de').replace('lang="en"', 'lang="de"') },
    '/ro': { body: page('ro').replace('lang="en"', 'lang="ro"') },
    '/uk': { body: page('Price GBP 3.45') },
    '/contact': { body: page('<input id="contact-form_token" value=""><script>setTimeout(function(){document.getElementById("contact-form_token").value="tok"},100)</script>') },
    '/sitemap-index.xml': { type: 'application/xml', body: '<urlset></urlset>' },
    ...extra,
  };
  const server = http.createServer((req, res) => {
    hits.set(req.url, (hits.get(req.url) || 0) + 1);
    if (auth && req.headers.authorization !== `Basic ${Buffer.from(auth).toString('base64')}`) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="staging"', 'content-type': 'text/html' });
      res.end('auth required');
      return;
    }
    const spec = routes[req.url] || { status: 404, body: 'nf' };
    res.writeHead(spec.status || 200, { 'content-type': spec.type || 'text/html', ...spec.headers });
    res.end(spec.body || '');
  });
  servers.push(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, hits };
}

const shotDir = () => mkdtempSync(join(tmpdir(), 'shots-'));
const run = (s, path, extra = {}) => runTier2({ base: s.base, pages: [`${s.base}${path}`], shotDir: shotDir(), ...extra });
const checks = (ps) => [...new Set(ps.map((p) => p.check))].sort();

test('ok page gives 0 problems (third-party script is aborted without a console problem)', async () => {
  const s = await startSite();
  assert.deepEqual(await run(s, '/ok.html'), []);
});

test('no stylesheet gives render_css', async () => {
  const s = await startSite();
  const out = await run(s, '/nocss.html');
  assert.ok(checks(out).includes('render_css'));
  assert.equal(out[0].job, 'tier2');
});

test('2000px wide element gives overflow on mobile and carries viewport and a PNG', async () => {
  const s = await startSite();
  const out = await run(s, '/wide.html');
  const o = out.find((p) => p.check === 'overflow' && p.viewport === 'mobile');
  assert.ok(o);
  assert.equal(o.screenshot.subarray(1, 4).toString(), 'PNG');
});

test('broken image gives image', async () => {
  const s = await startSite();
  assert.ok(checks(await run(s, '/broken-img.html')).includes('image'));
});

test('uncaught page error gives console', async () => {
  const s = await startSite();
  const out = await run(s, '/error.html');
  assert.ok(out.some((p) => p.check === 'console' && /boom/.test(p.actual)));
});

test('hidden header and footer give chrome', async () => {
  const s = await startSite();
  assert.ok(checks(await run(s, '/nochrome.html')).includes('chrome'));
});

test('font face that fails to load gives render_font', async () => {
  const s = await startSite();
  assert.ok(checks(await run(s, '/badfont.html')).includes('render_font'));
});

test('404 probe that still renders header and footer is fine; a 200 probe is a problem', async () => {
  const s = await startSite({ '/200-probe': { body: page('x') } });
  assert.deepEqual(await run(s, '/missing-probe', { expect404: [`${s.base}/missing-probe`] }), []);
  assert.deepEqual(checks(await run(s, '/200-probe', { expect404: [`${s.base}/200-probe`] })), ['page']);
});

test('screenshots are written to the local shot directory', async () => {
  const s = await startSite();
  const dir = shotDir();
  await runTier2({ base: s.base, pages: [`${s.base}/wide.html`], shotDir: dir });
  assert.ok(readdirSync(dir).some((f) => f.endsWith('.png')));
});

test('feature checks pass on a healthy homepage', async () => {
  const s = await startSite();
  assert.deepEqual(await runTier2({ base: s.base, pages: [`${s.base}/`], shotDir: shotDir() }), []);
});

test('broken FAQ, CTA and chat on the homepage are reported', async () => {
  const bad = page(`<button id="lang-toggle" onclick="document.getElementById('lang-dropdown').hidden=false">L</button>
    <div id="lang-dropdown" hidden><a href="/de">de</a><a href="/ro">ro</a><a href="/uk">uk</a></div>
    <button class="faq-question" aria-expanded="false">Q</button><button class="chat-fab">chat</button><div id="chat-panel" hidden></div>
    <script>if(location.pathname==='/' && (navigator.languages||[])[0]==='ro-RO') location.replace('/ro')</script>`);
  const s = await startSite({ '/': { body: bad } });
  const out = await runTier2({ base: s.base, pages: [`${s.base}/`], shotDir: shotDir() });
  assert.deepEqual(checks(out), ['chat_widget', 'cta', 'faq']);
});

test('missing language redirect and contact token are reported', async () => {
  const s = await startSite({
    '/': { body: HOME.replace(/if\(location[^;]*;/, '') },
    '/contact': { body: page('<input id="contact-form_token" value="">') },
  });
  const out = await runTier2({ base: s.base, pages: [`${s.base}/`], shotDir: shotDir() });
  assert.deepEqual(checks(out), ['contact_form', 'lang_redirect']);
});

test('a challenged page gives exactly one monitor_blocked', async () => {
  const s = await startSite({ '/ok.html': { status: 403, headers: { 'cf-mitigated': 'challenge' }, body: 'x' } });
  const out = await run(s, '/ok.html');
  assert.deepEqual(out.map((p) => p.check), ['monitor_blocked']);
  assert.equal(out[0].job, 'tier2');
});

test('a challenged sitemap gives exactly one monitor_blocked and nothing is browsed', async () => {
  const s = await startSite({ '/sitemap-index.xml': { status: 429, body: 'slow down' } });
  const out = await runTier2({ base: s.base, shotDir: shotDir() });
  assert.deepEqual(out.map((p) => p.check), ['monitor_blocked']);
  assert.equal(s.hits.get('/') || 0, 0);
});

test('samplePages is deterministic and complete', () => {
  const b = 'https://elvo.io';
  const urls = [`${b}/`, `${b}/blog/zzz`, `${b}/blog/aaa`, `${b}/about`];
  const a = samplePages(urls);
  assert.deepEqual(a, samplePages([...urls]));
  assert.equal(a.length, 21 + 4 + 1 + 3 + 1);
  for (const code of config.LOCALES) assert.ok(a.includes(code ? `${b}/${code}` : `${b}/`), code);
  for (const p of ['/about', '/partners', '/contact', '/blog', '/blog/zzz', '/privacy-policy', '/terms-and-conditions', '/thank-you', '/monitor-404-probe']) assert.ok(a.includes(b + p), p);
  assert.ok(!a.includes(`${b}/blog/aaa`));
  assert.equal(new Set(a).size, a.length);
  assert.equal(samplePages([`${b}/`]).length, 21 + 4 + 3 + 1);
});

test('target staging: Basic Auth reaches every page and subresource through httpCredentials', async () => {
  const s = await startSite({}, { auth: 'u:p' });
  // Without credentials every page is a 401: the auth requirement is real.
  assert.deepEqual(checks(await run(s, '/ok.html')), ['page']);
  assert.deepEqual(await run(s, '/ok.html', { auth: 'u:p' }), []);
  assert.deepEqual(await runTier2({ base: s.base, pages: [`${s.base}/`], shotDir: shotDir(), auth: 'u:p', skip: config.STAGING_SKIP }), []);
});

test('target staging skips the language redirect (prod-only) but still checks the contact form', async () => {
  const s = await startSite({
    '/': { body: HOME.replace(/if\(location[^;]*;/, '') },
    '/contact': { body: page('<input id="contact-form_token" value="">') },
  });
  const out = await runTier2({ base: s.base, pages: [`${s.base}/`], shotDir: shotDir(), skip: config.STAGING_SKIP });
  assert.deepEqual(checks(out), ['contact_form']);
  assert.ok(config.STAGING_SKIP.includes('lang_redirect'));
});

test('non-production run: an unreadable sitemap is incomplete and nothing is browsed', async () => {
  const s = await startSite({ '/sitemap-index.xml': { status: 404, body: 'nf' } });
  const stats = {};
  const out = await runTier2({ base: s.base, shotDir: shotDir(), requirePages: true, stats });
  assert.deepEqual(out.map((p) => p.check), ['monitor_blocked']);
  assert.match(out[0].actual, /^incomplete: sitemap unreadable/);
  assert.equal(s.hits.get('/') || 0, 0);
  assert.equal(stats.pages, 0);
});

test('stats.pages counts the pages browsed', async () => {
  const s = await startSite();
  const stats = {};
  await runTier2({ base: s.base, pages: [`${s.base}/ok.html`], shotDir: shotDir(), stats });
  assert.equal(stats.pages, 1);
});
