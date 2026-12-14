// F27: availability blocks and presets (src/lib/availgrid.ts) and the open-jobs clash window.
// Run: deno test tests/crewflow/
import { blockState, eveningsWeekends, nextState, paint, runs, sameAsLastWeek, type DayAvail } from '../../src/lib/availgrid.ts';

function assertEquals(a: unknown, b: unknown): void {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
}
const plus = (d: string, n: number) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400e3).toISOString().slice(0, 10);

Deno.test('a block is free / busy / not set only when every hour is, else mixed', () => {
  assertEquals(blockState({}, [8, 9]), '');
  assertEquals(blockState({ 8: 'free', 9: 'free' }, [8, 9]), 'free');
  assertEquals(blockState({ 8: 'free' }, [8, 9]), 'mixed');
  assertEquals(blockState({ 8: 'busy', 9: 'busy' }, [8, 9]), 'busy');
});

Deno.test('tap order: not set, free, busy, not set; mixed goes to free', () => {
  assertEquals(['', 'free', 'busy', 'mixed'].map(nextState), ['free', 'busy', '', 'free']);
});

Deno.test('paint sets and clears hours without touching the rest', () => {
  assertEquals(paint({ 8: 'busy', 12: 'free' }, [8, 9], 'free'), { 8: 'free', 12: 'free', 9: 'free' });
  assertEquals(paint({ 8: 'busy', 12: 'free' }, [8], ''), { 12: 'free' });
});

Deno.test('weekdays after 5 PM, weekends all day', () => {
  // 2026-12-14 is a Monday, 2026-12-19 a Saturday.
  assertEquals(Object.keys(eveningsWeekends('2026-12-14')).map(Number), [17, 18, 19, 20, 21, 22]);
  assertEquals(Object.keys(eveningsWeekends('2026-12-19')).length, 15);
});

Deno.test('same as last week copies day - 7, two weeks deep, and skips empty days', () => {
  const days = Array.from({ length: 14 }, (_, i) => plus('2026-12-14', i));
  const saved: Record<string, DayAvail> = { '2026-12-07': { slots: { 18: 'free' }, mode: 'shoot' }, '2026-12-09': { slots: {}, mode: 'shoot' } };
  const out = sameAsLastWeek(days, (d) => saved[d], (d) => plus(d, -7));
  assertEquals(Object.keys(out), ['2026-12-14', '2026-12-21']);
  assertEquals(out['2026-12-21'].slots, { 18: 'free' });
});

Deno.test('free hours read as runs', () => {
  assertEquals(runs([17, 18, 19]), '5p–8p');
  assertEquals(runs([9, 10, 14]), '9a–11a, 2p–3p');
  assertEquals(runs(Array.from({ length: 15 }, (_, i) => i + 8)), 'All day');
});
