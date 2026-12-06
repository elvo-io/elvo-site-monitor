import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { config } from './config.js';
import { fetchUrl, mapLimit } from './http.js';
import { getSitemapUrls } from './sitemap.js';
import { makeRehost } from './links.js';
import { makeProblem } from './problem.js';

const PROBE_PATH = '/monitor-404-probe';
const EN_PAGES = ['/about', '/partners', '/contact', '/blog'];
const LEGAL_PAGES = ['/privacy-policy', '/terms-and-conditions', '/thank-you'];

// Deterministic page sample: 21 locale homepages, a few EN pages, the first blog post in the sitemap,
// the legal pages and a probe that must return 404 (but still render header and footer).
export function samplePages(sitemapUrls, base) {
  base = (base || (sitemapUrls[0] ? new URL(sitemapUrls[0]).origin : config.PROD)).replace(/\/+$/, '');
  const out = config.LOCALES.map((code) => (code ? `${base}/${code}` : `${base}/`));
  out.push(...EN_PAGES.map((p) => base + p));
  const post = sitemapUrls.find((u) => /^\/blog\/[^/]+\/?$/.test(new URL(u).pathname));
  if (post) out.push(post);
  out.push(...LEGAL_PAGES.map((p) => base + p), base + PROBE_PATH);
  return [...new Set(out)];
}

const isBlockedResponse = (status, headers) => status === 429 || ((status === 403 || status === 503) && headers['cf-mitigated'] !== undefined);
const firstLine = (e) => String((e && e.message) || e).split('\n')[0].slice(0, 200);
const short = (s, n = 300) => (s.length > n ? `${s.slice(0, n)}...` : s);

// auth ('user:pass') reaches the base origin only: the sitemap fetch and the browser (httpCredentials scoped
// to the origin). skip lists checks that are never run or reported (prod-only checks on staging).
// requirePages (every target except production): an unreadable sitemap makes the run incomplete, because
// the copy under test is then not what it should be. stats.pages is set to the number of pages browsed.
export async function runTier2({ base = config.PROD, pages, expect404, shotDir = '.shots', viewports = config.VIEWPORTS, concurrency = config.CONCURRENCY, stats, auth, skip, rehostFrom, requirePages } = {}) {
  base = base.replace(/\/+$/, '');
  const skipped = new Set(skip || []);
  const on = (check) => !skipped.has(check);
  let httpCredentials;
  if (auth) {
    const i = String(auth).indexOf(':');
    httpCredentials = { username: i < 0 ? String(auth) : auth.slice(0, i), password: i < 0 ? '' : auth.slice(i + 1), origin: new URL(base).origin };
  }
  const baseHost = new URL(base).hostname; // hostname, not host: ports never matter for "is this our site"
  const rehost = makeRehost(base, rehostFrom);
  const ownHost = (h) => h === baseHost || h === 'elvo.io' || h.endsWith('.elvo.io');
  const homeUrl = `${base}/`;

  if (!pages) {
    let urls = [];
    try {
      urls = await getSitemapUrls(base, { fetch: (u) => fetchUrl(u, auth && new URL(u).origin === new URL(base).origin ? { auth } : {}), rehostFrom });
    } catch (e) {
      // An unreachable sitemap is reported by tier 1; here we only browse the fixed pages.
      if (e.blocked) return [makeProblem({ check: 'monitor_blocked', url: base, expected: 'normal responses', actual: 'requests were challenged or rate limited', job: 'tier2' })];
      if (requirePages) {
        if (stats) stats.pages = 0;
        return [makeProblem({ check: 'monitor_blocked', url: base, expected: 'a complete check of the expected build', actual: `incomplete: sitemap unreadable (${e.message})`, job: 'tier2' })];
      }
    }
    pages = samplePages(urls, base);
  }
  if (stats) stats.pages = pages.length;
  const probes = new Set(expect404 || pages.filter((u) => new URL(u).pathname === PROBE_PATH));
  if (stats) stats.loads = 0;

  let blocked = false;
  const problems = [];
  const P = (check, url, vp, expected, actual, screenshot) => {
    const p = makeProblem({ check, url, viewport: vp, expected, actual, job: 'tier2', screenshot });
    if (screenshot && shotDir) {
      try {
        mkdirSync(shotDir, { recursive: true });
        writeFileSync(join(shotDir, `${p.id}.png`), screenshot);
      } catch { /* screenshots on disk are best effort */ }
    }
    return p;
  };

  const browser = await chromium.launch();
  try {
    // Fresh context with analytics and every other foreign host blocked.
    const open = async (vp, { locale = 'en-US' } = {}) => {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, userAgent: config.UA, locale, ...(httpCredentials ? { httpCredentials } : {}) });
      await ctx.route('**/*', async (route) => {
        const url = route.request().url();
        // A request for one of the rehostFrom origins (an absolute elvo.io or staging link in the build) is
        // answered by the copy under test, so the browser never tests another host by mistake.
        const moved = rehost(url);
        if (moved !== url) {
          try {
            return await route.fulfill({ response: await route.fetch({ url: moved }) });
          } catch {
            return route.abort().catch(() => {});
          }
        }
        let host = '';
        try { const u = new URL(url); host = /^https?:$/.test(u.protocol) ? u.hostname : baseHost; } catch { host = baseHost; }
        return ownHost(host) ? route.continue() : route.abort();
      });
      const pg = await ctx.newPage();
      pg.setDefaultTimeout(15000);
      return { ctx, pg };
    };
    const go = async (pg, url) => {
      if (stats) stats.loads++;
      const res = await pg.goto(url, { waitUntil: 'load', timeout: 45000 });
      if (res && isBlockedResponse(res.status(), res.headers())) blocked = true;
      return res;
    };
    const shot = (pg) => pg.screenshot({ timeout: 5000 }).catch(() => undefined);
    const push = async (pg, check, url, vp, expected, actual) => problems.push(P(check, url, vp, expected, actual, await shot(pg)));

    // ---- render checks, run on every sampled page in every viewport ----
    const checkPage = async (url, vp) => {
      if (blocked) return;
      const { ctx, pg } = await open(vp);
      const msgs = [];
      const expectedStatus = probes.has(url) ? 404 : 200;
      const own = (u) => { try { return ownHost(new URL(u).hostname); } catch { return false; } };
      pg.on('pageerror', (e) => msgs.push(`pageerror: ${firstLine(e)}`));
      pg.on('console', (m) => {
        if (m.type() !== 'error') return;
        const loc = m.location().url || '';
        if (/^Failed to load resource/.test(m.text())) {
          if (!own(loc)) return; // aborted third party
          if (expectedStatus === 404 && loc === url) return; // the 404 probe itself
        }
        msgs.push(`console: ${firstLine(m.text())}`);
      });
      pg.on('requestfailed', (r) => {
        const f = r.failure()?.errorText || '';
        if (own(r.url()) && !/ERR_ABORTED/.test(f)) msgs.push(`requestfailed: ${new URL(r.url()).pathname} ${f}`);
      });
      try {
        let res;
        try {
          res = await go(pg, url);
        } catch (e) {
          if (!blocked) problems.push(P('page', url, vp.name, String(expectedStatus), `navigation failed: ${firstLine(e)}`));
          return;
        }
        if (blocked) return;
        const status = res ? res.status() : 0;
        if (status !== expectedStatus) {
          await push(pg, 'page', url, vp.name, String(expectedStatus), String(status));
          if (status !== 404) return;
        }
        await pg.evaluate(() => document.fonts.ready).catch(() => {});

        const m = await pg.evaluate(() => {
          let rules = 0;
          for (const s of document.styleSheets) { try { rules += s.cssRules.length; } catch { /* cross-origin sheet */ } }
          const h = document.querySelector('header');
          const f = document.querySelector('footer');
          const faces = [...document.fonts].filter((x) => /inter/i.test(x.family));
          return {
            rules,
            fontOk: document.fonts.check('16px Inter') && !faces.some((x) => x.status === 'error'),
            sw: document.documentElement.scrollWidth,
            iw: window.innerWidth,
            header: h ? h.getBoundingClientRect().height : -1,
            footer: f ? f.getBoundingClientRect().height : -1,
          };
        });
        if (m.rules <= 50) await push(pg, 'render_css', url, vp.name, 'more than 50 CSS rules', `${m.rules} rules`);
        if (!m.fontOk) await push(pg, 'render_font', url, vp.name, 'font Inter loaded', 'font Inter not loaded');
        if (m.sw > m.iw + 1) await push(pg, 'overflow', url, vp.name, `page width at most ${m.iw}px`, `page width ${m.sw}px`);
        const missing = [m.header <= 0 && 'header', m.footer <= 0 && 'footer'].filter(Boolean);
        if (missing.length) await push(pg, 'chrome', url, vp.name, 'header and footer visible', `${missing.join(' and ')} has no height or is missing`);

        // Scroll through the page so lazy images start loading, then look for images that failed.
        await pg.evaluate(async () => {
          const step = Math.max(200, window.innerHeight);
          for (let y = 0, i = 0; i < 60; i++) {
            y += step;
            window.scrollTo(0, y);
            await new Promise((r) => setTimeout(r, 60));
            if (y >= document.documentElement.scrollHeight) break;
          }
        });
        await pg.waitForFunction(() => [...document.images].every((i) => i.complete), null, { timeout: 5000 }).catch(() => {});
        const bad = await pg.evaluate((host) => {
          const ok = (src) => { try { const h = new URL(src).hostname; return h === host || h === 'elvo.io' || h.endsWith('.elvo.io'); } catch { return false; } };
          return [...document.images].filter((i) => i.complete && i.naturalWidth === 0 && i.currentSrc && ok(i.currentSrc)).map((i) => i.currentSrc);
        }, baseHost);
        if (bad.length) await push(pg, 'image', url, vp.name, 'all images load', short(`${bad.length} broken: ${bad.slice(0, 3).map((s) => new URL(s).pathname).join(', ')}`));

        if (msgs.length) await push(pg, 'console', url, vp.name, 'no console errors or failed requests', short(`${msgs.length}: ${msgs.slice(0, 3).join(' | ')}`));
      } finally {
        await ctx.close().catch(() => {});
      }
    };

    // ---- feature checks, EN homepage only ----
    // Navigation for the feature pages: a page that cannot be opened is reported as such, never as a crash.
    const goFeature = async (pg, url, vpName) => {
      try {
        await go(pg, url);
      } catch (e) {
        if (!blocked) problems.push(P('page', url, vpName, '200', `navigation failed: ${firstLine(e)}`));
        return false;
      }
      return !blocked;
    };
    const feature = (check, vpName, expected) => async (pg, fn) => {
      try { await fn(); } catch (e) { if (!blocked) await push(pg, check, homeUrl, vpName, expected, firstLine(e)); }
    };
    const pathIs = (p) => (u) => new URL(u).pathname === p;

    const homeFeatures = async (vp) => {
      if (blocked) return;
      const { ctx, pg } = await open(vp);
      try {
        if (!(await goFeature(pg, homeUrl, vp.name))) return;
        await feature('cta', vp.name, 'at least one link to my.elvo.io')(pg, async () => {
          const n = await pg.locator('a[href^="https://my.elvo.io/"]').count();
          if (n < 1) throw new Error('no link to my.elvo.io found');
        });
        await feature('faq', vp.name, 'first question opens (aria-expanded=true)')(pg, async () => {
          await pg.locator('.faq-question').first().click();
          await pg.waitForFunction(() => document.querySelector('.faq-question')?.getAttribute('aria-expanded') === 'true', null, { timeout: 5000 });
        });
        await feature('chat_widget', vp.name, 'chat panel opens after clicking the chat button')(pg, async () => {
          await pg.locator('.chat-fab').click();
          await pg.locator('#chat-panel').waitFor({ state: 'visible', timeout: 5000 });
        });
      } finally {
        await ctx.close().catch(() => {});
      }
    };

    // Opens the language list (same toggle on desktop and mobile) and follows a link out of it.
    const viaSwitcher = async (vp, check, expected, href, after) => {
      if (blocked) return;
      const { ctx, pg } = await open(vp);
      try {
        if (!(await goFeature(pg, homeUrl, vp.name))) return;
        await feature(check, vp.name, expected)(pg, async () => {
          await pg.locator('#lang-toggle').click();
          await pg.locator('#lang-dropdown').waitFor({ state: 'visible', timeout: 5000 });
          await Promise.all([
            pg.waitForURL(pathIs(href), { timeout: 30000 }),
            pg.locator(`#lang-dropdown a[href$="${href}"]`).first().click(),
          ]);
          await after(pg);
        });
      } finally {
        await ctx.close().catch(() => {});
      }
    };
    const langSwitcher = (vp) => {
      const target = vp.name === 'mobile' ? 'ro' : 'de';
      return viaSwitcher(vp, 'lang_switcher', `choosing /${target} opens /${target} with lang=${target}`, `/${target}`, async (pg) => {
        const lang = await pg.evaluate(() => document.documentElement.lang);
        if (!lang.toLowerCase().startsWith(target)) throw new Error(`html lang is "${lang}"`);
      });
    };
    const countrySwitcher = (vp) => viaSwitcher(vp, 'country_switcher', 'United Kingdom opens /uk with the GBP price 3.45', '/uk', async (pg) => {
      await pg.waitForFunction(() => document.body.textContent.includes('3.45'), null, { timeout: 5000 }).catch(() => { throw new Error('GBP price 3.45 not on /uk'); });
    });

    const langRedirect = async (vp) => {
      if (blocked) return;
      const { ctx, pg } = await open(vp, { locale: 'ro-RO' });
      try {
        if (!(await goFeature(pg, homeUrl, ''))) return;
        await feature('lang_redirect', '', 'a ro-RO browser ends up on /ro')(pg, async () => {
          await pg.waitForURL(pathIs('/ro'), { timeout: 20000 }).catch(() => { throw new Error(`stayed on ${new URL(pg.url()).pathname}`); });
        });
      } finally {
        await ctx.close().catch(() => {});
      }
    };

    const contactForm = async (vp) => {
      if (blocked) return;
      const { ctx, pg } = await open(vp);
      const url = `${base}/contact`;
      try {
        if (!(await goFeature(pg, url, ''))) return;
        try {
          await pg.waitForFunction(() => document.querySelector('#contact-form_token')?.value, null, { timeout: 10000 });
        } catch {
          if (!blocked) await push(pg, 'contact_form', url, '', 'form token filled within 10 s', 'token field empty or missing');
        }
      } finally {
        await ctx.close().catch(() => {});
      }
    };

    const desktop = viewports.find((v) => v.name === 'desktop') || viewports[viewports.length - 1];
    const tasks = pages.flatMap((u) => viewports.map((vp) => () => checkPage(u, vp)));
    if (pages.includes(homeUrl)) {
      tasks.push(...viewports.map((vp) => () => homeFeatures(vp)), ...viewports.map((vp) => () => langSwitcher(vp)));
      tasks.push(() => countrySwitcher(desktop), () => contactForm(desktop));
      if (on('lang_redirect')) tasks.push(() => langRedirect(desktop));
    }
    const failed = [];
    await mapLimit(tasks, concurrency, async (t) => {
      try { await t(); } catch (e) { failed.push(e); }
    });
    if (blocked) return [makeProblem({ check: 'monitor_blocked', url: base, expected: 'normal responses', actual: 'requests were challenged or rate limited', job: 'tier2' })];
    // A crashed task means the run is not trustworthy: surface it as a monitor failure, never as a pass.
    if (failed.length) throw failed[0];
    const seen = new Set();
    return problems.filter((p) => on(p.check) && !seen.has(p.id) && seen.add(p.id));
  } finally {
    await browser.close().catch(() => {});
  }
}
