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
