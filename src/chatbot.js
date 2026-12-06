import { config } from './config.js';
import { fetchUrl } from './http.js';
import { makeProblem } from './problem.js';

const QUESTION = { message: 'How much does ELVO cost per station?', session_id: '', language: 'en' };

// Every call to the production chatbot costs real API credits: one request per run,
// plus one retry, and only when the first attempt ended in an HTTP or network error.
export async function checkChatbot(base = config.PROD, { retryDelayMs = 5000 } = {}) {
  base = base.replace(/\/+$/, '');
  const url = `${base}/api/chat.php`;
  const P = (check, expected, actual, extra = {}) => makeProblem({ check, url: check === 'monitor_blocked' ? base : url, expected, actual, job: 'tier2', ...extra });
  const ask = () => fetchUrl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(QUESTION), timeoutMs: 45000 });

  let r = await ask();
  if (r.blocked) return [P('monitor_blocked', 'normal responses', 'requests were challenged or rate limited')];
  if (r.status !== 200) {
    if (retryDelayMs > 0) await new Promise((res) => setTimeout(res, retryDelayMs));
    r = await ask();
    if (r.blocked) return [P('monitor_blocked', 'normal responses', 'requests were challenged or rate limited')];
  }
  if (r.status !== 200) return [P('chatbot', 'HTTP 200 with ok:true', r.status ? `HTTP ${r.status}` : r.error || 'no response')];

  let data;
  try { data = JSON.parse(r.body); } catch { /* not JSON */ }
  if (!data || data.ok !== true) return [P('chatbot', 'HTTP 200 with ok:true', data ? 'ok is not true' : 'response is not JSON')];
  if (typeof data.message !== 'string' || !/3[.,]99/.test(data.message)) {
    return [P('chatbot', 'answer mentions the 3.99 price', 'answer does not mention 3.99', { severity: 'check' })];
  }
  return [];
}
