import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const DEFAULT_PATH = '.state/state.json';
const KEEP_MS = 8 * 24 * 60 * 60 * 1000;

function emptyState() {
  return { open: {}, history: [], resolved: [], unverified: [] };
}

export function loadState(path = DEFAULT_PATH) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return emptyState();
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyState();
  const s = emptyState();
  if (raw.open && typeof raw.open === 'object' && !Array.isArray(raw.open)) s.open = raw.open;
  for (const k of ['history', 'resolved', 'unverified']) {
    if (Array.isArray(raw[k])) s[k] = raw[k];
  }
  return s;
}

export function saveState(state, path = DEFAULT_PATH) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(state, null, 2));
}

function stripScreenshot(p) {
  const { screenshot, ...rest } = p;
  return rest;
}

export function diffState(state, job, problems, now) {
  const cutoff = now.getTime() - KEEP_MS;
  const fresh = (e) => {
    const t = Date.parse(e.date);
    return Number.isNaN(t) || t >= cutoff;
  };
  const date = now.toISOString();
  const open = { ...state.open };
  const newProblems = [];
  const stillOpen = [];
  const seen = new Set();

  for (const p of problems) {
    seen.add(p.id);
    const prev = state.open[p.id];
    if (prev) {
      stillOpen.push(p);
      open[p.id] = { ...stripScreenshot(p), since: prev.since };
    } else {
      newProblems.push(p);
      open[p.id] = { ...stripScreenshot(p), since: date };
    }
  }

  // A blocked run checked nothing, so it must not resolve anything: the job's open problems stay as they were.
  const blockedRun = problems.some((p) => p.check === 'monitor_blocked');
  const resolved = [];
  for (const [id, entry] of Object.entries(state.open)) {
    if (!blockedRun && entry.job === job && !seen.has(id)) {
      resolved.push(entry);
      delete open[id];
    }
  }

  const broken = problems.filter((p) => p.severity === 'broken').length;
  const next = {
    open,
    history: [...state.history, { date, job, total: problems.length, broken }].filter(fresh),
    resolved: [
      ...state.resolved,
      ...resolved.map((e) => ({ id: e.id, label: e.label, url: e.url, date })),
    ].filter(fresh),
    unverified: (state.unverified || []).filter(fresh),
  };
  return { newProblems, stillOpen, resolved, next };
}
