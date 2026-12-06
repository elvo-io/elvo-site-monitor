import { fetchUrl } from './http.js';
import { makeRehost } from './links.js';

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
const locsRaw = (xml) => [...xml.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)].map((m) => decode(m[1]));

async function getXml(url, fetchFn) {
  const res = await fetchFn(url);
  if (res.blocked) throw Object.assign(new Error('sitemap_blocked'), { blocked: true });
  if (res.status !== 200) throw new Error(`sitemap_unreachable:${res.status}`);
  return res.body;
}

// rehostFrom: one origin or a list (e.g. production and staging) whose URLs are rewritten to `base`, so a
// check of staging or of a local copy never wanders off to another host listed in the build's sitemap.
export async function getSitemapUrls(base, { fetch: fetchFn = fetchUrl, rehostFrom } = {}) {
  base = base.replace(/\/+$/, '');
  const rehost = makeRehost(base, rehostFrom);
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
