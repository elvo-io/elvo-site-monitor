const SECURITY = new Set(['sensitive_path', 'security_header', 'tls']);
const safe = (v) => {
  const s = String(v ?? '');
  if (SECURITY.has(s)) return 'securitate';
  return /^[a-z0-9_]{1,30}$/.test(s) ? s : 'altele';
};

// Public log line: only job, counts and check names. Never URLs or details.
export function publicLine(job, problems) {
  const j = safe(job);
  if (!problems.length) return `${j}: 0 probleme`;
  const counts = new Map();
  for (const p of problems) {
    const c = safe(p.check);
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  const parts = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([c, n]) => `${c} x${n}`);
  return `${j}: ${problems.length} probleme (${parts.join(', ')}); detalii trimise pe email`;
}
