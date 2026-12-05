import nodemailer from 'nodemailer';

const MAX_LISTED = 10;
const OPENING = 'Am gasit pe elvo.io lucruri care nu merg pentru vizitatori.';
const CLOSING = 'Te anunt din nou cand sunt rezolvate.';
const BLOCKED_OPENING = 'Monitorul a fost blocat de protectia site-ului si nu a putut verifica elvo.io. Site-ul poate fi in regula.';
const BLOCKED_CLOSING = 'Verific din nou la urmatoarea rulare.';
const GENERIC_IMPACT = 'Vizitatorii pot intalni o problema pe site.';

const IMPACT = {
  page: 'Unele pagini nu se deschid deloc.',
  link: 'Vizitatorii dau de o pagina de eroare cand apasa pe un link.',
  asset: 'Unele pagini se pot afisa fara stil sau fara imagini.',
  anchor: 'Unele linkuri duc la inceputul paginii in loc de sectiunea promisa.',
  required_file: 'Un fisier public pe care il citesc motoarele de cautare sau asistentii AI lipseste.',
  sensitive_path: 'Un fisier intern poate fi citit de oricine de pe internet.',
  security_header: 'Site-ul trimite browserelor o setare de securitate gresita.',
  tls: 'Daca certificatul de securitate expira, browserele afiseaza vizitatorilor un avertisment si nu mai deschid site-ul.',
  contact_api: 'Formularul de contact poate sa nu trimita mesajele.',
  subdomain: 'Un subdomeniu al Elvo nu raspunde.',
  sitemap: 'Motoarele de cautare nu mai gasesc lista paginilor site-ului.',
  monitor_blocked: 'Site-ul poate fi in regula, dar monitorul a fost blocat, deci rezultatele nu sunt de incredere.',
  render_css: 'Unele pagini se afiseaza fara stil.',
  render_font: 'Unele pagini se afiseaza cu un font gresit.',
  overflow: 'Pe unele ecrane continutul iese din pagina si apare o bara de derulare pe orizontala.',
  chrome: 'Antetul sau subsolul unor pagini lipseste sau este stricat.',
  image: 'Unele imagini nu se afiseaza.',
  console: 'Unele pagini au erori in browser, iar partea interactiva poate sa nu mearga.',
  lang_switcher: 'Vizitatorii nu pot schimba limba site-ului.',
  country_switcher: 'Vizitatorii nu pot schimba tara sau moneda.',
  lang_redirect: 'Unii vizitatori ajung pe limba gresita a site-ului.',
  faq: 'Intrebarile frecvente nu se deschid.',
  cta: 'Un buton de actiune important nu duce unde trebuie.',
  contact_form: 'Vizitatorii nu pot trimite formularul de contact.',
  chat_widget: 'Fereastra de chat nu apare pentru vizitatori.',
  chatbot: 'Asistentul din chat nu raspunde corect vizitatorilor.',
  external_link: 'Un link catre alt site pare mort.',
  staging_form: 'Formularul de pe site-ul de test nu mai functioneaza.',
};

// Strip en-dash and em-dash from anything interpolated.
const s = (v) => String(v ?? '').replace(/[\u2013\u2014]/g, '-');
const esc = (v) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function toHtml(text) {
  return `<!doctype html><html><body><pre style="font-family:Arial,sans-serif;font-size:14px;white-space:pre-wrap">${esc(text)}</pre></body></html>`;
}

function groupBy(items, keyFn) {
  const m = new Map();
  for (const it of items) {
    const k = keyFn(it);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(it);
  }
  return m;
}

function listUrls(items, withFoundOn = true) {
  const lines = items.slice(0, MAX_LISTED).map((p) => {
    const where = withFoundOn && p.foundOn && p.foundOn.length ? ` (gasit pe: ${s(p.foundOn[0])})` : '';
    return `  - ${s(p.url)}${where}`;
  });
  if (items.length > MAX_LISTED) lines.push(`  ... si inca ${items.length - MAX_LISTED}`);
  return lines;
}

export function renderAlert({ newProblems = [], resolved = [], job, runUrl }) {
  const n = newProblems.length;
  if (n === 0 && resolved.length === 0) return null;
  const blockedOnly = n > 0 && newProblems.every((p) => p.check === 'monitor_blocked');
  let subject;
  if (n === 1) subject = `[Monitor elvo.io] Problema: ${s(newProblems[0].label)}`;
  else if (n > 1) subject = `[Monitor elvo.io] ${n} probleme noi pe site`;
  else if (resolved.length === 1) subject = `[Monitor elvo.io] Rezolvat: ${s(resolved[0].label)}`;
  else subject = `[Monitor elvo.io] Rezolvat: ${resolved.length} probleme`;

  const groups = groupBy(newProblems, (p) => p.check);
  const L = [];

  if (n > 0) {
    L.push(blockedOnly ? BLOCKED_OPENING : OPENING);
    const impacts = new Set();
    for (const [check] of groups) impacts.add(Object.hasOwn(IMPACT, check) ? IMPACT[check] : GENERIC_IMPACT);
    if (blockedOnly) impacts.delete(IMPACT.monitor_blocked);
    L.push(...impacts);
    L.push('');
    for (const [, items] of groups) {
      L.push(`${s(items[0].label)}: ${items.length}`);
      L.push(...listUrls(items));
      L.push('');
    }
  } else {
    L.push('Problemele de mai jos nu mai apar la ultima verificare, au fost rezolvate.');
    L.push('');
  }

  if (resolved.length) {
    L.push(`Rezolvate (${resolved.length})`);
    for (const r of resolved.slice(0, MAX_LISTED)) L.push(`  - ${s(r.label)}: ${s(r.url)}`);
    if (resolved.length > MAX_LISTED) L.push(`  ... si inca ${resolved.length - MAX_LISTED}`);
    L.push('');
  }

  if (n > 0) {
    L.push(blockedOnly ? BLOCKED_CLOSING : CLOSING);
    L.push('');
  }

  L.push('Detalii tehnice');
  L.push(`Verificare: ${s(job)}`);
  for (const [check, items] of groups) {
    const sample = items.length > MAX_LISTED ? [items[0]] : items;
    L.push(`${s(check)} (${items.length})`);
    for (const p of sample) {
      L.push(`  ${items.length > MAX_LISTED ? 'exemplu' : s(p.url)}`);
      if (p.viewport) L.push(`    viewport: ${s(p.viewport)}`);
      L.push(`    asteptat: ${s(p.expected)}`);
      L.push(`    gasit: ${s(p.actual)}`);
    }
    if (items.length > MAX_LISTED) {
      const tally = [...groupBy(items, (p) => s(p.actual))].map(([v, g]) => [v, g.length]).sort((a, b) => b[1] - a[1]);
      L.push('  (exemplu pentru primul din lista; valorile pot diferi)');
      L.push(`  gasit in grup: ${tally.map(([v, c]) => `${v} (x${c})`).join(', ')}`);
    }
  }
  if (runUrl) L.push(`Rularea: ${s(runUrl)}`);

  const text = L.join('\n').replace(/\n{3,}/g, '\n\n');
  const attachments = newProblems
    .filter((p) => Buffer.isBuffer(p.screenshot))
    .map((p) => ({ filename: `${s(p.check)}-${s(p.viewport || 'page')}-${s(p.id)}.png`.replace(/[^\w.\-]/g, '_'), content: p.screenshot }));
  return { subject, text, html: toHtml(text), attachments };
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
  const ext = open.filter((p) => p.check === 'external_link');
  const unverified = state.unverified || [];
  const openMain = open.filter((p) => p.check !== 'external_link');

  const L = [];
  if (runs.length === 0) {
    L.push('Atentie: in ultimele 7 zile nu a rulat nicio verificare. Monitorul s-ar putea sa fi ramas oprit.');
    L.push('');
  }
  L.push('Rezumatul ultimelor 7 zile pentru elvo.io.');
  L.push(`Au rulat ${runs.length} verificari, ${clean} fara probleme.`);
  L.push('');
  L.push(`Probleme deschise acum: ${openMain.length}`);
  for (const [label, items] of groupBy(openMain, (p) => p.label)) L.push(`  - ${s(label)}: ${items.length}`);
  L.push('');
  L.push(`Rezolvate in aceasta saptamana: ${resolved.length}`);
  for (const r of resolved.slice(0, MAX_LISTED)) L.push(`  - ${s(r.label)}: ${s(r.url)}`);
  if (resolved.length > MAX_LISTED) L.push(`  ... si inca ${resolved.length - MAX_LISTED}`);
  L.push('');
  L.push(`Linkuri externe de verificat: ${ext.length + unverified.length}`);
  for (const p of ext.slice(0, MAX_LISTED)) {
    const where = p.foundOn && p.foundOn.length ? ` (gasit pe: ${s(p.foundOn[0])})` : '';
    L.push(`  - ${s(p.url)}${where}`);
  }
  for (const u of unverified.slice(0, MAX_LISTED)) L.push(`  - ${s(u.url)} (nu am putut verifica: ${s(u.actual)})`);
  const text = L.join('\n');
  return { subject: '[Monitor elvo.io] Rezumatul saptamanii', text, html: toHtml(text) };
}

export function renderMonitorFailure(error, job, runUrl) {
  const msg = s(error && error.message ? error.message : error);
  const L = [
    'Monitorul insusi a avut o eroare si verificarea nu s-a terminat. Asta nu inseamna ca site-ul are probleme: site-ul poate fi in regula.',
    'Rularea urmatoare porneste singura la ora programata.',
    '',
    'Detalii tehnice',
    `Verificare: ${s(job)}`,
    `Eroare: ${msg}`,
  ];
  if (runUrl) L.push(`Rularea: ${s(runUrl)}`);
  return { subject: '[Monitor elvo.io] Monitorul are o problema (site-ul poate fi in regula)', text: L.join('\n') };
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
