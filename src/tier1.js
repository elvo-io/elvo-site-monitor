import { config } from './config.js';
import { fetchUrl, mapLimit } from './http.js';
import { extractLinks } from './links.js';
import { getSitemapUrls } from './sitemap.js';
import { makeProblem } from './problem.js';
import { tlsDaysLeft } from './tls.js';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasId = (html, id) => new RegExp(`(?<![\\w-])(?:id|name)\\s*=\\s*(?:"${esc(id)}"|'${esc(id)}'|${esc(id)}(?=[\\s>/]))`, 'i').test(html);
const describe = (r) => (r.status ? String(r.status) : r.error || 'no response');
const is2xx = (r) => r.status >= 200 && r.status < 300;

// auth ('user:pass') is sent only to the base origin (staging Basic Auth). skip lists checks that are never
// run or reported (prod-only checks on staging). rehostFrom (one origin or a list) is treated as this site:
// sitemap URLs and links on those origins are rewritten to base, so staging or a local copy
// (http://localhost:8080) is checked on itself.
// paths: smoke mode. Only '/' plus these page paths are fetched (one by one), nothing site-wide, within a hard
// request cap. budget ({ left, cap }) may be shared across calls (first pass and confirmation). A run that hits
// the cap returns one monitor_blocked problem whose actual starts with "incomplete:", never a clean result.
// marker ({ path, text }, smoke mode only): fetched first, within the cap; a body without `text` means the
// expected build is not there, which is incomplete too.
// requirePages (every target except production): a sitemap that cannot be read or is empty means nothing
// was checked, so the run is incomplete instead of a pass with only a sitemap problem.
// stats.pages is set to the number of pages checked.
export async function runTier1({ base = config.PROD, only, tlsHost, subdomains, tlsFn = tlsDaysLeft, stats, auth, skip, rehostFrom, paths, budget, marker, requirePages } = {}) {
  base = base.replace(/\/+$/, '');
  const origin = new URL(base).origin;
  const skipped = new Set(skip || []);
  const on = (check) => !skipped.has(check);
  const isProd = base === config.PROD;
  if (tlsHost === undefined && isProd) tlsHost = new URL(base).hostname;
  if (subdomains === undefined) subdomains = isProd ? ['https://my.elvo.io/auth/login', 'https://manual.elvo.io/'] : [];
  if (paths && !budget) budget = { left: config.SMOKE_MAX_REQUESTS, cap: config.SMOKE_MAX_REQUESTS };
  const concurrency = budget ? 1 : config.CONCURRENCY; // one at a time, so the cap holds exactly

  let blocked = false;
  let blockedCount = 0;
  let firstBlocked = null;
  let rawCount = 0;
  let incomplete = 0; // requests not made because the cap was reached
  let unfinished = null; // why the run could not check what it should have ("incomplete: ...")
  const cache = new Map();
  const raw = async (url, opts = {}) => {
    let own = false;
    try { own = new URL(url).origin === origin; } catch { /* not a URL: fetchUrl reports it */ }
    let req = auth && own ? { auth, ...opts } : opts;
    let maxRedirects = opts.maxRedirects ?? 5;
    if (budget) {
      if (budget.left <= 0) {
        incomplete++;
        return { url, finalUrl: url, status: 0, headers: {}, body: '', redirects: 0, blocked: false, error: 'request cap reached' };
      }
      budget.left--;
      maxRedirects = Math.min(maxRedirects, budget.left); // every redirect is one more request
      req = { ...req, maxRedirects };
    }
    rawCount++;
    const r = await fetchUrl(url, req);
    if (budget) {
      budget.left -= r.redirects;
      if (r.error === 'too_many_redirects' && maxRedirects < (opts.maxRedirects ?? 5)) incomplete++;
    }
    if (r.blocked) {
      blocked = true;
      blockedCount++;
      firstBlocked ||= `${describe(r)} ${url}`;
    }
    return r;
  };
  const get = (url) => {
    if (!cache.has(url)) cache.set(url, raw(url));
    return cache.get(url);
  };
  const P = (check, url, expected, actual, extra = {}) => makeProblem({ check, url, expected, actual, job: 'tier1', ...extra });
  const sitemapUrl = `${base}/sitemap-index.xml`;

  // ---- individual checks: each returns a Problem or null; blocked responses never become problems ----
  const checkPage = async (url) => {
    const r = await get(url);
    return r.blocked || r.status === 200 ? null : P('page', url, '200', describe(r));
  };
  const checkLink = async (url) => {
    const r = await get(url);
    return r.blocked || is2xx(r) ? null : P('link', url, '2xx', describe(r));
  };
  const checkAsset = async (url) => {
    const r = await get(url);
    if (r.blocked) return null;
    if (!is2xx(r)) return P('asset', url, '2xx, not empty', describe(r));
    return r.body.length ? null : P('asset', url, '2xx, not empty', 'empty file');
  };
  const checkAnchor = async (url, id) => {
    const r = await get(url);
    if (r.blocked || !is2xx(r)) return null; // dead target is reported as page/link
    return hasId(r.body, id) ? null : P('anchor', `${url}#${id}`, `element with id "${id}"`, 'not found');
  };
  const checkRequired = async (path) => {
    const url = `${base}${path}`;
    const r = await get(url);
    if (r.blocked) return null;
    if (r.status !== 200) return P('required_file', url, '200, not empty', describe(r));
    return r.body.length ? null : P('required_file', url, '200, not empty', 'empty file');
  };
  const checkSensitive = async (path) => {
    const url = `${base}${path}`;
    const r = await raw(url, { maxRedirects: 0 });
    return !r.blocked && r.status === 200 ? P('sensitive_path', url, 'not 200', '200') : null;
  };
  const checkHeader = async () => {
    const url = `${base}/`;
    const r = await get(url);
    if (r.blocked || !r.status) return null;
    const bad = [];
    if (!r.headers['strict-transport-security']) bad.push('strict-transport-security missing');
    if (r.headers['x-powered-by'] !== undefined) bad.push('x-powered-by present');
    return bad.length ? P('security_header', url, 'HSTS present, x-powered-by absent', bad.join('; ')) : null;
  };
  const checkTls = async (host) => {
    const url = `https://${host}`;
    try {
      const d = await tlsFn(host);
      return d < config.TLS_MIN_DAYS ? P('tls', url, `at least ${config.TLS_MIN_DAYS} days left`, `${Math.floor(d)} days left`) : null;
    } catch (e) {
      return P('tls', url, 'valid certificate', `error: ${e.message}`);
    }
  };
  const checkContact = async () => {
    const url = `${base}/api/contact.php`;
    const g = await raw(url);
    if (g.blocked) return null;
    if (g.status !== 405) return P('contact_api', url, 'GET 405', `GET ${describe(g)}`);
    const p = await raw(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: '' });
    if (p.blocked) return null;
    let ok = false;
    try { ok = JSON.parse(p.body).ok === true; } catch { /* not JSON */ }
    return p.status === 200 && ok ? null : P('contact_api', url, 'POST without token 200 {ok:true}', `POST ${describe(p)}`);
  };
  const checkToken = async () => {
    const url = `${base}/api/contact-token.php`;
    const r = await raw(url);
    if (r.blocked) return null;
    let token;
    try { token = JSON.parse(r.body).token; } catch { /* not JSON */ }
    return r.status === 200 && typeof token === 'string' && token.length ? null : P('contact_api', url, '200 JSON with non-empty token', describe(r));
  };
  const checkSubdomain = async (url) => {
    const r = await get(url);
    return r.blocked || (r.status >= 200 && r.status < 400) ? null : P('subdomain', url, '2xx or 3xx', describe(r));
  };
  // returns { urls } or { problem }; flags blocked when the sitemap request was challenged
  const checkSitemap = async () => {
    try {
      return { urls: await getSitemapUrls(base, { fetch: get, rehostFrom }) };
    } catch (e) {
      if (e.blocked) { blocked = true; return {}; }
      return { problem: P('sitemap', sitemapUrl, 'sitemap with at least one URL', e.message) };
    }
  };

  const finish = (problems) => {
    if (stats) stats.fetched = rawCount;
    // `actual` goes to the email only; publicLine() never prints it.
    if (blocked) return [P('monitor_blocked', base, 'normal responses', blockedCount ? `${blockedCount} cereri blocate; prima: ${firstBlocked}` : 'requests were challenged or rate limited')];
    if (unfinished) return [P('monitor_blocked', base, 'a complete check of the expected build', unfinished)];
    // A capped smoke run checked only part of what it was asked to: never report it as clean.
    if (incomplete) return [P('monitor_blocked', base, `all pages checked within ${budget.cap || config.SMOKE_MAX_REQUESTS} requests`, `incomplete: request cap of ${budget.cap || config.SMOKE_MAX_REQUESTS} reached; ${incomplete} requests not made`)];
    const seen = new Set();
    return problems.filter((p) => p && on(p.check) && !seen.has(p.id) && seen.add(p.id));
  };

  // ---- re-run only the given problems ----
  if (only) {
    const run = {
      page: (p) => checkPage(p.url),
      link: (p) => checkLink(p.url),
      asset: (p) => checkAsset(p.url),
      anchor: (p) => { const i = p.url.indexOf('#'); return checkAnchor(p.url.slice(0, i), p.url.slice(i + 1)); },
      required_file: (p) => checkRequired(new URL(p.url).pathname),
      sensitive_path: (p) => checkSensitive(new URL(p.url).pathname),
      security_header: () => checkHeader(),
      tls: (p) => checkTls(tlsHost || new URL(p.url).hostname),
      contact_api: (p) => (p.url.endsWith('/contact-token.php') ? checkToken() : checkContact()),
      subdomain: (p) => checkSubdomain(p.url),
      sitemap: async () => (await checkSitemap()).problem,
      monitor_blocked: async () => { await get(`${base}/`); if (!paths) await get(sitemapUrl); return null; },
    };
    const out = await mapLimit(only, concurrency, async (orig) => {
      if (!on(orig.check)) return null;
      const fn = run[orig.check];
      if (!fn) return orig; // unknown check: keep it, never silently resolve
      const p = await fn(orig);
      if (p && orig.foundOn) p.foundOn = orig.foundOn;
      return p;
    });
    return finish(out);
  }

  // ---- smoke run: '/' plus the given pages, nothing else ----
  if (paths) {
    if (marker) {
      const r = await get(base + marker.path);
      if (!r.blocked && !incomplete && !(r.status === 200 && r.body.includes(marker.text))) unfinished = 'incomplete: deploy marker missing';
    }
    const pages = [...new Set(['/', ...paths].map((p) => base + p))];
    if (stats) stats.pages = pages.length;
    return finish(await mapLimit(pages, concurrency, checkPage));
  }

  // ---- full run ----
  const problems = [];
  if (stats) stats.pages = 0;
  const sm = await checkSitemap();
  if (blocked) return finish([]);
  if (sm.problem && requirePages) {
    unfinished = `incomplete: sitemap unreadable (${sm.problem.actual})`;
    return finish([]);
  }
  if (sm.problem) problems.push(sm.problem);

  if (sm.urls) {
    const pages = sm.urls;
    if (stats) stats.pages = pages.length;
    const pageSet = new Set(pages);
    problems.push(...(await mapLimit(pages, config.CONCURRENCY, checkPage)));
    if (blocked) return finish([]);

    const links = new Map(); // url -> foundOn[]
    const assets = new Map();
    const anchors = new Map(); // "url#id" -> { url, id, foundOn }
    const note = (m, key, page) => {
      const l = m.get(key) || [];
      if (l.length < 3 && !l.includes(page)) l.push(page);
      m.set(key, l);
    };
    for (const page of pages) {
      const r = await get(page);
      if (!r.status || !is2xx(r) || !(/html/i.test(r.headers['content-type'] || '') || r.body.trimStart().startsWith('<'))) continue;
      const ex = extractLinks(r.body, r.finalUrl, { aliases: rehostFrom });
      ex.internal.forEach((u) => note(links, u, page));
      ex.assets.forEach((u) => note(assets, u, page));
      for (const a of ex.anchors) {
        const key = `${a.url}#${a.id}`;
        const e = anchors.get(key) || { url: a.url, id: a.id, foundOn: [] };
        if (e.foundOn.length < 3 && !e.foundOn.includes(page)) e.foundOn.push(page);
        anchors.set(key, e);
      }
    }
    const withFound = (p, found) => (p && found.length ? { ...p, foundOn: found.slice(0, 3) } : p);
    const linkUrls = [...links.keys()].filter((u) => !pageSet.has(u));
    problems.push(...(await mapLimit(linkUrls, config.CONCURRENCY, async (u) => withFound(await checkLink(u), links.get(u)))));
    problems.push(...(await mapLimit([...assets.keys()], config.CONCURRENCY, async (u) => withFound(await checkAsset(u), assets.get(u)))));
    problems.push(...(await mapLimit([...anchors.values()], config.CONCURRENCY, async (a) => withFound(await checkAnchor(a.url, a.id), a.foundOn))));
  }

  const independent = [
    ...config.REQUIRED_FILES.map((p) => ['required_file', () => checkRequired(p)]),
    ...config.SENSITIVE_PATHS.map((p) => ['sensitive_path', () => checkSensitive(p)]),
    ['security_header', () => checkHeader()],
    ['contact_api', () => checkContact()],
    ['contact_api', () => checkToken()],
    ...(tlsHost ? [['tls', () => checkTls(tlsHost)]] : []),
    ...subdomains.map((u) => ['subdomain', () => checkSubdomain(u)]),
  ].filter(([check]) => on(check)).map(([, fn]) => fn);
  problems.push(...(await mapLimit(independent, config.CONCURRENCY, (t) => t())));
  return finish(problems);
}
