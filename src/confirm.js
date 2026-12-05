export async function confirm(problems, recheck, delayMs) {
  if (!problems.length) return [];
  await new Promise((resolve) => setTimeout(resolve, delayMs));
  const ids = new Set(problems.map((p) => p.id));
  const again = await recheck(problems);
  return again.filter((p) => ids.has(p.id));
}
