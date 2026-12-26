// deno test: Monday scoreboard email (scripts/scoreboard-email.mjs), backlog item 4.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { buildEmail, lastWeek, scoreboardFrom, slateSql } from '../../scripts/scoreboard-email.mjs';

const BOARD = [
  '# Scoreboard',
  'Newest day on top.',
  '',
  '**Goal A: 0/6.**',
  '',
  '**Goal B: 0/4** (note)',
  '',
  '## Inbound (week of 12/7, first row)',
  '| a | b |',
  '',
  '## Fri 2026-12-25 (as of 8:15 PM)',
  'Booked $0 new.',
  '',
  '## Fri 2026-12-25 (as of 5:15 PM)',
  'Older.',
].join('\n');

const SLATE = { leads: 12, replied: 3, quoted: 2, won: 1, lost: 1, booked: '945.00', collected: 1300, lead_cost: 31.87,
  shoots_held: 2, shoots_done: 1, edits_delivered: 4, shoots_next: 3 };

Deno.test('lastWeek: Monday run covers the 7 days that just ended (Central)', () => {
  // Mon 12/28 7:30 AM CT = 13:30 UTC
  assertEquals(lastWeek(new Date('2026-12-28T13:30:00Z')), { from: '2026-12-21', to: '2026-12-27' });
  // Sun 12/27 11 PM CT is still Sunday in Central (05:00 UTC Monday) → the week before
  assertEquals(lastWeek(new Date('2026-12-28T05:00:00Z')), { from: '2026-12-14', to: '2026-12-20' });
  // Across a year end and DST change
  assertEquals(lastWeek(new Date('2027-01-04T14:00:00Z')), { from: '2026-12-28', to: '2027-01-03' });
  assertEquals(lastWeek(new Date('2027-03-15T13:00:00Z')), { from: '2027-03-08', to: '2027-03-14' });
});

Deno.test('scoreboardFrom: goal lines and the newest day entry only', () => {
  const b = scoreboardFrom(BOARD);
  assertEquals(b.goals, ['Goal A: 0/6.', 'Goal B: 0/4 (note)']);
  assertEquals(b.heading, 'Fri 2026-12-25 (as of 8:15 PM)');
  assertEquals(b.body, ['Booked $0 new.']);
  assertEquals(scoreboardFrom(''), { goals: [], heading: null, body: [] });
});

Deno.test('buildEmail: full email has money, the log copy has none', () => {
  const week = { from: '2026-12-21', to: '2026-12-27' };
  const b = scoreboardFrom(BOARD);
  const e = buildEmail(week, SLATE, b);
  assertEquals(e.subject, 'Scoreboard, week of 12/21');
  assert(e.text.startsWith('Week of 12/21 to 12/27\n'));
  assert(e.text.includes('- Won: 1 ($945 booked)'));
  assert(e.text.includes('- Collected: $1,300'));
  assert(e.text.includes('- Lead spend: $32'));
  assert(e.text.includes('Booked $0 new.'));
  assert(!e.text.includes('Older.'));

  const log = buildEmail(week, SLATE, b, { money: false }).text;
  assert(!log.includes('$'), log);
  assert(log.includes('- Won: 1\n'));

  assert(buildEmail(week, null, b).text.includes('Slate numbers: not available this week.'));
});

Deno.test('slateSql: week bounds are Central dates', () => {
  const sql = slateSql({ from: '2026-12-21', to: '2026-12-27' });
  assert(sql.includes("'2026-12-21'::date::timestamp at time zone 'America/Chicago'"));
  assert(sql.includes("('2026-12-27'::date + 1)::timestamp at time zone 'America/Chicago'"));
});
