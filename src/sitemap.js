import { fetchUrl } from './http.js';

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
const locs = (xml) => [...xml.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)].map((m) => decode(m[1]));

async function getXml(url, fetchFn) {
  const res = await fetchFn(url);
  if (res.blocked) throw Object.assign(new Error('sitemap_blocked'), { blocked: true });
  if (res.status !== 200) throw new Error(`sitemap_unreachable:${res.status}`);
  return res.body;
}

export async function getSitemapUrls(base, { fetch: fetchFn = fetchUrl } = {}) {
  base = base.replace(/\/+$/, '');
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
