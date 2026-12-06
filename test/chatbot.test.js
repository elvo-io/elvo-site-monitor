import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { checkChatbot } from '../src/chatbot.js';

const servers = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

async function startBot(handler) {
  const seen = { hits: 0, bodies: [] };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.hits++;
      seen.bodies.push({ path: req.url, method: req.method, raw });
      const spec = handler(seen.hits);
      res.writeHead(spec.status || 200, { 'content-type': 'application/json', ...spec.headers });
      res.end(typeof spec.body === 'string' ? spec.body : JSON.stringify(spec.body));
    });
  });
  servers.push(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, seen };
}

test('correct price wording gives no problem and sends the documented request once', async () => {
  const b = await startBot(() => ({ body: { ok: true, message: 'EUR 3.99 per station' } }));
  assert.deepEqual(await checkChatbot(b.base, { retryDelayMs: 0 }), []);
  assert.equal(b.seen.hits, 1);
  assert.equal(b.seen.bodies[0].path, '/api/chat.php');
  assert.equal(b.seen.bodies[0].method, 'POST');
  assert.deepEqual(JSON.parse(b.seen.bodies[0].raw), { message: 'How much does ELVO cost per station?', session_id: '', language: 'en' });
});

test('comma price is accepted', async () => {
  const b = await startBot(() => ({ body: { ok: true, message: 'EUR 3,99 per station' } }));
  assert.deepEqual(await checkChatbot(b.base, { retryDelayMs: 0 }), []);
});

test('wrong wording gives severity check and is not retried', async () => {
  const b = await startBot(() => ({ body: { ok: true, message: 'Contact us' } }));
  const out = await checkChatbot(b.base, { retryDelayMs: 0 });
  assert.equal(out.length, 1);
  assert.equal(out[0].check, 'chatbot');
  assert.equal(out[0].severity, 'check');
  assert.equal(out[0].job, 'tier2');
  assert.equal(b.seen.hits, 1);
});

test('HTTP 500 gives broken after exactly one retry', async () => {
  const b = await startBot(() => ({ status: 500, body: { ok: false } }));
  const out = await checkChatbot(b.base, { retryDelayMs: 0 });
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, 'broken');
  assert.equal(b.seen.hits, 2);
});

test('a transient HTTP error recovers on the retry', async () => {
  const b = await startBot((n) => (n === 1 ? { status: 502, body: 'bad' } : { body: { ok: true, message: 'EUR 3.99' } }));
  assert.deepEqual(await checkChatbot(b.base, { retryDelayMs: 0 }), []);
  assert.equal(b.seen.hits, 2);
});

test('ok:false with HTTP 200 is broken and not retried', async () => {
  const b = await startBot(() => ({ body: { ok: false, error: 'x' } }));
  const out = await checkChatbot(b.base, { retryDelayMs: 0 });
  assert.equal(out[0].severity, 'broken');
  assert.equal(b.seen.hits, 1);
});

test('network error is retried once then broken', async () => {
  const b = await startBot(() => ({ body: {} }));
  await new Promise((r) => servers.pop().close(r));
  const out = await checkChatbot(b.base, { retryDelayMs: 0 });
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, 'broken');
});

test('Cloudflare challenge gives one monitor_blocked and no retry', async () => {
  const b = await startBot(() => ({ status: 403, headers: { 'cf-mitigated': 'challenge' }, body: 'blocked' }));
  const out = await checkChatbot(b.base, { retryDelayMs: 0 });
  assert.deepEqual(out.map((p) => p.check), ['monitor_blocked']);
  assert.equal(b.seen.hits, 1);
});
