// Home countdown (src/lib/when.ts): Central time, fixed clocks, across both DST changes.
// Run: deno test tests/home/
import { centralAt, countdown, readTime } from '../../src/lib/when.ts';

const at = (iso: string) => new Date(iso).getTime();
// No outside imports (same as tests/quote): a tiny deep-equal check.
function assertEquals(a: unknown, b: unknown): void {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
}

Deno.test('reads times like shoot_start_at()', () => {
  assertEquals(readTime('1:30 PM'), [13, 30]);
  assertEquals(readTime('2pm'), [14, 0]);
  assertEquals(readTime('12 AM'), [0, 0]);
  assertEquals(readTime('3'), [15, 0]); // bare 1-6 = afternoon
  assertEquals(readTime('9'), [9, 0]);
  assertEquals(readTime('14:00'), [14, 0]);
  assertEquals(readTime('TBD'), null);
});

Deno.test('Thu 7:24 PM to a Fri 1:30 PM call is 18h (winter, CST)', () => {
  const now = at('2026-12-11T01:24:00Z'); // Thu Dec 10, 7:24 PM CST
  assertEquals(centralAt('2026-12-11', '1:30 PM'), at('2026-12-11T19:30:00Z'));
  assertEquals(countdown(centralAt('2026-12-11', '1:30 PM'), now), 'in 18h');
});

Deno.test('summer time (CDT) is UTC-5', () => {
  assertEquals(centralAt('2026-07-04', '6 PM'), at('2026-07-04T23:00:00Z'));
});

Deno.test('across spring forward (Mar 8 2026): the lost hour is not counted', () => {
  const now = at('2026-03-08T02:00:00Z'); // Sat Mar 7, 8:00 PM CST
  const call = centralAt('2026-03-08', '2 PM'); // Sun 2 PM CDT = 19:00Z
  assertEquals(call, at('2026-03-08T19:00:00Z'));
  assertEquals(countdown(call, now), 'in 17h');
});

Deno.test('across fall back (Nov 1 2026): the extra hour is counted', () => {
  const now = at('2026-11-01T01:00:00Z'); // Sat Oct 31, 8:00 PM CDT
  const call = centralAt('2026-11-01', '2 PM'); // Sun 2 PM CST = 20:00Z
  assertEquals(call, at('2026-11-01T20:00:00Z'));
  assertEquals(countdown(call, now), 'in 19h');
});

Deno.test('countdown steps', () => {
  const now = at('2026-12-10T12:00:00Z');
  assertEquals(countdown(now + 45 * 60000, now), 'in 45m');
  assertEquals(countdown(now + 200 * 60000, now), 'in 3h 20m');
  assertEquals(countdown(now + 180 * 60000, now), 'in 3h');
  assertEquals(countdown(now + 3 * 86400000 + 60000, now), 'in 3d');
  assertEquals(countdown(now - 1000, now), 'Now');
  assertEquals(countdown(null, now), '');
});

// ---------------------------------------------------------------- the shared formatter (F14)
import { ago as agoF, at as atF, clock, day, dayLong, dayShort, plusDays, todayCentral } from '../../src/lib/when.ts';

Deno.test('formats in Central time whatever the clock', () => {
  const t = at('2026-12-11T19:30:00Z'); // Fri Dec 11, 1:30 PM CST
  assertEquals(atF(t), 'Fri, Dec 11 · 1:30 PM');
  assertEquals(clock(t), '1:30 PM');
  // 11:30 PM CST on Dec 11 is already Dec 12 in UTC: still Dec 11 here.
  assertEquals(todayCentral(at('2026-12-12T05:30:00Z')), '2026-12-11');
  assertEquals(dayShort('2026-12-11T19:30:00Z'), 'Dec 11');
});

Deno.test('days: Today, Tomorrow, Yesterday, else the date', () => {
  assertEquals(day('2026-12-10', '2026-12-10'), 'Today');
  assertEquals(day('2026-12-11', '2026-12-10'), 'Tomorrow');
  assertEquals(day('2026-12-09', '2026-12-10'), 'Yesterday');
  assertEquals(day('2026-12-15', '2026-12-10'), 'Tue, Dec 15');
  assertEquals(dayLong('2027-01-01'), 'Fri, Jan 1');
  assertEquals(dayShort('2026-12-11'), 'Dec 11');
  assertEquals(plusDays('2026-12-31', 1), '2027-01-01');
  assertEquals(plusDays('2026-03-08', -1), '2026-03-07');
});

Deno.test('relative: in 18h, 5m ago, Yesterday', () => {
  const now = at('2026-12-11T01:24:00Z'); // Thu Dec 10, 7:24 PM CST
  assertEquals(agoF(now - 5 * 60000, now), '5m ago');
  assertEquals(agoF(now - 3 * 3600e3, now), '3h ago');
  assertEquals(agoF(at('2026-12-09T20:00:00Z'), now), 'Yesterday');
  assertEquals(agoF(at('2026-12-07T20:00:00Z'), now), 'Mon, Dec 7');
  assertEquals(atF(at('2026-12-11T19:30:00Z'), true, now), 'Tomorrow · 1:30 PM');
});
