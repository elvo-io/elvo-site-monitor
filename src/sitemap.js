import { fetchUrl } from './http.js';

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
const locsRaw = (xml) => [...xml.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)].map((m) => decode(m[1]));

async function getXml(url, fetchFn) {
  const res = await fetchFn(url);
  if (res.blocked) throw Object.assign(new Error('sitemap_blocked'), { blocked: true });
  if (res.status !== 200) throw new Error(`sitemap_unreachable:${res.status}`);
  return res.body;
}

// rehostFrom: an origin (e.g. production) whose URLs are rewritten to `base`, so a staging check never
// wanders off to production if the staging build ever lists production URLs.
export async function getSitemapUrls(base, { fetch: fetchFn = fetchUrl, rehostFrom } = {}) {
  base = base.replace(/\/+$/, '');
  const from = rehostFrom ? new URL(rehostFrom).origin : null;
  const rehost = (u) => {
    if (!from) return u;
    try {
      const x = new URL(u);
      return x.origin === from ? base + x.pathname + x.search : u;
    } catch {
      return u;
    }
  };
  const locs = (xml) => locsRaw(xml).map(rehost);
  const indexXml = await getXml(`${base}/sitemap-index.xml`, fetchFn);
  let urls;
  if (/<sitemapindex[\s>]/.test(indexXml)) {
    urls = [];
    for (const child of locs(indexXml)) urls.push(...locs(await getXml(child, fetchFn)));
  } else {
    urls = locs(indexXml);
  }
  urls = [...new Set(urls)];
  if (urls.length === 0) throw new Error('sitemap_empty');
  return urls;
}
