import { config } from './config.js';
import { fetchUrl, mapLimit } from './http.js';
import { extractLinks } from './links.js';
import { getSitemapUrls } from './sitemap.js';
import { makeProblem } from './problem.js';

const EXTERNAL_CONCURRENCY = 8; // many different hosts; the 4-request limit is for elvo.io
const PER_HOST_LIMIT = 2; // at most 2 requests at once to one external host
const FORM_DELAY_MS = 4000; // the server rejects a token younger than 3 s
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const describe = (r) => (r.status ? String(r.status) : r.error || 'no response');
const isBlogPage = (u) => {
  const p = new URL(u).pathname.replace(/\/+$/, '');
  return p === '/blog' || p.startsWith('/blog/');
};

// 'ok' | 'unverified' | 'broken'. Unverified = we could not tell (WAF, rate limit, odd status, timeout).
function classify(r) {
  if (r.blocked || r.status === 403 || r.status === 429) return 'unverified';
  if (r.status >= 200 && r.status < 400) return 'ok';
  if (r.status === 404 || r.status === 410 || (r.status >= 500 && r.status < 600)) return 'broken';
  if (!r.status && r.error === 'ENOTFOUND') return 'broken';
  return 'unverified';
}

async function probeExternal(url, fetchFn) {
  let r = await fetchFn(url, { method: 'HEAD', timeoutMs: 15000 });
  if (r.status === 405 || r.status === 501) r = await fetchFn(url, { method: 'GET', timeoutMs: 15000 });
  return r;
}

// "token 500", "POST ECONNRESET" are worth one more POST on the recheck; "POST 422" or "POST 401" are not.
function worthReposting(actual) {
  const m = /^(?:token|POST) (\S+)/.exec(actual || '');
  if (!m) return false;
  return /^5\d\d$/.test(m[1]) || !/^\d+$/.test(m[1]);
}

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;

export async function runTier3({
  base = config.PROD, staging = config.STAGING, stagingAuth, only,
  fetch: fetchFn = fetchUrl, sleep = defaultSleep, now = () => new Date(), stats,
} = {}) {
  base = base.replace(/\/+$/, '');
  const P = (check, url, expected, actual, extra = {}) => makeProblem({ check, url, expected, actual, job: 'tier3', ...extra });
  const blockedProblem = () => [P('monitor_blocked', base, 'normal responses', 'requests were challenged or rate limited')];

  // per-host gate: a queue of waiters per hostname, at most PER_HOST_LIMIT running
  const hostState = new Map();
  const withHost = async (url, fn) => {
    let host = url;
    try { host = new URL(url).host; } catch { /* keep raw url */ }
    const h = hostState.get(host) || { running: 0, waiting: [] };
    hostState.set(host, h);
    if (h.running >= PER_HOST_LIMIT) await new Promise((resolve) => h.waiting.push(resolve));
    else h.running++;
    try {
      return await fn();
    } finally {
      const next = h.waiting.shift();
      if (next) next(); else h.running--;
    }
  };

  const checkExternal = async (url, foundOn) => {
    const r = await withHost(url, () => probeExternal(url, fetchFn));
    const verdict = classify(r);
    if (verdict === 'ok') return null;
    const extra = foundOn && foundOn.length ? { foundOn } : {};
    if (verdict === 'unverified') return P('external_unverified', url, '2xx or 3xx', r.blocked && !r.status ? 'blocked' : describe(r), extra);
    return P('external_link', url, '2xx or 3xx', describe(r), extra);
  };

  const checkForm = async () => {
    const root = staging.replace(/\/+$/, '');
    const url = `${root}/api/contact.php`;
    if (!stagingAuth) return P('staging_form', url, 'STAGING_BASIC_AUTH set', 'STAGING_BASIC_AUTH missing, form not checked', { severity: 'check' });
    const fail = (actual) => P('staging_form', url, '200 {"ok":true}', actual);
    const tok = await fetchFn(`${root}/api/contact-token.php`, { auth: stagingAuth, timeoutMs: 20000 });
    let token;
    try { token = JSON.parse(tok.body).token; } catch { /* not JSON */ }
    if (tok.status !== 200 || typeof token !== 'string' || !token) return fail(`token ${describe(tok)}`);
    await sleep(FORM_DELAY_MS);
    const form = new URLSearchParams({
      full_name: 'TEST monitor',
      business_email: `monitor-test+${ymd(now())}@elvo.io`,
      company_name: '[TEST monitor]',
      country_region: 'Romania',
      chargers_count: '0-20',
      privacy_consent: '1',
      how_found: 'other',
      how_found_detail: 'automated monitor test',
      business_case: 'Automated weekly monitor test for charging stations, please ignore this lead.',
      locale: 'en',
      website_url: '',
      form_token: token,
    });
    const res = await fetchFn(url, {
      method: 'POST', auth: stagingAuth, timeoutMs: 30000,
      headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString(),
    });
    if (res.status !== 200) return fail(`POST ${describe(res)}`);
    let ok = false;
    try { ok = JSON.parse(res.body).ok === true; } catch { /* not JSON */ }
    return ok ? null : fail('POST 200 without ok:true');
  };

  // ---- re-run only what failed; the form is POSTed again only after a 5xx or a network error ----
  if (only) {
    const out = [];
    const ext = only.filter((p) => p.check === 'external_link');
    const form = only.filter((p) => p.check === 'staging_form');
    const redoAll = only.some((p) => p.check === 'monitor_blocked');
    if (redoAll) return runTier3({ base, staging, stagingAuth, fetch: fetchFn, sleep, now, stats });
    out.push(...(await mapLimit(ext, EXTERNAL_CONCURRENCY, async (orig) => (await checkExternal(orig.url, orig.foundOn)) || null)));
    for (const orig of form) out.push(worthReposting(orig.actual) ? await checkForm() : orig);
    return out.filter(Boolean);
  }

  // ---- full run ----
  let pages;
  try {
    pages = (await getSitemapUrls(base, { fetch: fetchFn })).filter(isBlogPage);
  } catch (e) {
    if (e.blocked) return blockedProblem();
    throw e;
  }
  if (pages.length === 0) throw new Error('sitemap has no /blog pages, nothing was checked');

  const links = new Map(); // external url -> foundOn[]
  let blocked = false;
  await mapLimit(pages, config.CONCURRENCY, async (page) => {
    const r = await fetchFn(page);
    if (r.blocked) { blocked = true; return; }
    if (!(r.status >= 200 && r.status < 300)) return; // a dead page is tier 1's job
    for (const u of extractLinks(r.body, r.finalUrl).external) {
      const found = links.get(u) || [];
      if (found.length < 3 && !found.includes(page)) found.push(page);
      links.set(u, found);
    }
  });
  if (blocked) return blockedProblem();
  if (stats) { stats.pages = pages.length; stats.links = links.size; }

  const problems = (await mapLimit([...links.entries()], EXTERNAL_CONCURRENCY, ([u, found]) => checkExternal(u, found))).filter(Boolean);
  if (staging) {
    const f = await checkForm();
    if (f) problems.push(f);
  }
  return problems;
}
