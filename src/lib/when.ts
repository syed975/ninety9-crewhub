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

// ---------------------------------------------------------------- one formatter for every screen (F14)
// Every date and time the app shows goes through these, always in Central time:
//   at(iso)          "Fri, Dec 11 · 1:30 PM"     an instant (created_at, checked_in_at ...)
//   clock(iso)       "1:30 PM"
//   day(ymd)         "Today", "Tomorrow", "Yesterday", else "Fri, Dec 11"   a calendar day
//   dayShort(ymd)    "Dec 11"
//   ago(iso)         "Just now", "5m ago", "3h ago", "Yesterday", else "Fri, Dec 11"
//   countdown(ms)    "in 18h" (above)
// Days (YYYY-MM-DD) are calendar dates already in Central time, so they are read as UTC noon
// and printed in UTC: the same date on any phone, whatever its own time zone.

const fmt = (ms: number, o: Intl.DateTimeFormatOptions, tz = TZ) => new Intl.DateTimeFormat('en-US', { timeZone: tz, ...o }).format(new Date(ms));
const toMs = (v: string | number | Date) => (typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : v.getTime());
const noon = (ymd: string) => Date.parse(ymd.slice(0, 10) + 'T12:00:00Z');

/** Today's date in Central time, YYYY-MM-DD. */
export function todayCentral(now = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}

/** YYYY-MM-DD plus n days. */
export function plusDays(ymd: string, n: number): string {
  return new Date(noon(ymd) + n * 86400e3).toISOString().slice(0, 10);
}

/** "1:30 PM" in Central time. */
export function clock(v: string | number | Date): string {
  return fmt(toMs(v), { hour: 'numeric', minute: '2-digit' });
}

/** "Fri, Dec 11" for a YYYY-MM-DD day. */
export function dayLong(ymd: string): string {
  return fmt(noon(ymd), { weekday: 'short', month: 'short', day: 'numeric' }, 'UTC');
}

/** "Dec 11" for a YYYY-MM-DD day, or for an instant (its Central date). */
export function dayShort(v: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? fmt(noon(v), { month: 'short', day: 'numeric' }, 'UTC') : fmt(toMs(v), { month: 'short', day: 'numeric' });
}

/** "Fri" for a YYYY-MM-DD day. */
export function weekday(ymd: string): string {
  return fmt(noon(ymd), { weekday: 'short' }, 'UTC');
}

/** "Today", "Tomorrow", "Yesterday", else "Fri, Dec 11". */
export function day(ymd: string, today = todayCentral()): string {
  if (ymd === today) return 'Today';
  if (ymd === plusDays(today, 1)) return 'Tomorrow';
  if (ymd === plusDays(today, -1)) return 'Yesterday';
  return dayLong(ymd);
}

/** "Fri, Dec 11 · 1:30 PM" for an instant; "Today · 1:30 PM" when relative = true. */
export function at(v: string | number | Date, relative = false, now = Date.now()): string {
  const ms = toMs(v);
  const ymd = todayCentral(ms);
  return `${relative ? day(ymd, todayCentral(now)) : dayLong(ymd)} · ${clock(ms)}`;
}

/** "Just now", "5m ago", "3h ago" (same day), "Yesterday", else "Fri, Dec 11". */
export function ago(v: string | number | Date, now = Date.now()): string {
  const ms = toMs(v);
  const m = Math.floor((now - ms) / 60000);
  const ymd = todayCentral(ms);
  if (m < 1) return 'Just now';
  if (m < 60) return `${m}m ago`;
  if (ymd === todayCentral(now)) return `${Math.floor(m / 60)}h ago`;
  return ymd === plusDays(todayCentral(now), -1) ? 'Yesterday' : dayLong(ymd);
}

/** "December 2026" for a YYYY-MM-DD day. */
export function monthYear(ymd: string): string {
  return fmt(noon(ymd), { month: 'long', year: 'numeric' }, 'UTC');
}

/** The hour (0-23) in Central time now, for "Morning" / "Afternoon" / "Evening". */
export function centralHour(now = Date.now()): number {
  return Number(fmt(now, { hour: 'numeric', hourCycle: 'h23' }));
}
