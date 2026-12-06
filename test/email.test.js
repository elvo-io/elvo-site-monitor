import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderAlert, renderSummary, renderMonitorFailure, renderFixReport, sendMail, whenRo } from '../src/email.js';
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

// ---- fix report (phase 2) ----
const FIXRUN = 'https://github.com/elvo-io/elvo-website/actions/runs/9';
const linkProblem = () => P('link', '/blog/missing', { foundOn: ['https://elvo.io/about'] });
const fixed = (extra = {}) => renderFixReport({
  outcome: 'fixed', problems: [linkProblem()], branch: 'monitor-fix/20261206-abc', runUrl: FIXRUN,
  summary: 'Am scos linkul către articolul care nu mai există de pe pagina Despre noi.', changedFiles: ['src/pages/about.astro'],
  ...extra,
});

test('report-fix fixed subject and body', () => {
  const r = fixed();
  assert.equal(r.subject, 'elvo.io: am reparat pe site-ul de test: un link de pe site duce la o pagină care nu există');
  const lines = top(r.text).trim().split('\n').filter(Boolean);
  assert.deepEqual(lines, [
    'Am găsit o problemă și am reparat-o pe site-ul de test.',
    'Ce nu mergea: Un link de pe site duce la o pagină de eroare.',
    'Ce am schimbat: Am scos linkul către articolul care nu mai există de pe pagina Despre noi.',
    'Am verificat apoi tot site-ul, cu reparația inclusă: totul merge, inclusiv ce nu am atins.',
    'Pe site-ul live nu se schimbă nimic fără acordul tău. Scrie-mi „da” și o pun pe live, sau „nu” și o șterg.',
  ]);
  assert.ok(r.text.includes('inclusiv ce nu am atins'));
  assert.ok(r.text.includes('Scrie-mi „da”'));
  // Technical detail only below the Claude line.
  for (const x of ['monitor-fix/20261206-abc', 'src/pages/about.astro', 'https://staging.elvo.io/about', FIXRUN, 'https://elvo.io/blog/missing']) {
    assert.ok(tail(r.text).includes(x), x);
    assert.ok(!top(r.text).includes(x), x);
  }
  assert.match(r.html, /<pre/);
});

test('report-fix puts [TEST] first in the subject only when the result says test: true', () => {
  const plain = fixed().subject;
  assert.equal(fixed({ test: true }).subject, `[TEST] ${plain}`);
  assert.equal(fixed({ test: false }).subject, plain);
  assert.equal(fixed({ test: 'true' }).subject, plain);
  const bad = renderFixReport({ outcome: 'failed', test: true, problems: [linkProblem()], runUrl: FIXRUN });
  assert.ok(bad.subject.startsWith('[TEST] elvo.io: '));
});

test('report-fix failed says staging restored', () => {
  const after = P('overflow', '/partners', { viewport: 'mobile' });
  const r = renderFixReport({
    outcome: 'failed', problems: [linkProblem()], branch: 'monitor-fix/20261206-abc', runUrl: FIXRUN,
    summary: 'Am scos linkul.', changedFiles: ['src/styles/globals.css'], recheck: { newProblems: [after], stillThere: [] },
  });
  assert.equal(r.subject, 'elvo.io: nu am reușit să repar automat: un link de pe site duce la o pagină care nu există');
  const t = top(r.text);
  assert.ok(t.includes('Ce nu merge: Un link de pe site duce la o pagină de eroare.'));
  assert.ok(t.includes('pagina /partners iese din ecran pe telefon'));
  assert.ok(t.includes('Site-ul de test a revenit la versiunea de dinainte. Site-ul live nu a fost atins.'));
  assert.ok(t.includes('Ce urmează: Mă uit eu la ea în prima sesiune în care lucrăm pe site.'));
  assert.ok(tail(r.text).includes('new after fix: overflow'));
});

test('report-fix failed with a failed staging restore does not claim staging was put back', () => {
  const r = renderFixReport({
    outcome: 'failed', problems: [linkProblem()], runUrl: FIXRUN, stagingDeployed: true, stagingRestored: false,
    recheck: { newProblems: [], stillThere: [linkProblem()] },
  });
  const t = top(r.text);
  assert.ok(t.includes('Site-ul de test a rămas pe versiunea cu reparația, pentru că nu am reușit să-l pun înapoi. Site-ul live nu a fost atins.'));
  assert.ok(!t.includes('revenit'));
  assert.ok(!/[–—şţ]/.test(r.text));
  assert.ok(tail(r.text).includes('staging restore: failed'));
});

test('report-fix failed: still there after the fix, and a build failure that never reached staging', () => {
  const still = renderFixReport({ outcome: 'failed', problems: [linkProblem()], runUrl: FIXRUN, recheck: { newProblems: [], stillThere: [linkProblem()] } });
  assert.ok(top(still.text).includes('problema era tot acolo'));
  assert.ok(top(still.text).includes('Site-ul de test a revenit la versiunea de dinainte.'));
  const build = renderFixReport({ outcome: 'failed', problems: [linkProblem()], runUrl: FIXRUN, cause: 'pnpm build exited 1: Error in src/x.astro' });
  const t = top(build.text);
  assert.ok(t.includes('Nu am pus nimic pe site-ul de test, iar site-ul live nu a fost atins.'));
  assert.ok(!t.includes('revenit'));
  assert.ok(!t.includes('pnpm'));
  assert.ok(tail(build.text).includes('cause: pnpm build exited 1'));
});

test('report-fix not_fixable and copy_proposal subjects, bodies and next steps', () => {
  const nf = renderFixReport({ outcome: 'not_fixable', problems: [linkProblem()], runUrl: FIXRUN, cause: 'no files changed' });
  assert.equal(nf.subject, 'elvo.io: nu pot repara automat: un link de pe site duce la o pagină care nu există');
  assert.ok(top(nf.text).includes('De ce nu o repar automat: Nu am găsit în codul site-ului o schimbare sigură care s-o repare.'));
  assert.ok(top(nf.text).includes('Site-ul de test și site-ul live nu au fost atinse.'));
  assert.ok(top(nf.text).includes('Ce urmează: Mă uit eu la ea în prima sesiune în care lucrăm pe site.'));
  assert.ok(tail(nf.text).includes('cause: no files changed'));
  const why = renderFixReport({ outcome: 'not_fixable', problems: [linkProblem()], runUrl: FIXRUN, summary: 'Linkul vine dintr-un articol scris de echipa de marketing' });
  assert.ok(top(why.text).includes('De ce nu o repar automat: Linkul vine dintr-un articol scris de echipa de marketing.'));

  const cp = renderFixReport({
    outcome: 'copy_proposal', problems: [linkProblem()], runUrl: FIXRUN,
    summary: 'În textul paginii Despre noi, linkul „citește mai mult” poate trimite la /blog în loc de articolul șters.',
    changedFiles: ['src/i18n/en.ts'], patch: '--- a/src/i18n/en.ts\n+++ b/src/i18n/en.ts\n-old\n+new',
  });
  assert.equal(cp.subject, 'elvo.io: am nevoie de decizia ta: un link de pe site duce la o pagină care nu există');
  const t = top(cp.text);
  assert.ok(t.includes('Ce propun: În textul paginii Despre noi'));
  assert.ok(t.includes('Textele de pe site se schimbă doar cu acordul tău'));
  assert.ok(!t.includes('src/i18n'));
  assert.ok(tail(cp.text).includes('+++ b/src/i18n/en.ts'));
});

test('fix reports: diacritics, no dash, no cedilla, and the only ask is the production go', () => {
  const evil = 'Am mutat linkul \u2014 pe pagina ţintă \u2013 şi gata';
  const all = [
    fixed({ summary: evil }),
    renderFixReport({ outcome: 'failed', problems: [linkProblem()], runUrl: FIXRUN, recheck: { newProblems: [], stillThere: [linkProblem()] } }),
    renderFixReport({ outcome: 'not_fixable', problems: [linkProblem()], runUrl: FIXRUN, summary: evil }),
    renderFixReport({ outcome: 'copy_proposal', problems: [linkProblem()], runUrl: FIXRUN, summary: evil }),
  ];
  for (const r of all) {
    const blob = r.subject + r.text + r.html;
    assert.ok(!DASH.test(blob), r.subject);
    assert.ok(!CEDILLA.test(blob), r.subject);
    assert.ok(r.subject.startsWith('elvo.io'), r.subject);
    assert.ok(r.text.includes('ă') && r.text.includes('ț'), r.subject);
    assert.ok(r.text.includes(MARK));
    assert.ok(!/(pornește|deschide|\bcere\b|rulează|intră pe)/i.test(top(r.text).replace(/nu se deschide/g, '')), r.subject);
  }
  assert.ok(all[0].text.includes('Ce am schimbat: Am mutat linkul - pe pagina țintă - și gata.'));
  assert.ok(top(all[0].text).includes('Scrie-mi'));
  for (const r of all.slice(1)) assert.ok(!top(r.text).includes('Scrie-mi'), r.subject);
});

test('fix report for one cause on many pages names how many places', () => {
  const ps = Array.from({ length: 12 }, (_, i) => P('overflow', `/p${i}`, { viewport: 'mobile' }));
  const r = fixed({ problems: ps });
  assert.equal(r.subject, 'elvo.io: am reparat pe site-ul de test: pagina /p0 iese din ecran pe telefon (și în încă 11 locuri)');
  assert.ok(top(r.text).includes('Apare în 12 locuri:'));
  assert.ok(top(r.text).includes('și încă 2'));
});

test('fixed without a summary still reads as a sentence', () => {
  const r = fixed({ summary: '' });
  assert.ok(top(r.text).includes('Ce am schimbat: o modificare mică în codul site-ului.'));
});

test('report-fix failed because staging blocked the final check reads sensibly', () => {
  const r = renderFixReport({
    outcome: 'failed', problems: [linkProblem()], branch: 'monitor-fix/20261206-abc', runUrl: FIXRUN, cause: 'staging blocked',
    recheck: { newProblems: [], stillThere: [], blocked: true },
  });
  const t = top(r.text);
  assert.ok(t.includes('Ce s-a întâmplat: Reparația a trecut verificarea completă. După ce am pus-o pe site-ul de test, acesta a blocat verificarea automată, așa că nu pot confirma că a ajuns acolo.'), t);
  assert.ok(!t.includes('publicare'));
  assert.ok(t.includes('Site-ul de test a revenit la versiunea de dinainte. Site-ul live nu a fost atins.'));
  assert.ok(!t.includes('staging'));
  assert.ok(tail(r.text).includes('cause: staging blocked'));
  assert.ok(!DASH.test(r.text) && !CEDILLA.test(r.text));
});

test('failed email wording: neutral opening, one extra problem reads "și încă o problemă"', () => {
  const extra = [P('overflow', '/partners', { viewport: 'mobile' }), P('image', '/blog')];
  const r = renderFixReport({ outcome: 'failed', problems: [linkProblem()], runUrl: FIXRUN, recheck: { newProblems: extra, stillThere: [] } });
  const t = top(r.text);
  assert.ok(t.startsWith('Am încercat să repar automat o problemă, dar nu a mers.'), t);
  assert.ok(t.includes('pagina /partners iese din ecran pe telefon și încă o problemă.'), t);
  assert.ok(!t.includes('1 problemă'));
  // A build that never reached staging: the opening must not claim it was on the test site.
  const build = top(renderFixReport({ outcome: 'failed', problems: [linkProblem()], runUrl: FIXRUN, cause: 'build failed' }).text);
  assert.ok(build.startsWith('Am încercat să repar automat o problemă, dar nu a mers.'));
  assert.ok(build.includes('Nu am pus nimic pe site-ul de test'));
  // Two extra places read "și în încă un loc" for one, not "1 loc".
  const two = renderFixReport({ outcome: 'fixed', problems: [P('overflow', '/a', { viewport: 'mobile' }), P('overflow', '/b', { viewport: 'mobile' })], runUrl: FIXRUN, summary: 'x' });
  assert.ok(two.subject.endsWith('(și în încă un loc)'), two.subject);
});
