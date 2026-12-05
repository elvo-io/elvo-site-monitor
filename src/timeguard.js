const TZ = 'Europe/Bucharest';
const WINDOW_MIN = 55;

// day: 0 = Sunday ... 6 = Saturday; omitted = any day
const JOBS = {
  tier1: { times: ['07:00', '17:00'] },
  tier2: { times: ['07:15'] },
  tier3: { times: ['07:30'], day: 1 },
  summary: { times: ['09:00'], day: 0 },
};

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function localParts(now) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t).value;
  return { day: WEEKDAYS[get('weekday')], minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

export function isDue(job, now = new Date()) {
  const spec = JOBS[job];
  if (!spec) throw new Error(`unknown job: ${job}`);
  const { day, minutes } = localParts(now);
  if (spec.day !== undefined && spec.day !== day) return false;
  return spec.times.some((t) => {
    const [h, m] = t.split(':').map(Number);
    const target = h * 60 + m;
    return minutes >= target && minutes < target + WINDOW_MIN;
  });
}
