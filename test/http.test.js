import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fetchUrl, mapLimit } from '../src/http.js';
import { config } from '../src/config.js';

let server, base, serverB, baseB;
const seenAuthB = [];
const seenUA = [];
const seenAuth = [];

before(async () => {
  server = http.createServer((req, res) => {
    seenUA.push(req.headers['user-agent']);
    seenAuth.push(req.headers['authorization']);
    const p = req.url;
    if (p === '/hang') return;
    if (p === '/to-b') { res.writeHead(302, { location: `${baseB}/ok` }); return res.end(); }
    if (p.startsWith('/hop')) { const n = Number(p.slice(4)); res.writeHead(302, { location: `/hop${n + 1}` }); return res.end(); }
    if (p === '/a') { res.writeHead(301, { location: '/b' }); return res.end(); }
    if (p === '/b') { res.writeHead(301, { location: `${base}/ok` }); return res.end(); }
    if (p === '/ok') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('hello'); }
    if (p === '/loop1') { res.writeHead(302, { location: '/loop2' }); return res.end(); }
    if (p === '/loop2') { res.writeHead(302, { location: '/loop1' }); return res.end(); }
    if (p === '/cf') { res.writeHead(403, { 'cf-mitigated': 'challenge' }); return res.end('x'); }
    if (p === '/cf503') { res.writeHead(503, { 'cf-mitigated': 'challenge' }); return res.end('x'); }
    if (p === '/plain403') { res.writeHead(403); return res.end('x'); }
    if (p === '/429') { res.writeHead(429); return res.end('slow'); }
    if (p === '/echo') {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => { res.writeHead(200); res.end(`${req.method}:${b}`); });
      return;
    }
    res.writeHead(404); res.end('nf');
  });
  serverB = http.createServer((req, res) => {
    seenAuthB.push(req.headers['authorization']);
    res.writeHead(200); res.end('b');
  });
  await new Promise((r) => serverB.listen(0, '127.0.0.1', r));
  baseB = `http://127.0.0.1:${serverB.address().port}`;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); serverB.closeAllConnections(); serverB.close(); });

test('301 chain of 2 resolves with redirects 2', async () => {
  const r = await fetchUrl(`${base}/a`);
  assert.equal(r.status, 200);
  assert.equal(r.redirects, 2);
  assert.equal(r.body, 'hello');
  assert.equal(r.finalUrl, `${base}/ok`);
  assert.equal(r.url, `${base}/a`);
  assert.equal(r.blocked, false);
});

test('redirect loop returns status 0 redirect_loop', async () => {
  const r = await fetchUrl(`${base}/loop1`);
  assert.equal(r.status, 0);
  assert.equal(r.error, 'redirect_loop');
});

test('cf-mitigated 403 and 503 are blocked', async () => {
  assert.equal((await fetchUrl(`${base}/cf`)).blocked, true);
  assert.equal((await fetchUrl(`${base}/cf503`)).blocked, true);
});

test('plain 403 is not blocked', async () => {
  const r = await fetchUrl(`${base}/plain403`);
  assert.equal(r.status, 403);
  assert.equal(r.blocked, false);
});

test('429 is blocked', async () => {
  const r = await fetchUrl(`${base}/429`);
  assert.equal(r.status, 429);
  assert.equal(r.blocked, true);
});

test('UA header on every request including redirect hops', async () => {
  seenUA.length = 0;
  await fetchUrl(`${base}/a`);
  assert.equal(seenUA.length, 3);
  for (const ua of seenUA) assert.equal(ua, config.UA);
});

test('auth option sends Basic Authorization', async () => {
  seenAuth.length = 0;
  await fetchUrl(`${base}/ok`, { auth: 'u:p' });
  assert.equal(seenAuth[0], 'Basic ' + Buffer.from('u:p').toString('base64'));
});

test('POST with body', async () => {
  const r = await fetchUrl(`${base}/echo`, { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' } });
  assert.equal(r.body, 'POST:{"a":1}');
});

test('network error never throws', async () => {
  const r = await fetchUrl('http://127.0.0.1:1/');
  assert.equal(r.status, 0);
  assert.ok(r.error);
});

test('mapLimit keeps order and respects limit', async () => {
  let active = 0, max = 0;
  const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    active++; max = Math.max(max, active);
    await new Promise((r) => setTimeout(r, 10));
    active--;
    return n * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14]);
  assert.ok(max <= 3);
});

test('timeout returns status 0 error timeout', async () => {
  const r = await fetchUrl(`${base}/hang`, { timeoutMs: 200 });
  assert.equal(r.status, 0);
  assert.equal(r.error, 'timeout');
});

test('auth is dropped on cross-origin redirect', async () => {
  seenAuthB.length = 0;
  const r = await fetchUrl(`${base}/to-b`, { auth: 'u:p' });
  assert.equal(r.status, 200);
  assert.equal(r.body, 'b');
  assert.equal(seenAuthB[0], undefined);
});

test('6-hop chain returns too_many_redirects', async () => {
  const r = await fetchUrl(`${base}/hop1`);
  assert.equal(r.status, 0);
  assert.equal(r.error, 'too_many_redirects');
});
