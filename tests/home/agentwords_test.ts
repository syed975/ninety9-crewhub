// deno test: Agents board words (F70). Totals line, columns, the "usual" hint, the header line.
import { deepStrictEqual as assertEquals, ok } from 'node:assert/strict';
import { boardLine, columnOf, countsLine, scheduled, usualHint, type BoardAgent } from '../../src/lib/agentwords.ts';

const A = (over: Partial<BoardAgent>): BoardAgent => ({
  id: 'a', key: 'email', label: 'Email', name: 'Email Manager', paused: false, state: null, run: null, step: null, done: null, total: null,
  needs: null, error: null, started_at: null, updated_at: null, next_run: null, last_run: null, last_result: null, asks: 0, queue: 0,
  today: {}, week: {}, avg7: 0, value: { week: { found: 0, replied: 0, meetings: 0, won: 0 }, month: { found: 0, replied: 0, meetings: 0, won: 0 }, all: { found: 0, replied: 0, meetings: 0, won: 0 } },
  ...over,
});

Deno.test('countsLine reads in the board order, singular and short forms', () => {
  assertEquals(countsLine({ lead_found: 18, deal_won: 1, email_sent: 42, reply: 6, meeting_booked: 2 }),
    '42 emails sent · 6 replies · 2 meetings booked · 1 deal won · 18 leads found');
  assertEquals(countsLine({ email_sent: 14, reply: 2 }, true), '14 sent, 2 replies');
  assertEquals(countsLine({}), null);
});

Deno.test('columnOf: paused, failed / stuck, waiting, running, done today, else up next', () => {
  const today = '2026-12-19';
  assertEquals(columnOf(A({ paused: true, state: 'failed' }), today), 'next');
  assertEquals(columnOf(A({ state: 'stuck' }), today), 'failed');
  assertEquals(columnOf(A({ state: 'waiting' }), today), 'waiting');
  assertEquals(columnOf(A({ state: 'running' }), today), 'running');
  assertEquals(columnOf(A({ state: 'done', updated_at: '2026-12-19T20:00:00Z' }), today), 'done');
  assertEquals(columnOf(A({ state: 'done', updated_at: '2026-12-18T20:00:00Z' }), today), 'next');
  assertEquals(columnOf(A({}), today), 'next');
});

Deno.test('usualHint and boardLine', () => {
  assertEquals(usualHint(10, 6), 'Above usual (6 a day)');
  assertEquals(usualHint(2, 6), 'Below usual (6 a day)');
  assertEquals(usualHint(6, 6.04), 'About usual (6 a day)');
  assertEquals(usualHint(3, 0), null);
  assertEquals(boardLine(3, 1, 1), '3 running · 1 needs you · 1 failed');
  assertEquals(boardLine(0, 2, 0), '2 need you');
  assertEquals(boardLine(0, 0, 0), 'All quiet');
});

Deno.test('scheduled: a next run ahead or within 36 h counts; none, stale or paused is "Not scheduled" (F71)', () => {
  const now = Date.parse('2026-12-20T18:00:00Z');
  const iso = (h: number) => new Date(now + h * 3600e3).toISOString();
  ok(scheduled({ paused: false, next_run: iso(2) }, now));
  ok(scheduled({ paused: false, next_run: iso(-30) }, now));
  ok(!scheduled({ paused: false, next_run: iso(-48) }, now));
  ok(!scheduled({ paused: false, next_run: null }, now));
  ok(!scheduled({ paused: true, next_run: iso(2) }, now));
});
