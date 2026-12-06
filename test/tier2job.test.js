import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTier2Job } from '../src/cli.js';
import { makeProblem } from '../src/problem.js';

const mk = (check) => makeProblem({ check, url: 'https://elvo.io/x', expected: 'e', actual: 'a', job: 'tier2' });
function seam({ browser = [], chat = [] } = {}) {
  const calls = { browser: 0, chat: 0 };
  return {
    calls,
    deps: {
      runTier2: async () => { calls.browser++; return browser; },
      checkChatbot: async () => { calls.chat++; return chat; },
    },
  };
}

test('full run calls both and concatenates', async () => {
  const s = seam({ browser: [mk('overflow')], chat: [mk('chatbot')] });
  const out = await runTier2Job({}, s.deps);
  assert.deepEqual(out.map((p) => p.check), ['overflow', 'chatbot']);
  assert.deepEqual(s.calls, { browser: 1, chat: 1 });
});

test('recheck of browser problems only does not call the chatbot again', async () => {
  const s = seam({ browser: [mk('overflow')] });
  await runTier2Job({ only: [mk('overflow'), mk('faq')] }, s.deps);
  assert.deepEqual(s.calls, { browser: 1, chat: 0 });
});

test('recheck of a chatbot problem calls the chatbot, and skips the browser when only that failed', async () => {
  const s = seam({ chat: [mk('chatbot')] });
  const out = await runTier2Job({ only: [mk('chatbot')] }, s.deps);
  assert.deepEqual(s.calls, { browser: 0, chat: 1 });
  assert.deepEqual(out.map((p) => p.check), ['chatbot']);
});

test('recheck of monitor_blocked re-runs both sides', async () => {
  const s = seam();
  await runTier2Job({ only: [mk('monitor_blocked')] }, s.deps);
  assert.deepEqual(s.calls, { browser: 1, chat: 1 });
});

test('blocked browser tier gives exactly one monitor_blocked and the chatbot is not called', async () => {
  const s = seam({ browser: [mk('monitor_blocked')], chat: [mk('chatbot')] });
  const out = await runTier2Job({}, s.deps);
  assert.deepEqual(out.map((p) => p.check), ['monitor_blocked']);
  assert.equal(s.calls.chat, 0);
});

test('blocked chatbot gives exactly one monitor_blocked and drops other problems', async () => {
  const s = seam({ browser: [mk('overflow')], chat: [mk('monitor_blocked')] });
  const out = await runTier2Job({}, s.deps);
  assert.deepEqual(out.map((p) => p.check), ['monitor_blocked']);
});

test('target options reach the browser tier, and a skipped chatbot is never called', async () => {
  let got;
  const calls = { chat: 0 };
  const deps = {
    runTier2: async (opts) => { got = opts; return [mk('overflow')]; },
    checkChatbot: async () => { calls.chat++; return [mk('chatbot')]; },
  };
  const target = { base: 'https://staging.elvo.io', auth: 'u:p', skip: ['chatbot', 'lang_redirect'] };
  const out = await runTier2Job({ ...target }, deps);
  assert.deepEqual(out.map((p) => p.check), ['overflow']);
  assert.equal(calls.chat, 0);
  assert.equal(got.base, target.base);
  assert.equal(got.auth, 'u:p');
  assert.deepEqual(got.skip, target.skip);
  // A recheck of a chatbot problem on staging also never calls the paid chatbot.
  await runTier2Job({ ...target, only: [mk('chatbot')] }, deps);
  assert.equal(calls.chat, 0);
});
