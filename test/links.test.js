import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractLinks } from '../src/links.js';

const html = readFileSync(new URL('./fixtures/page.html', import.meta.url), 'utf8');
const r = extractLinks(html, 'https://elvo.io/');

test('anchors: /#pricing and #faq', () => {
  assert.deepEqual(r.anchors.find((a) => a.id === 'pricing'), { url: 'https://elvo.io/', id: 'pricing' });
  assert.deepEqual(r.anchors.find((a) => a.id === 'faq'), { url: 'https://elvo.io/', id: 'faq' });
  assert.ok(r.anchors.find((a) => a.id === 'x' && a.url === 'https://elvo.io/ro'));
  assert.equal(r.anchors.length, 3);
});

test('internal deduped, no hash, no mailto/tel/js/email-protection', () => {
  assert.deepEqual([...r.internal].sort(), ['https://elvo.io/', 'https://elvo.io/ro']);
});

test('inline css url() in assets, data: skipped', () => {
  assert.ok(r.assets.includes('https://elvo.io/fonts/inter-latin.woff2'));
  assert.ok(r.assets.includes('https://elvo.io/img/bg.webp'));
  assert.ok(r.assets.includes('https://elvo.io/img/bg2.webp'));
  assert.ok(!r.assets.some((u) => u.startsWith('data:')));
});

test('srcset candidates', () => {
  for (const f of ['a', 'b', 's1', 's2']) assert.ok(r.assets.includes(`https://elvo.io/img/${f}.webp`));
});

test('other asset kinds and exclusions', () => {
  for (const p of ['/og/cover.png', '/_astro/main.css', '/favicon.svg', '/js/app.js', '/img/logo.svg'])
    assert.ok(r.assets.includes('https://elvo.io' + p), p);
  assert.ok(!r.assets.includes('https://elvo.io/'), 'canonical not asset');
  assert.ok(!r.assets.some((u) => u.includes('cdn.other.com')));
});

test('external includes elvo subdomains', () => {
  assert.ok(r.external.includes('https://my.elvo.io/auth/login'));
  assert.ok(r.external.includes('https://manual.elvo.io/en/'));
  assert.ok(r.external.includes('https://example.com/x'));
  assert.ok(!r.internal.includes('https://my.elvo.io/auth/login'));
});

test('same-origin relative to pageUrl (staging)', () => {
  const s = extractLinks('<a href="/x?y=1#z">a</a>', 'https://staging.elvo.io/p');
  assert.deepEqual(s.internal, ['https://staging.elvo.io/x?y=1']);
  assert.deepEqual(s.anchors, [{ url: 'https://staging.elvo.io/x?y=1', id: 'z' }]);
});

test('bare #id resolves against pageUrl, not <base>', () => {
  const s = extractLinks('<base href="https://elvo.io/"><a href="#faq">f</a><a href=" #x">g</a>', 'https://elvo.io/ro');
  assert.deepEqual(s.anchors, [{ url: 'https://elvo.io/ro', id: 'faq' }, { url: 'https://elvo.io/ro', id: 'x' }]);
  assert.deepEqual(s.internal, ['https://elvo.io/ro']);
});

test('data URI in srcset yields no bogus asset', () => {
  const s = extractLinks('<img srcset="data:image/gif;base64,R0lG 1x, /img/a.webp 2x">', 'https://elvo.io/');
  assert.deepEqual(s.assets, ['https://elvo.io/img/a.webp']);
});

test('percent-encoded anchor id is decoded', () => {
  const s = extractLinks('<a href="/#caf%C3%A9">c</a><a href="/#%E0%A4%A">bad</a>', 'https://elvo.io/');
  assert.deepEqual(s.anchors.map((a) => a.id), ['café', '%E0%A4%A']);
});
