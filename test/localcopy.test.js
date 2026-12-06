// The full re-check after a fix runs against a copy of the built site on http://localhost:<port>.
// These tests serve a fixture tree from disk with a tiny static server and check that a plain-http,
// non-default-port base works end to end: sitemap, internal vs external links, assets, and the browser.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, extname } from 'node:path';
import { runTier1 } from '../src/tier1.js';
import { runTier2 } from '../src/tier2.js';
import { extractLinks } from '../src/links.js';
import { config } from '../src/config.js';

const ALIASES = [config.PROD, config.STAGING];
const rules = Array.from({ length: 80 }, (_, i) => `.c${i}{color:#${(100 + i).toString().padStart(6, '0')}}`).join('');
const page = (body, head = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8">${head}</head><body><header>H</header><main>${body}</main><footer>F</footer></body></html>`;

// The built site lists its own pages under the staging host, and some links are absolute to elvo.io.
const TREE = {
  'sitemap-index.xml': `<sitemapindex><sitemap><loc>${config.STAGING}/sitemap-0.xml</loc></sitemap></sitemapindex>`,
  'sitemap-0.xml': `<urlset>${['/', '/about'].map((p) => `<url><loc>${config.STAGING}${p}</loc></url>`).join('')}</urlset>`,
  'index.html': page(
    '<a href="/about">about</a><a href="/missing-relative">bad</a>'
    + `<a href="${config.PROD}/missing-absolute">bad abs</a><a href="${config.PROD}/about#team">team</a>`
    + '<a href="https://example.com/outside">ext</a>'
    + `<img src="${config.STAGING}/img/logo.svg" width="10" height="10" alt="">`,
    '<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/missing.css">',
  ),
  'about/index.html': page('<h2 id="team">Team</h2>', '<link rel="stylesheet" href="/style.css">'),
  'img/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
  'style.css': `${rules} header{height:60px} footer{height:80px}`,
  'llms.txt': 'x', 'llms-full.txt': 'x', 'robots.txt': 'x', 'd429dc8f8022582a2271079a6f5c9d19.txt': 'x',
};
const TYPES = { '.html': 'text/html', '.xml': 'application/xml', '.css': 'text/css', '.png': 'image/png', '.txt': 'text/plain', '.svg': 'image/svg+xml' };

let server;
let base;
let root;
const hits = [];
before(async () => {
  root = mkdtempSync(join(tmpdir(), 'site-copy-'));
  for (const [rel, body] of Object.entries(TREE)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  server = http.createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    hits.push({ path, host: req.headers.host });
    let file = join(root, path);
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!existsSync(file)) {
      res.writeHead(404, { 'content-type': 'text/html' });
      res.end(page('not found'));
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, r)); // all interfaces, so "localhost" resolves on IPv4 or IPv6
  base = `http://localhost:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

test('extractLinks with aliases: elvo.io and staging links count as internal on the local copy', () => {
  const r = extractLinks(TREE['index.html'], `${base}/`, { aliases: ALIASES });
  assert.ok(r.internal.includes(`${base}/about`));
  assert.ok(r.internal.includes(`${base}/missing-relative`));
  assert.ok(r.internal.includes(`${base}/missing-absolute`));
  assert.deepEqual(r.external, ['https://example.com/outside']);
  assert.ok(r.assets.includes(`${base}/img/logo.svg`));
  assert.deepEqual(r.anchors.find((a) => a.id === 'team'), { url: `${base}/about`, id: 'team' });
  // Without aliases (production run) nothing changes: absolute elvo.io links stay external here.
  assert.ok(extractLinks(TREE['index.html'], `${base}/`).external.includes(`${config.PROD}/missing-absolute`));
});

test('tier1 on http://localhost:<port>: sitemap rehosted, internal links checked on the copy, external ignored', async () => {
  hits.length = 0;
  const out = await runTier1({ base, skip: config.STAGING_SKIP, rehostFrom: ALIASES });
  const got = out.map((p) => `${p.check} ${p.url}`).sort();
  assert.deepEqual(got, [`asset ${base}/missing.css`, `link ${base}/missing-absolute`, `link ${base}/missing-relative`]);
  assert.ok(out.every((p) => p.url.startsWith(base)));
  const port = String(server.address().port);
  assert.ok(hits.length > 5 && hits.every((h) => h.host.endsWith(`:${port}`)));
  assert.ok(hits.some((h) => h.path === '/about'));
  assert.ok(hits.some((h) => h.path === '/img/logo.svg'));
  assert.ok(!hits.some((h) => h.path === '/outside'));
});

test('tier2 on http://localhost:<port>: pages render, an image linked on the staging host loads from the copy', async () => {
  hits.length = 0;
  const out = await runTier2({
    base, pages: [`${base}/about`, `${base}/index.html`], shotDir: mkdtempSync(join(tmpdir(), 'shots-')),
    viewports: [config.VIEWPORTS[1]], skip: config.STAGING_SKIP, rehostFrom: ALIASES,
  });
  // The absolute staging image was served by the copy (no image problem); the relative /missing.css is a console error.
  assert.deepEqual(out.map((p) => p.check), ['console'], JSON.stringify(out.map((p) => [p.check, p.url, p.actual])));
  assert.ok(hits.some((h) => h.path === '/img/logo.svg'));
  assert.ok(out.some((p) => p.check === 'console' && p.url === `${base}/index.html` && /404/.test(p.actual)));
  assert.ok(!out.some((p) => p.url === `${base}/about`));
});
