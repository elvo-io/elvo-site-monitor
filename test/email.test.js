import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderAlert, renderSummary, renderMonitorFailure, sendMail, whenRo } from '../src/email.js';
import { makeProblem } from '../src/problem.js';

const DASH = /[\u2013\u2014]/;
const CEDILLA = /[\u0163\u015f\u0162\u015e]/;
const MARK = 'Detalii pentru Claude (nu trebuie să le citești):';
const NOW = new Date('2026-12-06T09:00:00Z'); // 11:00 in Bucharest
const RUN = 'https://github.com/x/y/actions/runs/1';

const P = (check, path, extra = {}) => ({
  ...makeProblem({ check, url: `https://elvo.io${path}`, expected: 'status 200', actual: 'status 404', job: 'tier1', ...extra }),
  ...(extra.after || {}),
});
const top = (text) => text.slice(0, text.indexOf(MARK));
const tail = (text) => text.slice(text.indexOf(MARK));

test('alert one problem has specific subject', () => {
  const a = renderAlert({ newProblems: [P('page', '/partners')], resolved: [], job: 'tier1', runUrl: RUN, now: NOW });
  assert.equal(a.subject, 'elvo.io: pagina /partners nu se deschide');
});

test('alert several problems names the worst', () => {
  const a = renderAlert({ newProblems: [P('image', '/blog'), P('chrome', '/ro/contact')], resolved: [], job: 'tier2', now: NOW });
  assert.equal(a.subject, 'elvo.io: 2 probleme, cea mai gravă: meniul sau subsolul lipsește pe /ro/contact');
  // The worst block also comes first in the body.
  assert.ok(a.text.indexOf('Pe /ro/contact nu se văd') < a.text.indexOf('Pe /blog o imagine'));
});

test('gravity ties keep CHECKS order, and 20 or more problems read "de probleme"', () => {
  const ps = [P('lang_switcher', '/'), P('page', '/x'), ...Array.from({ length: 23 }, (_, i) => P('image', `/i${i}`))];
  const a = renderAlert({ newProblems: ps, resolved: [], job: 'tier2', now: NOW });
  assert.equal(a.subject, 'elvo.io: 25 de probleme, cea mai gravă: pagina /x nu se deschide');
});

test('resolved subject', () => {
  const r = P('page', '/partners');
  const one = renderAlert({ newProblems: [], resolved: [r], job: 'tier1', now: NOW });
  assert.equal(one.subject, 'elvo.io rezolvat: pagina /partners nu se deschide');
  assert.ok(top(one.text).includes('pagina /partners nu se deschide'));
  const two = renderAlert({ newProblems: [], resolved: [r, P('link', '/gone')], job: 'tier1', now: NOW });
  assert.equal(two.subject, 'elvo.io rezolvat: 2 probleme');
  assert.ok(!top(two.text).includes('Ce nu merge'));
});

test('body order: time line, then what, gravity, next per problem', () => {
  const a = renderAlert({ newProblems: [P('page', '/partners')], resolved: [], job: 'tier1', runUrl: RUN, now: NOW });
  const lines = a.text.split('\n');
  assert.match(lines[0], /azi la 11:00/);
  const i1 = a.text.indexOf('Ce nu merge: Pagina /partners nu se deschide pentru vizitatori.');
  const i2 = a.text.indexOf('Cât de grav e: Mare. Vizitatorii și Google dau de o eroare.');
  const i3 = a.text.indexOf('Ce urmează: Încerc să repar automat pe site-ul de test, apoi verific tot site-ul. Primești un email cu rezultatul.');
  assert.ok(i1 > 0 && i2 > i1 && i3 > i2, `${i1} ${i2} ${i3}`);
  assert.ok(i3 < a.text.indexOf(MARK));
});

test('non-fixable check gets its own next step', () => {
  const a = renderAlert({ newProblems: [P('tls', '/')], resolved: [], job: 'tier1', now: NOW });
  assert.ok(a.text.includes('Ce urmează: De obicei Hostinger îl reînnoiește singur.'));
  assert.equal(a.subject, 'elvo.io: certificatul de securitate expiră în curând');
});

test('body tail: technical detail only after the Claude line', () => {
  const p = P('overflow', '/partners', { viewport: '390x844', actual: 'scrollWidth 512', expected: 'scrollWidth 390' });
  const a = renderAlert({ newProblems: [p], resolved: [], job: 'tier2', runUrl: RUN, now: NOW });
  assert.ok(a.text.includes(MARK));
  for (const tech of ['overflow', 'https://elvo.io/partners', 'scrollWidth 390', 'scrollWidth 512', '390x844', RUN, 'tier2', p.id]) {
    assert.ok(!top(a.text).includes(tech), `"${tech}" leaked above the Claude line`);
    assert.ok(tail(a.text).includes(tech), `"${tech}" missing below the Claude line`);
  }
});

test('diacritics present and no dash', () => {
  const a = renderAlert({ newProblems: [P('page', '/partners'), P('lang_switcher', '/')], resolved: [P('link', '/a')], job: 'tier1', runUrl: RUN, now: NOW });
  const all = a.subject + a.text + a.html;
  assert.ok(a.text.includes('ă'));
  assert.ok(a.text.includes('\u021b'));
  assert.ok(!DASH.test(all));
  assert.ok(!CEDILLA.test(all));
});

test('same check on 40 pages is one block', () => {
  const ps = Array.from({ length: 40 }, (_, i) => P('page', `/p${i}`));
  const a = renderAlert({ newProblems: ps, resolved: [], job: 'tier1', now: NOW });
  const t = top(a.text);
  assert.equal(t.split('Ce nu merge:').length - 1, 1);
  assert.equal((t.match(/^ {2}\/p\d+$/gm) || []).length, 10);
  assert.ok(t.includes('și încă 30'));
  assert.ok(t.includes('40 de locuri'));
  assert.ok(a.text.includes('status 404 (x40)'));
});

test('blocked-only alert says the site is probably fine and needs nothing', () => {
  const b = P('monitor_blocked', '/', { severity: 'check' });
  const a = renderAlert({ newProblems: [b], resolved: [], job: 'tier1', now: NOW });
  assert.equal(a.subject, 'elvo.io: monitorul nu a putut verifica site-ul');
  assert.match(a.text.split('\n')[0], /azi la 11:00/);
  assert.ok(a.text.includes('Ce nu merge: Protecția site-ului a blocat verificarea automată.'));
  assert.ok(a.text.includes('Cât de grav e: Mică. Site-ul e probabil în regulă'));
  assert.ok(!a.text.includes('a găsit'));
});

test('old state entries without gravity and with a label still render', () => {
  const oldOpen = { id: 'o1', check: 'page', label: 'Pagina nu se deschide', url: 'https://elvo.io/vechi', expected: '200', actual: '500', severity: 'broken', fixable: true, job: 'tier1', since: '2026-12-01T00:00:00Z' };
  const a = renderAlert({ newProblems: [], resolved: [oldOpen], job: 'tier1', now: NOW });
  assert.equal(a.subject, 'elvo.io rezolvat: pagina /vechi nu se deschide');
  const b = renderAlert({ newProblems: [{ ...oldOpen, id: 'o2' }, P('image', '/x')], resolved: [], job: 'tier1', now: NOW });
  assert.equal(b.subject, 'elvo.io: 2 probleme, cea mai gravă: pagina /vechi nu se deschide');
});

test('unknown check falls back to its label and still renders', () => {
  const a = renderAlert({ newProblems: [{ id: 'w', check: 'whatever', label: 'Ceva nou', url: 'https://elvo.io/w', expected: 'e', actual: 'a', job: 'tier2' }], resolved: [], job: 'tier2', now: NOW });
  assert.equal(a.subject, 'elvo.io: Ceva nou');
  assert.ok(a.text.includes('Ce nu merge:'));
  assert.ok(a.text.includes('Cât de grav e:'));
  const b = renderAlert({ newProblems: [P('link', '/a', { after: { check: 'constructor' } }), P('link', '/b', { after: { check: 'toString' } })], resolved: [], job: 'tier1', now: NOW });
  assert.ok(b.subject.startsWith('elvo.io: 2 probleme'));
});

test('screenshots become attachments', () => {
  const buf = Buffer.from([1, 2, 3]);
  const a = renderAlert({ newProblems: [P('overflow', '/a', { viewport: '390', screenshot: buf }), P('page', '/b', { screenshot: buf })], resolved: [], job: 'tier2', now: NOW });
  assert.equal(a.attachments.length, 2);
  const names = a.attachments.map((x) => x.filename);
  assert.ok(names.some((n) => /^overflow-390-[0-9a-f]{12}\.png$/.test(n)), names.join());
  assert.ok(names.some((n) => /^page-page-[0-9a-f]{12}\.png$/.test(n)), names.join());
  assert.equal(a.attachments[0].content, buf);
});

test('no new and no resolved returns null', () => {
  assert.equal(renderAlert({ newProblems: [], resolved: [], job: 'tier1', now: NOW }), null);
});

test('big group tally of distinct actual values', () => {
  const ps = Array.from({ length: 12 }, (_, i) => P('page', `/q${i}`, { actual: i < 10 ? 'status 404' : 'timeout' }));
  const a = renderAlert({ newProblems: ps, resolved: [], job: 'tier1', now: NOW });
  assert.ok(tail(a.text).includes('status 404 (x10), timeout (x2)'));
});

test('dashes in inputs are stripped in every renderer', () => {
  const evil = P('link', '/x\u2013y', { actual: 'c\u2014d', expected: 'e\u2013f', viewport: 'v\u2014w' });
  const a = renderAlert({ newProblems: [evil], resolved: [{ id: 'q', label: 'r\u2014s', url: 'https://example.com/t\u2013u' }], job: 'ti\u2014er', runUrl: 'https://x/\u2014', now: NOW });
  assert.ok(!DASH.test(a.subject + a.text + a.html));
  const f = renderMonitorFailure(new Error('boom \u2014 bad \u2013 worse'), 'ti\u2014er', 'https://x/\u2013', NOW);
  assert.ok(!DASH.test(f.subject + f.text + f.html));
  const s = renderSummary({ open: { q: { ...evil, since: 'x' } }, history: [], resolved: [{ id: 'q', label: 'r\u2014s', url: 'https://example.com/\u2013', date: '2026-12-04T00:00:00Z' }], unverified: [{ url: 'https://example.com/\u2014', actual: 'a\u2013b', date: '2026-12-04T00:00:00Z' }] }, NOW);
  assert.ok(!DASH.test(s.subject + s.text + s.html));
});

test('whenRo names today or the date, in Bucharest time', () => {
  assert.equal(whenRo(NOW, NOW), 'azi la 11:00');
  assert.equal(whenRo(new Date('2026-12-06T05:00:00Z'), new Date('2026-12-07T09:00:00Z')), 'pe 6 decembrie la 07:00');
  // 22:30 UTC on 5 December is already 6 December in Bucharest.
  assert.equal(whenRo(new Date('2026-12-05T22:30:00Z'), NOW), 'azi la 00:30');
  assert.equal(whenRo(new Date('2026-07-01T13:30:00Z'), NOW), 'pe 1 iulie la 16:30');
});

const weekState = () => ({
  open: {
    a: { ...P('link', '/p1'), since: '2026-12-01T00:00:00Z' },
    b: { ...P('link', '/p2'), since: '2026-12-01T00:00:00Z' },
    c: { ...P('external_link', '/p3', { severity: 'check', foundOn: ['https://elvo.io/blog/articol'] }), since: '2026-12-02T00:00:00Z' },
  },
  history: [
    { date: '2026-11-20T07:00:00Z', job: 'tier1', total: 0, broken: 0 },
    { date: '2026-12-01T07:00:00Z', job: 'tier1', total: 0, broken: 0 },
    { date: '2026-12-02T07:00:00Z', job: 'tier1', total: 2, broken: 2 },
    { date: '2026-12-03T07:00:00Z', job: 'tier1', total: 0, broken: 0 },
  ],
  resolved: [
    { id: 'r1', check: 'page', url: 'https://elvo.io/r1', date: '2026-12-03T00:00:00Z' },
    { id: 'r0', label: 'Pagina nu se deschide', url: 'https://elvo.io/r0', date: '2026-12-04T00:00:00Z' },
    { id: 'r2', check: 'page', url: 'https://elvo.io/r2', date: '2026-11-01T00:00:00Z' },
  ],
  unverified: [{ url: 'https://partner.example.com/', actual: '403', date: '2026-12-02T00:00:00Z' }],
});

test('summary with problems', () => {
  const s = renderSummary(weekState(), NOW);
  assert.equal(s.subject, 'elvo.io: rezumatul săptămânii');
  const t = top(s.text);
  assert.ok(t.includes('3 verificări'), t);
  assert.ok(t.includes('2 fără probleme'), t);
  assert.ok(t.includes('un link de pe site duce la o pagină care nu există'));
  assert.ok(t.includes('pagina /r1 nu se deschide'));
  assert.ok(t.includes('Pagina nu se deschide'), 'old resolved entry with only a label still listed');
  assert.ok(!s.text.includes('/r2'));
  assert.ok(t.includes('Linkuri pe care nu le-am putut verifica'));
  assert.ok(t.includes('un link către alt site e mort'));
  assert.ok(tail(s.text).includes('https://elvo.io/p3'));
  assert.ok(tail(s.text).includes('https://partner.example.com/'));
  assert.ok(s.text.includes('ă') && s.text.includes('\u0219'));
  assert.ok(!CEDILLA.test(s.text) && !DASH.test(s.text));
  assert.ok(s.html.includes('<'));
});

test('summary when nothing failed says so in the subject', () => {
  const s = renderSummary({ open: {}, history: [{ date: '2026-12-05T07:00:00Z', job: 'tier1', total: 0, broken: 0 }], resolved: [], unverified: [] }, NOW);
  assert.equal(s.subject, 'elvo.io: rezumatul săptămânii, totul a mers');
  assert.ok(s.text.includes('1 verificare'));
  assert.ok(s.text.includes('Nu e nicio problemă deschisă.'));
  assert.ok(!s.text.includes('Rezolvate'));
});

test('summary with zero runs warns at the top and is not "totul a mers"', () => {
  const s = renderSummary({ open: {}, history: [{ date: '2026-11-01T07:00:00Z', job: 'tier1', total: 0, broken: 0 }], resolved: [], unverified: [] }, NOW);
  assert.equal(s.subject, 'elvo.io: rezumatul săptămânii');
  assert.ok(/nicio verificare/.test(s.text.split('\n').slice(0, 3).join('\n')));
});

test('monitor failure', () => {
  const f = renderMonitorFailure(new Error('boom'), 'tier2', 'https://github.com/x/y/actions/runs/3', NOW);
  assert.equal(f.subject, 'elvo.io: monitorul are o problemă (site-ul poate fi în regulă)');
  assert.match(f.text.split('\n')[0], /azi la 11:00/);
  assert.ok(top(f.text).includes('Ce nu merge:'));
  assert.ok(top(f.text).includes('Ce urmează:'));
  for (const tech of ['tier2', 'boom', 'https://github.com/x/y/actions/runs/3']) {
    assert.ok(!top(f.text).includes(tech), tech);
    assert.ok(tail(f.text).includes(tech), tech);
  }
  assert.ok(f.html.includes('<'));
  assert.ok(!CEDILLA.test(f.text) && f.text.includes('ă') && f.text.includes('\u0219'));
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
