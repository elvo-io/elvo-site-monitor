import { parse } from 'node-html-parser';

const SKIP_SCHEME = /^\s*(mailto:|tel:|javascript:|data:|sms:)/i;

export function extractLinks(html, pageUrl) {
  const root = parse(html);
  const baseHref = root.querySelector('base[href]')?.getAttribute('href');
  let base = pageUrl;
  if (baseHref) {
    try { base = new URL(baseHref, pageUrl).href; } catch { /* keep pageUrl */ }
  }
  const origin = new URL(pageUrl).origin;

  const internal = new Set();
  const assets = new Set();
  const external = new Set();
  const anchorKeys = new Set();
  const anchors = [];

  const abs = (v) => {
    if (!v || SKIP_SCHEME.test(v)) return null;
    const t = v.trim();
    try { return new URL(t, t.startsWith('#') ? pageUrl : base); } catch { return null; }
  };
  const addAsset = (v) => {
    const u = abs(v);
    if (u && u.origin === origin && /^https?:$/.test(u.protocol)) { u.hash = ''; assets.add(u.href); }
  };

  for (const a of root.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (!href || SKIP_SCHEME.test(href) || href.includes('/cdn-cgi/l/email-protection')) continue;
    const u = abs(href);
    if (!u || !/^https?:$/.test(u.protocol)) continue;
    if (u.origin === origin) {
      let id = u.hash.slice(1);
      try { id = decodeURIComponent(id); } catch { /* keep raw */ }
      u.hash = '';
      internal.add(u.href);
      if (id && id !== 'top') {
        const key = u.href + '\n' + id;
        if (!anchorKeys.has(key)) { anchorKeys.add(key); anchors.push({ url: u.href, id }); }
      }
    } else {
      u.hash = '';
      external.add(u.href);
    }
  }

  for (const l of root.querySelectorAll('link[href]')) {
    const rel = (l.getAttribute('rel') || '').toLowerCase().split(/\s+/);
    if (rel.some((r) => r === 'stylesheet' || r === 'preload' || r === 'icon')) addAsset(l.getAttribute('href'));
  }
  for (const s of root.querySelectorAll('script[src]')) addAsset(s.getAttribute('src'));
  for (const i of root.querySelectorAll('img[src]')) addAsset(i.getAttribute('src'));
  for (const el of root.querySelectorAll('img[srcset], source[srcset]')) {
    for (const cand of el.getAttribute('srcset').split(/,\s+/)) {
      const url = cand.trim().split(/\s+/)[0];
      if (url) addAsset(url);
    }
  }
  for (const m of root.querySelectorAll('meta[property]')) {
    if (m.getAttribute('property') === 'og:image') addAsset(m.getAttribute('content'));
  }
  for (const st of root.querySelectorAll('style')) {
    const css = st.textContent;
    const re = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/g;
    let m;
    while ((m = re.exec(css))) addAsset(m[1] ?? m[2] ?? m[3]);
  }

  return { internal: [...internal], assets: [...assets], anchors, external: [...external] };
}
