import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { config } from './config.js';
import { isDue } from './timeguard.js';
import { runTier1 } from './tier1.js';
import { runTier2 } from './tier2.js';
import { runTier3 } from './tier3.js';
import { checkChatbot } from './chatbot.js';
import { confirm } from './confirm.js';
import { loadState, saveState, diffState } from './state.js';
import { renderAlert, renderFixReport, renderMonitorFailure, renderSummary, sendMail as realSendMail } from './email.js';
import { publicLine } from './publiclog.js';
import { makeProblem } from './problem.js';

function defaultRunUrl() {
  const { GITHUB_SERVER_URL: s, GITHUB_REPOSITORY: r, GITHUB_RUN_ID: id } = process.env;
  return s && r && id ? `${s}/${r}/actions/runs/${id}` : undefined;
}

// Tier 2 = browser checks + one production chatbot question. On a re-check the whole tier re-runs
// (confirm() filters by id), except that the paid chatbot call is repeated only when it is what failed.
// Target options (base, auth, skip, rehostFrom) go to the browser tier; a skipped chatbot is never called.
export async function runTier2Job({ only, ...target } = {}, { runTier2: browserTier = runTier2, checkChatbot: chat = checkChatbot } = {}) {
  const chatOn = !(target.skip || []).includes('chatbot');
  const redoBrowser = !only || only.some((p) => p.check !== 'chatbot');
  const redoChat = chatOn && (!only || only.some((p) => p.check === 'chatbot' || p.check === 'monitor_blocked'));
  const browser = redoBrowser ? await browserTier(target) : [];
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

// Repair report (phase 2): reads the result file written by the private repair workflow and sends one email.
// A missing or invalid file is itself reported, so a broken repair never ends in silence.
async function runReportFix({ file, dryRun, send, log, now, runUrl }) {
  let message;
  let result;
  try {
    if (!file) throw new Error('report-fix needs --result <file>');
    result = JSON.parse(readFileSync(file, 'utf8'));
    message = renderFixReport(result);
  } catch (err) {
    log('report-fix: rezultatul nu poate fi citit; detalii trimise pe email');
    if (!dryRun) {
      try {
        await send(renderMonitorFailure(err, 'report-fix', (result && result.runUrl) || runUrl, now()));
      } catch {
        // ignore: nothing more we can do
      }
    }
    return 1;
  }
  if (dryRun) {
    log(message.subject);
    return 0;
  }
  try {
    await send(message);
  } catch {
    log('report-fix: emailul nu a putut fi trimis');
    return 1;
  }
  log('report-fix: trimis');
  return 0;
}

// "/about, https://elvo.io/blog/x?y=1" -> ['/', '/about', '/blog/x?y=1']. null when an entry is neither a path
// starting with "/" nor an http(s) URL.
function parsePaths(arg) {
  const out = ['/'];
  for (const raw of arg.split(',').map((x) => x.trim()).filter(Boolean)) {
    let p = null;
    if (/^https?:\/\//i.test(raw)) {
      try { const u = new URL(raw); p = u.pathname + u.search; } catch { p = null; }
    } else if (raw.startsWith('/') && !raw.startsWith('//')) {
      p = raw;
    }
    if (!p) return null;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

// The value after a flag such as --json-out <file>: undefined when the flag is absent, null when it has no value.
function flagValue(flags, name) {
  const i = flags.indexOf(name);
  if (i < 0) return undefined;
  const v = flags[i + 1];
  return v === undefined || v.startsWith('--') ? null : v;
}

// --json-out writes the CONFIRMED problems with full detail for the private repair workflow. Screenshot bytes
// are left out (they are on disk in .shots/<id>.png). `blocked` says the run could not check the site.
// `incomplete` says the run did not check what it should have: a smoke run that hit its request cap or found
// no deploy marker, an unreadable sitemap, or zero pages on a target other than production. Such a run is
// also blocked, so it never reads as clean. `pagesChecked` is the number of pages the first full pass checked.
function writeJson(file, { job, target, base, checkedAt, paths, pagesChecked, problems }) {
  const blocked = problems.filter((p) => p.check === 'monitor_blocked');
  const noPages = target !== 'production' && pagesChecked === 0;
  const payload = {
    job,
    target,
    base,
    checkedAt,
    ...(paths ? { paths } : {}),
    pagesChecked,
    blocked: blocked.length > 0 || noPages,
    incomplete: noPages || blocked.some((p) => String(p.actual || '').startsWith('incomplete:')),
    problems: problems.map(({ screenshot, ...rest }) => rest),
  };
  writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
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
  const env = deps.env || process.env;
  const force = flags.includes('--force');
  const noState = flags.includes('--no-state');
  const dryRun = flags.includes('--dry-run');

  if (job === 'summary') return runSummary({ force, dryRun, deps, now, log, send, runUrl });
  if (job === 'report-fix') return runReportFix({ file: flagValue(flags, '--result'), dryRun, send, log, now, runUrl });

  const runner = Object.hasOwn(runners, job) ? runners[job] : undefined;
  if (!runner) {
    log('job necunoscut');
    return 2;
  }

  const jsonOut = flagValue(flags, '--json-out');
  const targetName = flagValue(flags, '--target');
  const baseUrl = flagValue(flags, '--base-url');
  const pathsArg = flagValue(flags, '--paths');
  const markerArg = flagValue(flags, '--expect-marker');
  if (jsonOut === null || targetName === null || baseUrl === null || pathsArg === null || markerArg === null) {
    log(`${job}: lipseste valoarea unui parametru`);
    return 2;
  }
  if (baseUrl !== undefined && targetName !== undefined) {
    log(`${job}: --base-url si --target nu merg impreuna`);
    return 2;
  }
  if ((baseUrl !== undefined || pathsArg !== undefined) && job !== 'tier1' && (job !== 'tier2' || pathsArg !== undefined)) {
    log(`${job}: --base-url merge doar cu tier1 si tier2, --paths doar cu tier1`);
    return 2;
  }
  // --paths: smoke check of '/' plus these pages (paths or full URLs), with one hard request cap for the
  // whole run, shared by the first pass and the confirmation.
  let paths;
  if (pathsArg !== undefined) {
    paths = parsePaths(pathsArg);
    if (!paths) {
      log(`${job}: --paths are o valoare gresita`);
      return 2;
    }
  }
  // --expect-marker <path>=<text>: in a smoke run, proves the expected build is the one being served.
  let marker;
  if (markerArg !== undefined) {
    const i = markerArg.indexOf('=');
    const path = i < 0 ? '' : markerArg.slice(0, i);
    const text = i < 0 ? '' : markerArg.slice(i + 1);
    if (!paths || !path.startsWith('/') || path.startsWith('//') || !text) {
      log(`${job}: --expect-marker merge doar cu --paths, ca /fisier=text`);
      return 2;
    }
    marker = { path, text };
  }
  // --target staging: the same checks against staging.elvo.io behind Basic Auth, without the prod-only ones.
  // --base-url: the same, against any http(s) base (the local copy of a fixed build); Basic Auth only when the
  // host is staging and STAGING_BASIC_AUTH is set. Links and sitemap entries on elvo.io or staging are rehosted.
  // The credentials only go to the requests; they are never logged or written to the JSON file.
  let target = {};
  let targetLabel = 'production';
  if (baseUrl !== undefined) {
    let u;
    try { u = new URL(baseUrl); } catch { u = null; }
    if (!u || !/^https?:$/.test(u.protocol)) {
      log(`${job}: --base-url are o valoare gresita`);
      return 2;
    }
    const base = (u.origin + u.pathname).replace(/\/+$/, '');
    // Credentials only for the exact staging origin (https, default port): never over plain http.
    const auth = u.origin === new URL(config.STAGING).origin && env.STAGING_BASIC_AUTH ? env.STAGING_BASIC_AUTH : undefined;
    target = { base, ...(auth ? { auth } : {}), skip: config.STAGING_SKIP, rehostFrom: [config.PROD, config.STAGING], requirePages: true };
    targetLabel = 'base-url';
  } else if (targetName !== undefined && targetName !== 'production') {
    if (targetName !== 'staging') {
      log(`${job}: tinta necunoscuta`);
      return 2;
    }
    if (job !== 'tier1' && job !== 'tier2') {
      log(`${job}: --target staging merge doar cu tier1 si tier2`);
      return 2;
    }
    if (!env.STAGING_BASIC_AUTH) {
      log(`${job}: lipseste STAGING_BASIC_AUTH`);
      return 2;
    }
    target = { base: config.STAGING, auth: env.STAGING_BASIC_AUTH, skip: config.STAGING_SKIP, rehostFrom: config.PROD, requirePages: true };
    targetLabel = 'staging';
  }
  if (paths) target = { ...target, paths, budget: { left: config.SMOKE_MAX_REQUESTS, cap: config.SMOKE_MAX_REQUESTS }, ...(marker ? { marker } : {}) };
  // Filled by the runner on full passes (first pass, and the full re-run after a block); not on targeted rechecks.
  const stats = {};
  const skipped = new Set(target.skip || []);
  const keep = (ps) => ps.filter((p) => !skipped.has(p.check));
  // A stale file from an earlier run must never pass for this run's result.
  if (jsonOut) rmSync(jsonOut, { force: true });

  try {
    if (!force && !isDue(job, now())) {
      log(`${job}: nu e ora programata`);
      return 0;
    }

    const checkedAt = now().toISOString();
    let found = keep(await runner({ ...target, stats }));
    // Links we could not verify (WAF, rate limit) are never alerted: they only go to the Sunday summary.
    let unverified = null;
    if (job === 'tier3' && !found.some((p) => p.check === 'monitor_blocked')) {
      unverified = found.filter((p) => p.check === 'external_unverified');
      found = found.filter((p) => p.check !== 'external_unverified');
    }
    // confirm() may ask for a full re-run (problems === null) after a blocked first pass; apply the same
    // external_unverified rule to it so unverifiable links still never alert.
    const recheck = async (problems) => {
      const out = keep(await runner(problems ? { ...target, only: problems } : { ...target, only: problems, stats }));
      if (job === 'tier3' && !problems && !out.some((p) => p.check === 'monitor_blocked')) {
        unverified = out.filter((p) => p.check === 'external_unverified');
        return out.filter((p) => p.check !== 'external_unverified');
      }
      return out;
    };
    const confirmed = await confirm(found, recheck, retryDelayMs);
    // Zero pages checked on staging or a local copy is never a pass, whatever the runner returned.
    if (targetLabel !== 'production' && stats.pages === 0 && !confirmed.some((p) => p.check === 'monitor_blocked')) {
      confirmed.push(makeProblem({ check: 'monitor_blocked', url: target.base, expected: 'at least one page checked', actual: 'incomplete: no pages checked', job }));
    }
    if (jsonOut) writeJson(jsonOut, { job, target: targetLabel, base: target.base || config.PROD, checkedAt, paths, pagesChecked: stats.pages ?? null, problems: confirmed });

    if (dryRun) {
      // With --json-out the detail is in the file only; stdout keeps the public line.
      if (!jsonOut) for (const p of confirmed) log(`${p.check} ${p.url}`);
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
