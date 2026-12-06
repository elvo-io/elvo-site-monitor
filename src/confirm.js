const isBlocked = (p) => p.check === 'monitor_blocked';

// Confirms first-pass problems with a second look. Two things must never turn into a silent pass:
// a blocked first pass (the run checked nothing) and a blocked recheck (it could not disprove anything).
export async function confirm(problems, recheck, delayMs) {
  if (!problems.length) return [];
  const wait = () => new Promise((resolve) => setTimeout(resolve, delayMs));
  await wait();

  let first = problems;
  if (problems.some(isBlocked)) {
    // Targeted recheck cannot work for a blocked run: do a FULL re-run (recheck(null)).
    const rerun = await recheck(null);
    const stillBlocked = rerun.filter(isBlocked);
    if (stillBlocked.length) return [stillBlocked[stillBlocked.length - 1]];
    if (!rerun.length) return [];
    // Treat the re-run as a fresh first pass and confirm it ONCE (no further recursion, max 2 delays).
    first = rerun;
    await wait();
  }

  const ids = new Set(first.map((p) => p.id));
  const again = await recheck(first);
  const blockedAgain = again.filter(isBlocked);
  if (blockedAgain.length) {
    // The recheck was blocked: it could not disprove the first-pass problems, which were really seen.
    // Keep them as confirmed and add the blocked problem so the email says the recheck was blocked.
    return [...first, blockedAgain[blockedAgain.length - 1]];
  }
  return again.filter((p) => ids.has(p.id));
}
