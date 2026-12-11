// Shoot times in Central time (the team's clock), for countdowns. No imports, so the unit
// test (tests/home/when_test.ts) runs it as is.
//
// Times are free text like the database's ("2 PM", "1:30pm", "14:00"). Same reading as
// shoot_start_at() (0020): a bare 1 to 6 means afternoon; nothing readable gives null.

const TZ = 'America/Chicago';

/** Minutes Central time is from UTC at that instant (-360 in winter, -300 in summer). */
function offsetMinutes(ms: number): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return Math.round((asUtc - Math.floor(ms / 60000) * 60000) / 60000);
}

/** "1:30 PM" → [13, 30]. null when there's no readable time. */
export function readTime(t: string | null | undefined): [number, number] | null {
  const m = /(\d{1,2})(?::(\d{2}))?\s*(a|p)?/.exec((t ?? '').toLowerCase());
  if (!m) return null;
  let hh = Number(m[1]);
  const mm = m[2] ? Number(m[2]) : 0;
  if (m[3] === 'p' && hh < 12) hh += 12;
  else if (m[3] === 'a' && hh === 12) hh = 0;
  else if (!m[3] && hh >= 1 && hh <= 6) hh += 12;
  return hh > 23 || mm > 59 ? null : [hh, mm];
}

/** The instant (ms) of a Central wall-clock time on a day, right across daylight saving. */
export function centralAt(day: string, time: string | null | undefined): number | null {
  const t = readTime(time);
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!t || !d) return null;
  const wall = Date.UTC(+d[1], +d[2] - 1, +d[3], t[0], t[1]);
  // Guess with the offset at the wall time, then correct once with the offset at the guess.
  let ms = wall - offsetMinutes(wall) * 60000;
  ms = wall - offsetMinutes(ms) * 60000;
  return ms;
}

/** "in 45m", "in 3h 20m" (under 6 hours), "in 18h" (under 2 days), "in 3d", or "Now". */
export function countdown(target: number | null, now: number): string {
  if (target === null) return '';
  const m = Math.floor((target - now) / 60000);
  if (m <= 0) return 'Now';
  if (m < 60) return `in ${m}m`;
  if (m < 6 * 60) return `in ${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`;
  if (m < 48 * 60) return `in ${Math.floor(m / 60)}h`;
  return `in ${Math.floor(m / 1440)}d`;
}
