import { pathToFileURL } from 'node:url';
import { config } from './config.js';
import { isDue } from './timeguard.js';
import { runTier1 } from './tier1.js';
import { runTier2 } from './tier2.js';
import { runTier3 } from './tier3.js';
import { checkChatbot } from './chatbot.js';
import { confirm } from './confirm.js';
import { loadState, saveState, diffState } from './state.js';
import { renderAlert, renderMonitorFailure, renderSummary, sendMail as realSendMail } from './email.js';
import { publicLine } from './publiclog.js';

function defaultRunUrl() {
  const { GITHUB_SERVER_URL: s, GITHUB_REPOSITORY: r, GITHUB_RUN_ID: id } = process.env;
  return s && r && id ? `${s}/${r}/actions/runs/${id}` : undefined;
}

// Tier 2 = browser checks + one production chatbot question. On a re-check the whole tier re-runs
// (confirm() filters by id), except that the paid chatbot call is repeated only when it is what failed.
export async function runTier2Job({ only } = {}, { runTier2: browserTier = runTier2, checkChatbot: chat = checkChatbot } = {}) {
  const redoBrowser = !only || only.some((p) => p.check !== 'chatbot');
  const redoChat = !only || only.some((p) => p.check === 'chatbot' || p.check === 'monitor_blocked');
  const browser = redoBrowser ? await browserTier() : [];
  const all = browser.some((p) => p.check === 'monitor_blocked') ? browser : [...browser, ...(redoChat ? await chat(config.PROD) : [])];
  const blocked = all.find((p) => p.check === 'monitor_blocked');
  return blocked ? [blocked] : all;
}

// Tier 3 = dead external links on blog pages + one staging form submission. The staging
// credentials come from the environment and are only ever passed to the staging requests.
export function runTier3Job({ only } = {}, { runTier3: tier = runTier3, env = process.env } = {}) {
  return tier({ only, stagingAuth: env.STAGING_BASIC_AUTH });
}

// Sunday summary: reads the saved state, sends it, changes nothing.
async function runSummary({ force, dryRun, deps, now, log, send, runUrl }) {
  try {
    if (!force && !isDue('summary', now())) {
      log('summary: nu e ora programata');
      return 0;
    }
    const message = renderSummary(loadState(deps.statePath), now());
    if (dryRun) {
      log(message.subject);
      return 0;
    }
    try {
      await send(message);
    } catch {
      log('summary: emailul nu a putut fi trimis');
      return 1;
    }
    log('summary: trimis');
    return 0;
  } catch (err) {
    log('summary: monitorul a esuat; detalii trimise pe email');
    try {
      await send(renderMonitorFailure(err, 'summary', runUrl, now()));
    } catch {
      // ignore: nothing more we can do
    }
    return 1;
  }
}

// NOTE: --dry-run skips email and state only. For tier3 it still makes the real staging form POST
// (a [TEST monitor] lead), on purpose: that POST is the test.
// Public output rule: outside --dry-run, only publicLine() and fixed strings are logged.
export async function main(argv, deps = {}) {
  const [job, ...flags] = argv;
  const runners = deps.runners || { tier1: runTier1, tier2: runTier2Job, tier3: runTier3Job };
  const send = deps.sendMail || realSendMail;
  const now = deps.now || (() => new Date());
  const log = deps.log || console.log;
  const retryDelayMs = deps.retryDelayMs ?? config.RETRY_DELAY_MS;
  const runUrl = 'runUrl' in deps ? deps.runUrl : defaultRunUrl();
  const force = flags.includes('--force');
  const noState = flags.includes('--no-state');
  const dryRun = flags.includes('--dry-run');

  if (job === 'summary') return runSummary({ force, dryRun, deps, now, log, send, runUrl });

  const runner = Object.hasOwn(runners, job) ? runners[job] : undefined;
  if (!runner) {
    log('job necunoscut');
    return 2;
  }

  try {
    if (!force && !isDue(job, now())) {
      log(`${job}: nu e ora programata`);
      return 0;
    }

    let found = await runner({});
    // Links we could not verify (WAF, rate limit) are never alerted: they only go to the Sunday summary.
    let unverified = null;
    if (job === 'tier3' && !found.some((p) => p.check === 'monitor_blocked')) {
      unverified = found.filter((p) => p.check === 'external_unverified');
      found = found.filter((p) => p.check !== 'external_unverified');
    }
    // confirm() may ask for a full re-run (problems === null) after a blocked first pass; apply the same
    // external_unverified rule to it so unverifiable links still never alert.
    const recheck = async (problems) => {
      const out = await runner({ only: problems });
      if (job === 'tier3' && !problems && !out.some((p) => p.check === 'monitor_blocked')) {
        unverified = out.filter((p) => p.check === 'external_unverified');
        return out.filter((p) => p.check !== 'external_unverified');
      }
      return out;
    };
    const confirmed = await confirm(found, recheck, retryDelayMs);

    if (dryRun) {
      for (const p of confirmed) log(`${p.check} ${p.url}`);
      log(publicLine(job, confirmed));
      return 0;
    }

    let newProblems = confirmed;
    let resolved = [];
    let next = null;
    if (!noState) {
      const d = diffState(loadState(deps.statePath), job, confirmed, now());
      newProblems = d.newProblems;
      resolved = d.resolved;
      next = d.next;
      // Replaced on every full tier 3 run, so a link that starts answering disappears from the summary.
      if (unverified) next.unverified = unverified.map((p) => ({ url: p.url, actual: p.actual, date: now().toISOString() }));
    }

    const message = renderAlert({ newProblems, resolved, job, runUrl, now: now() });
    if (message) {
      try {
        await send(message);
      } catch {
        // State is not saved, so the next run alerts again.
        log(`${job}: emailul nu a putut fi trimis`);
        return 1;
      }
    }
    if (next) saveState(next, deps.statePath);
    log(publicLine(job, confirmed));
    if (unverified) log(`${job}: ${unverified.length} linkuri externe neverificate`);
    return 0;
  } catch (err) {
    log(`${job}: monitorul a esuat; detalii trimise pe email`);
    try {
      await send(renderMonitorFailure(err, job, runUrl, now()));
    } catch {
      // ignore: nothing more we can do
    }
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch(() => {
      console.log('monitorul a esuat');
      process.exitCode = 1;
    });
}
