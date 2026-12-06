import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { getSitemapUrls } from '../src/sitemap.js';

let server, base;
const urlset = (urls) => `<?xml version="1.0"?><urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`;

before(async () => {
  server = http.createServer((req, res) => {
    const p = req.url;
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/xml' }); res.end(body); };
    if (p === '/ok/sitemap-index.xml') return send(200, '<sitemapindex><sitemap><loc>' + base + '/ok/sitemap-0.xml</loc></sitemap></sitemapindex>');
    if (p === '/ok/sitemap-0.xml') return send(200, urlset(['https://elvo.io/', 'https://elvo.io/ro', 'https://elvo.io/a?x=1&amp;y=2', 'https://elvo.io/']));
    if (p === '/empty/sitemap-index.xml') return send(200, '<sitemapindex><sitemap><loc>' + base + '/empty/c.xml</loc></sitemap></sitemapindex>');
    if (p === '/empty/c.xml') return send(200, urlset([]));
    if (p === '/direct/sitemap-index.xml') return send(200, urlset(['https://elvo.io/z']));
    if (p === '/child500/sitemap-index.xml') return send(200, '<sitemapindex><sitemap><loc>' + base + '/child500/c.xml</loc></sitemap></sitemapindex>');
    send(500, 'boom');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

test('index with 1 child, 3 unique URLs, &amp; decoded', async () => {
  const urls = await getSitemapUrls(base + '/ok');
  assert.equal(urls.length, 3);
  assert.ok(urls.includes('https://elvo.io/a?x=1&y=2'));
});
test('urlset directly', async () => {
  assert.deepEqual(await getSitemapUrls(base + '/direct'), ['https://elvo.io/z']);
});
test('empty rejects sitemap_empty', async () => {
  await assert.rejects(getSitemapUrls(base + '/empty'), { message: 'sitemap_empty' });
});
test('500 on index rejects', async () => {
  await assert.rejects(getSitemapUrls(base + '/none'), { message: 'sitemap_unreachable:500' });
});
test('500 on child rejects', async () => {
  await assert.rejects(getSitemapUrls(base + '/child500'), { message: 'sitemap_unreachable:500' });
});

test('trailing slash on base is trimmed', async () => {
  assert.deepEqual(await getSitemapUrls(base + '/direct/'), ['https://elvo.io/z']);
});

test('rehostFrom rewrites production URLs in the index and the child sitemaps to the base host', async () => {
  const prod = 'https://elvo.io';
  const staging = 'https://staging.elvo.io';
  const body = {
    [`${staging}/sitemap-index.xml`]: `<sitemapindex><sitemap><loc>${prod}/sitemap-0.xml</loc></sitemap></sitemapindex>`,
    [`${staging}/sitemap-0.xml`]: urlset([`${prod}/`, `${prod}/ro`, `${staging}/about`, 'https://other.example/x']),
  };
  const asked = [];
  const fetchFn = async (u) => { asked.push(u); return body[u] ? { status: 200, body: body[u] } : { status: 404, body: '' }; };
  const urls = await getSitemapUrls(staging, { fetch: fetchFn, rehostFrom: prod });
  assert.deepEqual(asked, [`${staging}/sitemap-index.xml`, `${staging}/sitemap-0.xml`]);
  assert.deepEqual(urls, [`${staging}/`, `${staging}/ro`, `${staging}/about`, 'https://other.example/x']);
});

test('rehostFrom accepts several origins and a plain-http base with a port', async () => {
  const local = 'http://localhost:8080';
  const body = {
    [`${local}/sitemap-index.xml`]: urlset(['https://elvo.io/a', 'https://staging.elvo.io/b?x=1', 'https://my.elvo.io/c']),
  };
  const fetchFn = async (u) => (body[u] ? { status: 200, body: body[u] } : { status: 404, body: '' });
  const urls = await getSitemapUrls(local, { fetch: fetchFn, rehostFrom: ['https://elvo.io', 'https://staging.elvo.io'] });
  assert.deepEqual(urls, [`${local}/a`, `${local}/b?x=1`, 'https://my.elvo.io/c']);
});
