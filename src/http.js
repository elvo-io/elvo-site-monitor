import { config } from './config.js';

function isBlocked(status, headers) {
  if (status === 429) return true;
  return (status === 403 || status === 503) && headers['cf-mitigated'] !== undefined;
}

export async function fetchUrl(url, { method = 'GET', headers = {}, body, auth, maxRedirects = 5, timeoutMs = 20000 } = {}) {
  const reqHeaders = { 'user-agent': config.UA, ...headers };
  if (auth) reqHeaders.authorization = 'Basic ' + Buffer.from(auth).toString('base64');

  const result = { url, finalUrl: url, status: 0, headers: {}, body: '', redirects: 0, blocked: false };
  let current = url;
  let curMethod = method;
  let curBody = body;
  const seen = new Set();

  try {
    for (;;) {
      if (seen.has(current)) {
        result.error = 'redirect_loop';
        result.status = 0;
        return result;
      }
      seen.add(current);
      const res = await fetch(current, { method: curMethod, headers: reqHeaders, body: curBody, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      const h = Object.fromEntries(res.headers.entries());
      const loc = h.location;
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.arrayBuffer().catch(() => {});
        if (result.redirects >= maxRedirects) {
          result.error = 'too_many_redirects';
          result.status = 0;
          result.finalUrl = current;
          return result;
        }
        result.redirects++;
        const next = new URL(loc, current);
        if (next.origin !== new URL(current).origin) delete reqHeaders.authorization;
        current = next.href;
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && curMethod === 'POST')) {
          curMethod = 'GET';
          curBody = undefined;
        }
        continue;
      }
      result.finalUrl = current;
      result.status = res.status;
      result.headers = h;
      result.body = await res.text();
      result.blocked = isBlocked(res.status, h);
      return result;
    }
  } catch (e) {
    result.status = 0;
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      result.error = 'timeout';
      return result;
    }
    result.error = (e && (e.cause?.code || e.message)) || String(e);
    return result;
  }
}

export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
