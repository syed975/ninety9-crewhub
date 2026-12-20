// deno test: F67 crew reminders and the Sunday scorecard (0079). Same cases as rls.sql section 79.
import { deepStrictEqual as eq } from 'node:assert/strict';
import { callText, centralAt, clock, editText, quiet, rawText, scorecardText, sendAt } from './crew_reminders.ts';
import { SLACK_HERE } from './notify_text.ts';

const at = (s: string) => new Date(s);

Deno.test('call push goes 2 h before the call', () => {
  eq(sendAt(centralAt('2026-12-20', 14 * 60)).toISOString(), centralAt('2026-12-20', 12 * 60).toISOString());
  eq(sendAt(centralAt('2026-12-20', 8 * 60)).toISOString(), centralAt('2026-12-20', 6 * 60).toISOString());
});

Deno.test('a call before 8 AM goes at 9 PM the night before', () => {
  eq(sendAt(centralAt('2026-12-20', 7 * 60 + 30)).toISOString(), centralAt('2026-12-19', 21 * 60).toISOString());
  eq(sendAt(centralAt('2027-01-01', 1 * 60)).toISOString(), centralAt('2026-12-31', 21 * 60).toISOString());
});

Deno.test('nothing midnight to 6 AM Central', () => {
  eq(quiet(at('2026-12-20T08:00:00Z')), true);  // 2 AM CST
  eq(quiet(at('2026-12-20T11:59:00Z')), true);  // 5:59 AM
  eq(quiet(at('2026-12-20T12:00:00Z')), false); // 6 AM
  eq(quiet(at('2026-07-20T11:00:00Z')), false); // 6 AM CDT
});

Deno.test('clock', () => {
  eq(clock('13:00'), '1 PM'); eq(clock('06:30'), '6:30 AM'); eq(clock('00:15'), '12:15 AM'); eq(clock('12:00'), '12 PM');
});

Deno.test('call push text', () => {
  eq(callText('ICF', '13:00', true, false, '1 Main St, Plano TX'), {
    title: 'ICF · call 1 PM',
    body: '1 Main St, Plano TX · https://www.google.com/maps/search/?api=1&query=1%20Main%20St%2C%20Plano%20TX · Brief in Slate',
  });
  eq(callText('ICF', '06:30', false, true, null), { title: 'ICF · start 6:30 AM tomorrow', body: 'No address yet · Brief in Slate' });
  const long = callText('ICF', '13:00', true, false, 'x'.repeat(250));
  eq(long.body, 'x'.repeat(200) + ' · Maps and brief in Slate');
});

Deno.test('raw and edit push text', () => {
  eq(rawText('ICF', false), { title: 'Raws not uploaded: ICF', body: "Upload ur raws for ICF tn, the edit's waiting" });
  eq(rawText('ICF', true).body, "Upload ur raws for ICF today, the edit's waiting");
  eq(editText('ICF', 'Recap reel', false), { title: 'Edit due tomorrow: ICF', body: "Recap reel · Deliver it in Slate when it's done" });
  eq(editText(null, 'Recap reel', true).title, 'Edit due today: Recap reel');
});

Deno.test('crew reminders DM on Slack; the scorecard never does', () => {
  eq(SLACK_HERE.includes('nudge'), true);
  eq(SLACK_HERE.includes('scorecard'), false);
});

Deno.test('scorecard text', () => {
  const s = { wk: { booked: 3200, collected: 2100 }, lw: { booked: 1800, collected: 2500 }, mtd: 6400, goal: 12000,
    quotes: { n: 6, value: 9000 }, win_rate: 40, moves: ['Acme deposit $500 overdue', 'Kim quote $2,000 stuck 9 days', 'ICF Tue 12/22 has no crew'] };
  eq(scorecardText(s), {
    title: 'Week: $3,200 booked · $2,100 collected',
    body: 'Last week $1,800 · $2,500. Month: $6,400 of $12K (53%). Pipeline: 6 quotes, $9,000 · win rate 40%. Moves: 1) Acme deposit $500 overdue 2) Kim quote $2,000 stuck 9 days 3) ICF Tue 12/22 has no crew.',
  });
  eq(scorecardText({ ...s, quotes: { n: 1, value: 500 }, win_rate: null, moves: [], goal: 12500 }).body,
    'Last week $1,800 · $2,500. Month: $6,400 of $12,500 (51%). Pipeline: 1 quote, $500. Moves: nothing urgent.');
  // Fits a notification body (300) with long moves.
  const big = scorecardText({ ...s, moves: ['x'.repeat(24) + ' deposit $12,000 overdue', 'y'.repeat(24) + ' quote $25,000 stuck 30 days', 'z'.repeat(24) + ' Tue 12/22 has no crew'] });
  if (big.body.length > 300) throw new Error('scorecard body over 300: ' + big.body.length);
});
