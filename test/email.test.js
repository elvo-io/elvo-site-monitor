import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderAlert, renderSummary, renderMonitorFailure, sendMail } from '../src/email.js';

const DASH = /[\u2013\u2014]/;
const prob = (n, check = 'link', extra = {}) => ({
  id: `id${n}`, check, label: 'Link intern mort', url: `https://example.com/p${n}`,
  expected: 'status 200', actual: 'status 404', severity: 'broken', fixable: true, job: 'tier1', ...extra,
});
const OPEN = 'Am gasit pe elvo.io lucruri care nu merg pentru vizitatori.';
const CLOSE = 'Te anunt din nou cand sunt rezolvate.';

test('alert with 2 groups and 1 resolved', () => {
  const a = renderAlert({
    newProblems: [prob(1), prob(2, 'link', { foundOn: ['https://example.com/home'] }), prob(3, 'asset', { label: 'Fisier de stil, script sau imagine lipsa', viewport: '390x844' })],
    resolved: [{ id: 'z', label: 'Pagina nu se deschide', url: 'https://example.com/old' }],
    job: 'tier1', runUrl: 'https://github.com/x/y/actions/runs/1',
  });
  assert.equal(a.subject, '[Monitor elvo.io] 3 probleme noi pe site');
  assert.ok(a.text.startsWith(OPEN));
  assert.ok(a.text.includes('Vizitatorii dau de o pagina de eroare cand apasa pe un link.'));
  assert.ok(a.text.includes('Unele pagini se pot afisa fara stil sau fara imagini.'));
  assert.ok(a.text.includes('gasit pe: https://example.com/home'));
  assert.ok(a.text.includes('Rezolvate'));
  assert.ok(a.text.includes('https://example.com/old'));
  assert.ok(a.text.includes(CLOSE));
  assert.ok(a.text.includes('Detalii tehnice'));
  assert.ok(a.text.indexOf('Detalii tehnice') > a.text.indexOf(CLOSE));
  assert.ok(a.text.includes('390x844'));
  assert.ok(a.text.includes('status 404'));
  assert.ok(a.text.includes('https://github.com/x/y/actions/runs/1'));
  assert.ok(a.html.includes('<'));
  assert.deepEqual(a.attachments, []);
  assert.ok(!DASH.test(a.subject + a.text + a.html));
});

test('single problem subject', () => {
  const a = renderAlert({ newProblems: [prob(1)], resolved: [], job: 'tier1' });
  assert.equal(a.subject, '[Monitor elvo.io] Problema: Link intern mort');
});

test('150 page problems render one group with 150 and exactly 10 urls', () => {
  const ps = Array.from({ length: 150 }, (_, i) => prob(i, 'page', { label: 'Pagina nu se deschide' }));
  const a = renderAlert({ newProblems: ps, resolved: [], job: 'tier1' });
  assert.ok(a.text.includes('150'));
  assert.equal((a.text.match(/https:\/\/example\.com\/p\d+/g) || []).length, 10);
  assert.ok(a.text.includes('si inca 140'));
  assert.equal((a.text.match(/Pagina nu se deschide/g) || []).length >= 1, true);
  assert.ok(a.text.includes('Unele pagini nu se deschid deloc.'));
});

test('resolved-only alert', () => {
  const r = [{ id: 'a', label: 'Link intern mort', url: 'https://example.com/a' }, { id: 'b', label: 'Link intern mort', url: 'https://example.com/b' }];
  const a = renderAlert({ newProblems: [], resolved: r, job: 'tier1', runUrl: 'https://github.com/x/y/actions/runs/2' });
  assert.equal(a.subject, '[Monitor elvo.io] Rezolvat: 2 probleme');
  assert.ok(!a.text.includes(OPEN));
  assert.ok(!a.text.includes(CLOSE));
  assert.ok(a.text.includes('https://example.com/a'));
  const one = renderAlert({ newProblems: [], resolved: [r[0]], job: 'tier1' });
  assert.equal(one.subject, '[Monitor elvo.io] Rezolvat: Link intern mort');
});

test('monitor_blocked says results are not trustworthy', () => {
  const a = renderAlert({ newProblems: [prob(1, 'monitor_blocked', { label: 'Monitorul a fost blocat, rezultatele nu sunt de incredere' })], resolved: [], job: 'tier1' });
  assert.ok(a.text.includes('rezultatele nu sunt de incredere'));
  assert.ok(a.text.includes('Site-ul poate fi in regula'));
});

test('unknown check falls back to label and generic impact', () => {
  const a = renderAlert({ newProblems: [prob(1, 'whatever', { label: 'Ceva nou' })], resolved: [], job: 'tier2' });
  assert.ok(a.text.includes('Ceva nou'));
  assert.ok(a.text.includes('Vizitatorii pot intalni o problema pe site.'));
});

test('screenshots become attachments', () => {
  const buf = Buffer.from([1, 2, 3]);
  const a = renderAlert({ newProblems: [prob(1, 'overflow', { viewport: '390', screenshot: buf }), prob(2, 'page', { screenshot: buf })], resolved: [], job: 'tier2' });
  assert.equal(a.attachments.length, 2);
  assert.equal(a.attachments[0].filename, 'overflow-390-id1.png');
  assert.equal(a.attachments[1].filename, 'page-page-id2.png');
  assert.equal(a.attachments[0].content, buf);
});

test('dashes in inputs are stripped in every renderer', () => {
  const evil = prob(1, 'link', { label: 'a\u2014b', url: 'https://example.com/x\u2013y', actual: 'c\u2014d', expected: 'e\u2013f', viewport: 'v\u2014w' });
  const a = renderAlert({ newProblems: [evil], resolved: [{ id: 'q', label: 'r\u2014s', url: 'https://example.com/t\u2013u' }], job: 'ti\u2014er', runUrl: 'https://x/\u2014' });
  assert.ok(!DASH.test(a.subject + a.text + a.html));
  const f = renderMonitorFailure(new Error('boom \u2014 bad \u2013 worse'), 'ti\u2014er', 'https://x/\u2013');
  assert.ok(!DASH.test(f.subject + f.text));
  const s = renderSummary({ open: { q: { ...evil, since: 'x' } }, history: [], resolved: [{ id: 'q', label: 'r\u2014s', url: 'https://example.com/\u2013', date: '2026-12-04T00:00:00Z' }], unverified: [{ url: 'https://example.com/\u2014', actual: 'a\u2013b', date: '2026-12-04T00:00:00Z' }] }, new Date('2026-12-06T09:00:00Z'));
  assert.ok(!DASH.test(s.subject + s.text + s.html));
});

const NOW = new Date('2026-12-06T09:00:00Z');
test('summary', () => {
  const state = {
    open: {
      a: { ...prob(1), since: '2026-12-01T00:00:00Z' },
      b: { ...prob(2), since: '2026-12-01T00:00:00Z' },
      c: { ...prob(3, 'external_link', { label: 'Link extern de verificat', severity: 'check' }), since: '2026-12-02T00:00:00Z' },
    },
    history: [
      { date: '2026-11-20T07:00:00Z', job: 'tier1', total: 0, broken: 0 },
      { date: '2026-12-01T07:00:00Z', job: 'tier1', total: 0, broken: 0 },
      { date: '2026-12-02T07:00:00Z', job: 'tier1', total: 2, broken: 2 },
      { date: '2026-12-03T07:00:00Z', job: 'tier1', total: 0, broken: 0 },
    ],
    resolved: [
      { id: 'r1', label: 'Pagina nu se deschide', url: 'https://example.com/r1', date: '2026-12-03T00:00:00Z' },
      { id: 'r2', label: 'Vechi', url: 'https://example.com/r2', date: '2026-11-01T00:00:00Z' },
    ],
    unverified: [{ url: 'https://partner.example.com/', actual: '403', date: '2026-12-02T00:00:00Z' }],
  };
  const s = renderSummary(state, NOW);
  assert.equal(s.subject, '[Monitor elvo.io] Rezumatul saptamanii');
  assert.ok(s.text.includes('3 verificari'));
  assert.ok(s.text.includes('2 fara probleme'));
  assert.ok(s.text.includes('Link intern mort'));
  assert.ok(s.text.includes('https://example.com/r1'));
  assert.ok(!s.text.includes('https://example.com/r2'));
  assert.ok(s.text.includes('Linkuri externe de verificat'));
  assert.ok(s.text.includes('https://example.com/p3'));
  assert.ok(s.text.includes('https://partner.example.com/'));
  assert.ok(s.text.includes('nu am putut verifica'));
  assert.ok(s.html.includes('<'));
});

test('summary with zero runs says so at the top', () => {
  const s = renderSummary({ open: {}, history: [{ date: '2026-11-01T07:00:00Z', job: 'tier1', total: 0, broken: 0 }], resolved: [], unverified: [] }, NOW);
  assert.ok(/nicio verificare/.test(s.text.split('\n').slice(0, 3).join('\n')));
});

test('monitor failure', () => {
  const f = renderMonitorFailure(new Error('boom'), 'tier2', 'https://github.com/x/y/actions/runs/3');
  assert.equal(f.subject, '[Monitor elvo.io] Monitorul are o problema (site-ul poate fi in regula)');
  assert.ok(f.text.includes('site-ul poate fi in regula'));
  assert.ok(f.text.includes('tier2'));
  assert.ok(f.text.includes('boom'));
  assert.ok(f.text.includes('https://github.com/x/y/actions/runs/3'));
});

test('sendMail rejects when transport throws', async () => {
  const t = { sendMail: async () => { throw new Error('smtp down'); } };
  await assert.rejects(() => sendMail({ subject: 's', text: 't' }, t), /smtp down/);
});

test('sendMail passes subject, text, html, attachments to transport', async () => {
  let got;
  const t = { sendMail: async (m) => { got = m; } };
  await sendMail({ subject: 's', text: 't', html: 'h', attachments: [1] }, t);
  assert.equal(got.subject, 's');
  assert.equal(got.text, 't');
  assert.equal(got.html, 'h');
  assert.deepEqual(got.attachments, [1]);
});

test('sendMail without transport names only missing variables', async () => {
  const keys = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'ALERT_TO'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  keys.forEach((k) => delete process.env[k]);
  process.env.SMTP_PASS = 'supersecretvalue';
  try {
    await assert.rejects(() => sendMail({ subject: 's', text: 't' }), (e) => {
      assert.ok(e.message.includes('SMTP_HOST') && e.message.includes('ALERT_TO'));
      assert.ok(!e.message.includes('SMTP_PASS'));
      assert.ok(!e.message.includes('supersecretvalue'));
      return true;
    });
  } finally {
    keys.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])));
  }
});

test('blocked-only alert has its own opening and closing', () => {
  const a = renderAlert({ newProblems: [prob(1, 'monitor_blocked', { severity: 'check', label: 'Monitorul a fost blocat, rezultatele nu sunt de incredere' })], resolved: [], job: 'tier1' });
  assert.ok(a.text.startsWith('Monitorul a fost blocat de protectia site-ului si nu a putut verifica elvo.io. Site-ul poate fi in regula.'));
  assert.ok(!a.text.includes('lucruri care nu merg'));
  assert.ok(!a.text.includes('Te anunt din nou cand sunt rezolvate.'));
  assert.ok(a.text.includes('Verific din nou la urmatoarea rulare.'));
});

test('no new and no resolved returns null', () => {
  assert.equal(renderAlert({ newProblems: [], resolved: [], job: 'tier1' }), null);
});

test('inherited property names do not break impact lookup, impact sentences are deduped', () => {
  const a = renderAlert({ newProblems: [prob(1, 'constructor'), prob(2, 'toString'), prob(3, 'zzz')], resolved: [], job: 'tier1' });
  assert.equal(a.text.split('Vizitatorii pot intalni o problema pe site.').length - 1, 1);
});

test('big group tally of distinct actual values', () => {
  const ps = Array.from({ length: 12 }, (_, i) => prob(i, 'page', { actual: i < 10 ? 'status 404' : 'timeout' }));
  const a = renderAlert({ newProblems: ps, resolved: [], job: 'tier1' });
  assert.ok(a.text.includes('status 404 (x10), timeout (x2)'));
  assert.ok(a.text.includes('valorile pot diferi'));
});

test('summary wording', () => {
  const s = renderSummary({ open: {}, history: [{ date: '2026-12-05T07:00:00Z', total: 0 }], resolved: [], unverified: [] }, NOW);
  assert.ok(s.text.includes('Au rulat 1 verificari, 1 fara probleme.'));
});
