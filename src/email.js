import nodemailer from 'nodemailer';
import { config } from './config.js';
import { CHECKS, UNKNOWN_CHECK, GRAVITY_ORDER, checkDef, fill, pageOf, phrase } from './problem.js';

const MAX_LISTED = 10;
const MARK = 'Detalii pentru Claude (nu trebuie să le citești):';
const TZ = 'Europe/Bucharest';
const MONTHS = ['ianuarie', 'februarie', 'martie', 'aprilie', 'mai', 'iunie', 'iulie', 'august', 'septembrie', 'octombrie', 'noiembrie', 'decembrie'];
const CHECK_ORDER = Object.keys(CHECKS);

// Strip en-dash and em-dash from anything interpolated.
const s = (v) => String(v ?? '').replace(/[\u2013\u2014]/g, '-');
const esc = (v) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cap = (v) => v.charAt(0).toUpperCase() + v.slice(1);

// The technical part is shown smaller and grey, so the eye stops at the plain-Romanian part.
function toHtml(text) {
  const i = text.indexOf(MARK);
  const main = i < 0 ? text : text.slice(0, i);
  const tech = i < 0 ? '' : text.slice(i);
  const pre = (t, style) => `<pre style="font-family:Arial,sans-serif;white-space:pre-wrap;${style}">${esc(t)}</pre>`;
  return `<!doctype html><html><body>${pre(main, 'font-size:15px')}${tech ? pre(tech, 'font-size:12px;color:#777') : ''}</body></html>`;
}

function bucharest(date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(date));
  const get = (t) => parts.find((p) => p.type === t).value;
  return { y: get('year'), m: Number(get('month')), d: Number(get('day')), time: `${get('hour')}:${get('minute')}` };
}

// "azi la 16:30" when `date` falls on the same Bucharest day as `ref`, else "pe 6 decembrie la 07:00".
export function whenRo(date, ref = new Date()) {
  const a = bucharest(date);
  const b = bucharest(ref);
  if (a.y === b.y && a.m === b.m && a.d === b.d) return `azi la ${a.time}`;
  return `pe ${a.d} ${MONTHS[a.m - 1]} la ${a.time}`;
}

// Romanian numerals: "2 probleme", "20 de probleme", "101 probleme".
function count(n, one, many) {
  if (n === 1) return `1 ${one}`;
  const r = n % 100;
  return n !== 0 && (r === 0 || r >= 20) ? `${n} de ${many}` : `${n} ${many}`;
}

function defFor(p) {
  const def = checkDef(p.check);
  if (def) return def;
  return p.label ? { ...UNKNOWN_CHECK, what: `${p.label}.` } : UNKNOWN_CHECK;
}

function rank(check) {
  const g = GRAVITY_ORDER.indexOf(defFor({ check }).gravity);
  const i = CHECK_ORDER.indexOf(check);
  return [g, i < 0 ? CHECK_ORDER.length : i];
}
const byRank = (a, b) => {
  const [ga, ia] = rank(a);
  const [gb, ib] = rank(b);
  return ga - gb || ia - ib;
};

function groupBy(items, keyFn) {
  const m = new Map();
  for (const it of items) {
    const k = keyFn(it);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(it);
  }
  return m;
}

// Groups by check, worst first (mare, medie, mică), ties in CHECKS order.
function sortedGroups(problems) {
  return [...groupBy(problems, (p) => p.check)].sort((a, b) => byRank(a[0], b[0]));
}

function capped(lines, indent = '  ') {
  const out = lines.slice(0, MAX_LISTED).map((l) => `${indent}${l}`);
  if (lines.length > MAX_LISTED) out.push(`${indent}și încă ${lines.length - MAX_LISTED}`);
  return out;
}

const placesOf = (items) => [...new Set(items.map((x) => s(pageOf(x.url).page)))];

function whereLines(items) {
  const pages = placesOf(items);
  return pages.length > 1 ? [`Apare în ${count(pages.length, 'loc', 'locuri')}:`, ...capped(pages)] : [];
}

function problemBlock(items) {
  const p = items[0];
  const d = defFor(p);
  const L = [`Ce nu merge: ${s(fill(d.what, p.url))}`];
  L.push(...whereLines(items));
  L.push(`Cât de grav e: ${cap(d.gravity)}. ${d.why}`);
  L.push(`Ce urmează: ${d.next}`);
  return L;
}

function techProblems(groups) {
  const L = [];
  for (const [check, items] of groups) {
    const big = items.length > MAX_LISTED;
    L.push(`${s(check)} (${items.length})`);
    const shown = big ? items.slice(0, MAX_LISTED) : items;
    for (const p of shown) {
      L.push(`  ${s(p.id)} ${s(p.url)}`);
      if (big && p !== items[0]) continue;
      if (p.viewport) L.push(`    viewport: ${s(p.viewport)}`);
      L.push(`    expected: ${s(p.expected)}`);
      L.push(`    actual: ${s(p.actual)}`);
      if (p.foundOn && p.foundOn.length) L.push(`    found on: ${p.foundOn.map(s).join(', ')}`);
    }
    if (big) {
      const tally = [...groupBy(items, (p) => s(p.actual))].map(([v, g]) => [v, g.length]).sort((a, b) => b[1] - a[1]);
      L.push(`  ... and ${items.length - MAX_LISTED} more; details shown for the first only`);
      L.push(`  actual across the group: ${tally.map(([v, c]) => `${v} (x${c})`).join(', ')}`);
    }
  }
  return L;
}

function finish(L) {
  const text = L.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
  return { text, html: toHtml(text) };
}

export function renderAlert({ newProblems = [], resolved = [], job, runUrl, now = new Date() }) {
  const n = newProblems.length;
  if (n === 0 && resolved.length === 0) return null;
  const blockedOnly = n > 0 && newProblems.every((p) => p.check === 'monitor_blocked');
  const groups = sortedGroups(newProblems);
  const at = whenRo(now, now);

  let subject;
  if (n === 1) subject = `elvo.io: ${s(phrase(newProblems[0]))}`;
  else if (n > 1) subject = `elvo.io: ${count(n, 'problemă', 'probleme')}, cea mai gravă: ${s(phrase(groups[0][1][0]))}`;
  else if (resolved.length === 1) subject = `elvo.io rezolvat: ${s(phrase(resolved[0]))}`;
  else subject = `elvo.io rezolvat: ${count(resolved.length, 'problemă', 'probleme')}`;

  const L = [];
  const resolvedLines = capped(resolved.map((r) => `- ${s(phrase(r))}`));
  if (n > 0) {
    if (blockedOnly) L.push(`Verificarea de ${at} nu s-a putut face până la capăt.`);
    else L.push(`Verificarea de ${at} a găsit ${n === 1 ? 'o problemă' : count(n, 'problemă', 'probleme')} pe elvo.io.`);
    L.push('');
    for (const [, items] of groups) {
      L.push(...problemBlock(items));
      L.push('');
    }
    if (resolved.length) {
      L.push('S-au rezolvat între timp:');
      L.push(...resolvedLines);
      L.push('');
    }
  } else {
    L.push(`Verificarea de ${at} arată că ${resolved.length === 1 ? 'problema de mai jos s-a rezolvat' : 'problemele de mai jos s-au rezolvat'}:`);
    L.push(...resolvedLines);
    L.push('');
    L.push('Nu ai nimic de făcut.');
    L.push('');
  }

  L.push(MARK);
  L.push(`job: ${s(job)}`);
  L.push(...techProblems(groups));
  for (const r of resolved) L.push(`resolved: ${s(r.check || r.label)} ${s(r.url)}`);
  if (runUrl) L.push(`run: ${s(runUrl)}`);

  const { text, html } = finish(L);
  const attachments = newProblems
    .filter((p) => Buffer.isBuffer(p.screenshot))
    .map((p) => ({ filename: `${s(p.check)}-${s(p.viewport || 'page')}-${s(p.id)}.png`.replace(/[^\w.\-]/g, '_'), content: p.screenshot }));
  return { subject, text, html, attachments };
}

export function renderSummary(state, now) {
  const from = new Date(now).getTime() - 7 * 24 * 3600 * 1000;
  const to = new Date(now).getTime();
  const inWeek = (d) => {
    const t = new Date(d).getTime();
    return t >= from && t <= to;
  };
  const runs = (state.history || []).filter((h) => inWeek(h.date));
  const clean = runs.filter((h) => h.total === 0).length;
  const open = Object.values(state.open || {});
  const resolved = (state.resolved || []).filter((r) => inWeek(r.date));
  const unverified = state.unverified || [];
  const allGood = runs.length > 0 && clean === runs.length && open.length === 0;

  const L = [];
  if (runs.length === 0) {
    L.push('Atenție: în ultimele 7 zile nu a rulat nicio verificare. Monitorul s-ar putea să fi rămas oprit.');
    L.push('Ce urmează: Mă uit eu la monitor în prima sesiune în care lucrăm pe site.');
    L.push('');
  }
  L.push(`Rezumatul verificărilor pe elvo.io din ultimele 7 zile, până ${whenRo(now, now)}.`);
  L.push(`Au rulat ${count(runs.length, 'verificare', 'verificări')}, ${clean} fără probleme.`);
  L.push('');

  if (open.length) {
    L.push(`Probleme încă deschise: ${open.length}`);
    const openGroups = [...groupBy(open, (p) => s(phrase(p)))].sort((a, b) => byRank(a[1][0].check, b[1][0].check));
    L.push(...capped(openGroups.map(([ph, items]) => {
      const g = defFor(items[0]).gravity;
      return `- ${ph} (${items.length > 1 ? `${count(items.length, 'loc', 'locuri')}, ` : ''}gravitate ${g})`;
    })));
  } else {
    L.push('Nu e nicio problemă deschisă.');
  }
  L.push('');
  if (resolved.length) {
    L.push(`Rezolvate săptămâna aceasta: ${resolved.length}`);
    L.push(...capped(resolved.map((r) => `- ${s(phrase(r))}`)));
    L.push('');
  }
  if (unverified.length) {
    L.push(`Linkuri pe care nu le-am putut verifica: ${unverified.length}`);
    L.push('  Sunt linkuri către alte site-uri, care au refuzat verificarea automată. Încerc din nou la următoarea verificare.');
    L.push('');
  }
  L.push(open.length ? 'Pentru fiecare problemă încă deschisă ai primit deja un email cu ce urmează.' : 'Nu ai nimic de făcut.');
  L.push('');

  L.push(MARK);
  L.push(`runs in window: ${runs.length}, clean: ${clean}`);
  for (const p of open) L.push(`open: ${s(p.check)} ${s(p.url)} since ${s(p.since)} actual ${s(p.actual)}${p.foundOn && p.foundOn.length ? ` found on ${s(p.foundOn[0])}` : ''}`);
  for (const r of resolved) L.push(`resolved: ${s(r.check || r.label)} ${s(r.url)} ${s(r.date)}`);
  for (const u of unverified) L.push(`unverified: ${s(u.url)} (${s(u.actual)})`);

  const { text, html } = finish(L);
  const subject = allGood ? 'elvo.io: rezumatul săptămânii, totul a mers' : 'elvo.io: rezumatul săptămânii';
  return { subject, text, html };
}

export function renderMonitorFailure(error, job, runUrl, now = new Date()) {
  const msg = s(error && error.message ? error.message : error);
  const L = [
    `Verificarea de ${whenRo(now, now)} nu s-a terminat.`,
    '',
    'Ce nu merge: Monitorul a avut o eroare și nu a putut termina verificarea. Eroarea e la monitor, nu la site.',
    'Cât de grav e: Mică. Site-ul poate fi în regulă, doar că verificarea de acum lipsește.',
    'Ce urmează: Verificarea pornește din nou singură la ora programată. Dacă primești acest email de mai multe ori la rând, mă uit eu la el.',
    '',
    MARK,
    `job: ${s(job)}`,
    `error: ${msg}`,
  ];
  if (runUrl) L.push(`run: ${s(runUrl)}`);
  const { text, html } = finish(L);
  return { subject: 'elvo.io: monitorul are o problemă (site-ul poate fi în regulă)', text, html };
}
// ---- repair report (phase 2) ----
// result = { outcome, problems, branch?, summary?, cause?, changedFiles?, recheck?, patch?, stagingDeployed?, runUrl }
// - outcome: 'fixed' | 'failed' | 'not_fixable' | 'copy_proposal'; problems: the group that was worked on.
// - summary: plain Romanian from the agent (what changed, why it cannot be fixed, or the copy proposal). Shown on top.
// - cause: technical reason (diff guard, build output). Shown only below the Claude line, like patch.
// - recheck: { newProblems, stillThere, blocked?, stagingBlocked? } from the re-check (compareRecheck in elvo-website):
//   the full check of the local copy of the fixed build plus the smoke check of real staging.
//   Its presence (or stagingDeployed: true) means the branch reached staging, so staging was put back.
// - stagingRestored: false when putting staging back on main did not succeed (the report job knows the
//   restore result); the email then says staging still has the attempted fix instead of claiming it was put back.
// - A blocked staging smoke check: cause 'staging blocked' (or recheck.stagingBlocked: true); outcome failed.
const OUTCOMES = ['fixed', 'failed', 'not_fixable', 'copy_proposal'];
const PATCH_MAX = 20000;
const NEXT_SESSION = 'Ce urmează: Mă uit eu la ea în prima sesiune în care lucrăm pe site.';

// Text written by the agent: comma-below diacritics, no dashes, one line, ending in a full stop.
function agentSentence(v) {
  const t = s(v)
    .replace(/\u015f/g, '\u0219').replace(/\u015e/g, '\u0218').replace(/\u0163/g, '\u021b').replace(/\u0162/g, '\u021a')
    .replace(/\s+/g, ' ').trim();
  if (!t) return '';
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

function stagingLink(p) {
  try {
    const u = new URL((p.foundOn && p.foundOn[0]) || p.url);
    return `${config.STAGING}${u.pathname}${u.search}${u.hash}`;
  } catch {
    return '';
  }
}

export function renderFixReport(result) {
  const r = result || {};
  if (!OUTCOMES.includes(r.outcome)) throw new Error(`unknown outcome: ${s(r.outcome)}`);
  if (!Array.isArray(r.problems) || r.problems.length === 0) throw new Error('result has no problems');
  const groups = sortedGroups(r.problems);
  const first = groups[0][1][0];
  const places = placesOf(r.problems).length;
  const morePlaces = places === 2 ? 'un loc' : count(places - 1, 'loc', 'locuri');
  const name = s(phrase(first)) + (places > 1 ? ` (și în încă ${morePlaces})` : '');
  const recheck = r.recheck || null;
  const newProblems = (recheck && recheck.newProblems) || [];
  const stillThere = (recheck && recheck.stillThere) || [];
  const summary = agentSentence(r.summary);

  const whatBroke = (label, withGravity) => {
    const L = [];
    for (const [, items] of groups) {
      const d = defFor(items[0]);
      L.push(`${label}: ${s(fill(d.what, items[0].url))}`);
      L.push(...whereLines(items));
      if (withGravity) L.push(`Cât de grav e: ${cap(d.gravity)}. ${d.why}`);
    }
    return L;
  };

  let subject;
  const L = [];
  if (r.outcome === 'fixed') {
    subject = `elvo.io: am reparat pe site-ul de test: ${name}`;
    L.push('Am găsit o problemă și am reparat-o pe site-ul de test.', '');
    L.push(...whatBroke('Ce nu mergea', false));
    L.push(`Ce am schimbat: ${summary || 'o modificare mică în codul site-ului.'}`);
    L.push('Am verificat apoi tot site-ul, cu reparația inclusă: totul merge, inclusiv ce nu am atins.');
    L.push('Pe site-ul live nu se schimbă nimic fără acordul tău. Scrie-mi „da” și o pun pe live, sau „nu” și o șterg.');
  } else if (r.outcome === 'failed') {
    subject = `elvo.io: nu am reușit să repar automat: ${name}`;
    L.push('Am încercat să repar automat o problemă, dar nu a mers.', '');
    L.push(...whatBroke('Ce nu merge', true));
    const stagingBlocked = /staging blocked/i.test(String(r.cause || '')) || !!(recheck && recheck.stagingBlocked);
    const why = [];
    if (stillThere.length) why.push('După reparație, problema era tot acolo.');
    if (newProblems.length) {
      const extra = newProblems.length - 1;
      const more = extra === 1 ? ' și încă o problemă' : extra > 1 ? ` și încă ${count(extra, 'problemă', 'probleme')}` : '';
      why.push(`Reparația ar fi stricat altceva pe site: ${s(phrase(newProblems[0]))}${more}.`);
    }
    if (!why.length && stagingBlocked) why.push('Reparația a trecut verificarea completă. După ce am pus-o pe site-ul de test, acesta a blocat verificarea automată, așa că nu pot confirma că a ajuns acolo.');
    if (!why.length && recheck) why.push('Verificarea de după reparație nu s-a putut face până la capăt, așa că nu pot spune că e reparată.');
    if (!why.length) why.push('Reparația nu a trecut de verificările automate.');
    L.push(`Ce s-a întâmplat: ${why.join(' ')}`);
    if (r.stagingRestored === false) L.push('Site-ul de test a rămas pe versiunea cu reparația, pentru că nu am reușit să-l pun înapoi. Site-ul live nu a fost atins.');
    else if (recheck || stagingBlocked || r.stagingDeployed === true) L.push('Site-ul de test a revenit la versiunea de dinainte. Site-ul live nu a fost atins.');
    else L.push('Nu am pus nimic pe site-ul de test, iar site-ul live nu a fost atins.');
    L.push(NEXT_SESSION);
  } else if (r.outcome === 'not_fixable') {
    subject = `elvo.io: nu pot repara automat: ${name}`;
    L.push('Am găsit o problemă pe care nu o pot repara automat.', '');
    L.push(...whatBroke('Ce nu merge', true));
    const fallback = (r.changedFiles || []).length
      ? 'Reparația ar fi schimbat fișiere de setări ale site-ului, pe care nu le schimb singur.'
      : 'Nu am găsit în codul site-ului o schimbare sigură care s-o repare.';
    L.push(`De ce nu o repar automat: ${summary || fallback}`);
    L.push('Site-ul de test și site-ul live nu au fost atinse.');
    L.push(NEXT_SESSION);
  } else {
    subject = `elvo.io: am nevoie de decizia ta: ${name}`;
    L.push('Am găsit o problemă care se rezolvă schimbând un text de pe site.', '');
    L.push(...whatBroke('Ce nu merge', true));
    L.push(`Ce propun: ${summary || 'o schimbare de text pe pagina respectivă.'}`);
    L.push('Textele de pe site se schimbă doar cu acordul tău, așa că nu am schimbat nimic, nici pe site-ul de test, nici pe cel live.');
    L.push('Ce urmează: Îți arăt propunerea în prima sesiune în care lucrăm pe site și o pun doar dacă ești de acord.');
  }
  L.push('');

  L.push(MARK);
  L.push(`outcome: ${s(r.outcome)}`);
  if (r.branch) L.push(`branch: ${s(r.branch)}`);
  if ((r.changedFiles || []).length) L.push(`changed files: ${r.changedFiles.map(s).join(', ')}`);
  if (r.outcome === 'fixed') {
    const link = stagingLink(first);
    if (link) L.push(`staging: ${link}`);
  }
  L.push(...techProblems(groups));
  for (const p of stillThere) L.push(`still there after fix: ${s(p.check)} ${s(p.url)}${p.viewport ? ` (${s(p.viewport)})` : ''}`);
  for (const p of newProblems) L.push(`new after fix: ${s(p.check)} ${s(p.url)}${p.viewport ? ` (${s(p.viewport)})` : ''} actual ${s(p.actual)}`);
  if (recheck && recheck.blocked) L.push('recheck: blocked');
  if (r.stagingRestored === false) L.push('staging restore: failed');
  if (r.cause) L.push(`cause: ${s(r.cause)}`);
  if (r.patch) {
    const patch = s(r.patch);
    L.push('patch:', patch.length > PATCH_MAX ? `${patch.slice(0, PATCH_MAX)}\n... (cut at ${PATCH_MAX} characters)` : patch);
  }
  if (r.runUrl) L.push(`run: ${s(r.runUrl)}`);

  const { text, html } = finish(L);
  return { subject: s(`${r.test === true ? '[TEST] ' : ''}${subject}`), text, html };
}

export async function sendMail(message, transport) {
  let t = transport;
  const from = process.env.SMTP_USER;
  const to = process.env.ALERT_TO;
  if (!t) {
    const need = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'ALERT_TO'];
    const missing = need.filter((k) => !process.env[k]);
    if (missing.length) throw new Error(`Lipsesc variabilele de mediu: ${missing.join(', ')}`);
    const port = Number(process.env.SMTP_PORT);
    t = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
  }
  await t.sendMail({
    from,
    to,
    subject: message.subject,
    text: message.text,
    html: message.html,
    attachments: message.attachments,
  });
}
